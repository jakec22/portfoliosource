// Planning Center import against sample API data (no network).

const test = require('node:test');
const assert = require('node:assert');
const { createPcoClient } = require('../src/pco');
const { createPcoRoutes } = require('../src/pco-routes');
const { normTitle } = require('../src/songs');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');
const { createSampleFetch } = require('../sim/pco-sample');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('title matching ignores case, punctuation, brackets and a leading "The"', () => {
  assert.strictEqual(normTitle('Way Maker'), normTitle('waymaker'));
  assert.strictEqual(normTitle('Low Orbit (Acoustic)'), normTitle('Low Orbit'));
  assert.strictEqual(normTitle('The Glass Harbor!'), normTitle('glass harbor'));
  assert.notStrictEqual(normTitle('Glass Harbor'), normTitle('Glass Harbour'));
});

test('client sends the token, follows pages and reads items', async () => {
  const calls = [];
  const client = createPcoClient({ appId: 'app', secret: 'sec', fetch: createSampleFetch({ calls }) });
  assert.deepStrictEqual(await client.serviceTypes(), [{ id: '101', name: 'Sunday Morning' }, { id: '102', name: 'Youth Night' }]);
  assert.strictEqual(calls[0].headers.Authorization, 'Basic ' + Buffer.from('app:sec').toString('base64'));
  assert.ok(calls[0].headers['User-Agent'], 'User-Agent is required by Planning Center');
  await client.plan('101', '9001');
  assert.ok(calls.every((c) => c.method === 'GET'), 'read-only: every request is a GET');
  assert.ok(calls.every((c) => !/\/live\b/.test(c.url)), 'never touches Services LIVE');

  const plans = await client.plans('101');
  assert.deepStrictEqual(plans.map((p) => [p.id, p.when]), [['9001', 'upcoming'], ['9002', 'upcoming'], ['8999', 'past']]);

  const { plan, items } = await client.plan('101', '9001');
  assert.strictEqual(plan.title, 'Light in the Harbor');
  assert.strictEqual(items.length, 9, 'both pages read');
  assert.deepStrictEqual(items.map((i) => i.type), ['header', 'item', 'song', 'song', 'item', 'song', 'song', 'header', 'item']);
  const gh = items.find((i) => i.title === 'Glass Harbor');
  assert.deepStrictEqual([gh.songId, gh.key, gh.notes], ['5001', 'G', 'Acoustic start, full band at verse 2']);
  assert.strictEqual(items.find((i) => i.title === 'Paper Lanterns').key, 'E', 'key from the included Key when the item has none');
});

