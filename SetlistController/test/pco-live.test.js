// Following Planning Center Services LIVE: display only, read-only.

const test = require('node:test');
const assert = require('node:assert');
const { createPcoClient } = require('../src/pco');
const { createPcoRoutes } = require('../src/pco-routes');
const { createPcoLiveFollower } = require('../src/pco-live');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');
const { createSampleFetch } = require('../sim/pco-sample');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('PCO Live is shown, never acted on', async (t) => {
  const live = await createFakeLive({ port: 13500, replyPort: 13501, tempo: 480, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13500, listenPort: 13501 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  let index = -1; // where Services LIVE is in the plan (-1 = not started)
  const calls = [];
  const client = createPcoClient({ appId: 'a', secret: 'b', fetch: createSampleFetch({ calls, liveIndex: () => index }) });
  const follower = createPcoLiveFollower({ client, bridge, every: 1e9 }); // ticked by hand
  const handle = createPcoRoutes({ client, bridge });

  await t.test('nothing to follow until the setlist comes from a plan', async () => {
    await follower.tick();
    assert.strictEqual(s.pcoLive.status, 'off');
  });

  const review = await handle('GET', 'plan', { st: '101', plan: '9001' });
  const picks = Object.fromEntries(Object.entries(review.suggestions).map(([id, v]) => [id, v.liveId]));
  await handle('POST', 'import', {}, { st: '101', plan: '9001', picks });

  await t.test('LIVE not started yet', async () => {
    await follower.tick();
    assert.deepStrictEqual([s.pcoLive.status, s.pcoLive.current], ['not-live', null]);
  });

  await t.test('on a break: shows it and the song that comes next', async () => {
    index = 1; // Welcome
    await follower.tick();
    assert.strictEqual(s.pcoLive.status, 'live');
    assert.deepStrictEqual(s.pcoLive.current, { title: 'Welcome', type: 'item', liveId: null });
    assert.deepStrictEqual(s.pcoLive.next, { title: 'Glass Harbor', type: 'song', liveId: 'Glass Harbor' });
  });

  await t.test('on a song: matched to the app song (brackets ignored)', async () => {
    index = 6; // Low Orbit (Acoustic)
    await follower.tick();
    assert.deepStrictEqual(s.pcoLive.current, { title: 'Low Orbit (Acoustic)', type: 'song', liveId: 'Low Orbit' });
    assert.deepStrictEqual(s.pcoLive.next, { title: 'Message', type: 'header', liveId: null });
  });

  await t.test('while a song plays, PCO Live moving changes nothing in the app', async () => {
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    await until(() => live.song.time === 0);
    bridge.command({ type: 'play' });
    await until(() => s.playing && s.time > 5);
    const jumps = live.song.jumps.length;
    const before = { queued: s.queued, current: s.currentSong, next: s.nextSong, pad: s.pad };
    for (const i of [2, 3, 4, 5]) { index = i; await follower.tick(); await wait(60); }
    assert.strictEqual(s.pcoLive.current.title, 'Morning Tide');
    assert.deepStrictEqual({ queued: s.queued, current: s.currentSong, next: s.nextSong, pad: s.pad }, before);
    assert.strictEqual(live.song.jumps.length, jumps, 'no jumps sent to Live');
    assert.ok(live.song.playing, 'still playing');
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('stopped: PCO Live moving still changes nothing', async () => {
    const before = { queued: s.queued, current: s.currentSong, next: s.nextSong, time: live.song.time };
    index = 7; await follower.tick();
    index = 2; await follower.tick();
    await wait(100);
    assert.deepStrictEqual({ queued: s.queued, current: s.currentSong, next: s.nextSong, time: live.song.time }, before);
  });

  await t.test('Planning Center unreachable: keeps the last position and says so', async () => {
    const offline = createPcoLiveFollower({ client: { ...client, live: async () => { throw new Error("Can't reach Planning Center"); } }, bridge, every: 1e9 });
    await offline.tick();
    assert.deepStrictEqual([s.pcoLive.status, s.pcoLive.current.title], ['error', 'Glass Harbor']);
    assert.match(s.pcoLive.error, /Can't reach/);
  });

  await t.test('turned off: stops asking Planning Center', async () => {
    bridge.command({ type: 'followPcoLive', on: false });
    const n = calls.length;
    await follower.tick();
    assert.deepStrictEqual([s.pcoLive.status, calls.length], ['off', n]);
    bridge.command({ type: 'followPcoLive', on: true });
  });

  await t.test('read-only: every request was a GET, and LIVE was only read', async () => {
    assert.ok(calls.length > 5);
    assert.ok(calls.every((c) => c.method === 'GET'));
    const liveCalls = calls.filter((c) => /\/live(\?|$)/.test(c.url));
    assert.ok(liveCalls.length > 0);
    assert.ok(!calls.some((c) => /go_to_next_item|go_to_previous_item|toggle_control/.test(c.url)));
  });
});