test('bad token and no network give clear messages', async () => {
  const deny = createPcoClient({ appId: 'a', secret: 'b', fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  await assert.rejects(deny.serviceTypes(), /rejected the token/);
  const offline = createPcoClient({ appId: 'a', secret: 'b', fetch: async () => { throw new Error('ENOTFOUND'); } });
  await assert.rejects(offline.serviceTypes(), /Can't reach Planning Center/);
});

test('import a plan as a setlist, link a song by hand, update in place', async (t) => {
  const live = await createFakeLive({ port: 13100, replyPort: 13101, tempo: 480, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13100, listenPort: 13101 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  const handle = createPcoRoutes({ client: createPcoClient({ appId: 'a', secret: 'b', fetch: createSampleFetch() }), bridge });
  assert.deepStrictEqual(await handle('GET', 'status'), { configured: true });
  const review = await handle('GET', 'plan', { st: '101', plan: '9001' });
  const byTitle = (title) => review.items.find((i) => i.title === title).id;
  assert.deepStrictEqual(
    Object.fromEntries(Object.entries(review.suggestions).map(([id, v]) => [review.items.find((i) => i.id === id).title, v.liveId])),
    { 'Glass Harbor': 'Glass Harbor', 'Paper Lanterns': 'Paper Lanterns', 'Morning Tide': null, 'Low Orbit (Acoustic)': 'Low Orbit' },
  );

  // Accept suggestions; leave Morning Tide unmatched.
  const picks = Object.fromEntries(Object.entries(review.suggestions).map(([id, v]) => [id, v.liveId]));
  await handle('POST', 'import', {}, { st: '101', plan: '9001', picks });
  assert.strictEqual(s.activeSetlist, 'December 6, 2026 · Light in the Harbor');
  assert.deepStrictEqual(s.songs.map((x) => [x.title, x.skip]), [['Glass Harbor', false], ['Paper Lanterns', false], ['Low Orbit', false]]);
  assert.deepStrictEqual([s.songs[0].key, s.songs[0].planNotes], ['G', 'Acoustic start, full band at verse 2']);
  assert.deepStrictEqual(s.plan.dividers.map((d) => [d.title, d.before]), [
    ['Pre-Service', 'Glass Harbor'], ['Welcome', 'Glass Harbor'], ['Announcements', 'Low Orbit'], ['Message', null], ['Sermon', null],
  ]);
  assert.deepStrictEqual(s.plan.missing, [{ title: 'Morning Tide', before: 'Low Orbit' }]);
  assert.strictEqual(bridge.setlist.pcoLinks['5002'], 'Low Orbit', 'match remembered');

  // Next week's plan lists "Low Orbit" with the same PCO song id: links itself.
  const next = await handle('GET', 'plan', { st: '101', plan: '9002' });
  assert.deepStrictEqual(Object.values(next.suggestions), [{ liveId: 'Low Orbit', how: 'linked' }]);

  // Re-import the same plan with Morning Tide linked by hand to Paper Lanterns is
  // impossible (already used) — it becomes a repeat; the setlist is replaced, not duplicated.
  bridge.command({ type: 'setTarget', time: '11:30' });
  await handle('POST', 'import', {}, { st: '101', plan: '9001', picks: { ...picks, [byTitle('Morning Tide')]: 'Paper Lanterns' } });
  assert.strictEqual(s.setlists.filter((n) => n.startsWith('December 6')).length, 1, 'updated in place');
  assert.strictEqual(s.targetEnd, '11:30', 'target time kept on update');
  assert.deepStrictEqual(s.plan.missing.map((m) => m.title), ['Morning Tide (repeat)']);
});

test('routes explain how to set up when there is no token', async () => {
  const handle = createPcoRoutes({ client: null, bridge: { state: { songs: [] }, setlist: { pcoLinks: {} } } });
  assert.deepStrictEqual(await handle('GET', 'status'), { configured: false });
  await assert.rejects(handle('GET', 'service-types'), /npm run pco-setup/);
});

test('a plan song can become a click & pad song with the plan key, BPM and meter', async (t) => {
  const live = await createFakeLive({ port: 13200, replyPort: 13201, tempo: 480, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13200, listenPort: 13201 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  const handle = createPcoRoutes({ client: createPcoClient({ appId: 'a', secret: 'b', fetch: createSampleFetch() }), bridge });
  const review = await handle('GET', 'plan', { st: '101', plan: '9001' });
  const tide = review.items.find((i) => i.title === 'Morning Tide');
  assert.deepStrictEqual([tide.bpm, tide.meter], [68, '6/8']);
  const picks = Object.fromEntries(Object.entries(review.suggestions).map(([id, v]) => [id, v.liveId]));
  picks[tide.id] = 'new-pad';
  await handle('POST', 'import', {}, { st: '101', plan: '9001', picks });
  const pad = s.songs.find((x) => x.title === 'Morning Tide');
  assert.deepStrictEqual([pad.kind, pad.bpm, pad.sigNum, pad.sigDen, pad.padKey, pad.skip], ['pad', 68, 6, 8, 'D', false]);
  assert.deepStrictEqual(s.songs.filter((x) => !x.skip).map((x) => x.title), ['Glass Harbor', 'Paper Lanterns', 'Morning Tide', 'Low Orbit']);
  assert.deepStrictEqual(s.plan.missing, [], 'no longer missing');
  // Next time the plan has Morning Tide, it links to the click & pad song.
  const again = await handle('GET', 'plan', { st: '101', plan: '9001' });
  assert.deepStrictEqual(again.suggestions[tide.id], { liveId: pad.id, how: 'linked' });
});
