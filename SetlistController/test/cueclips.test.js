// The app never changes or deletes a clip it didn't make. Its cue clips go in
// empty slots on the Cues track, named "Setlist cue A" / "Setlist cue B".

const test = require('node:test');
const assert = require('node:assert');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}
const touched = (live) => live.song.events.filter((e) => e[0] === 'touchedUserClip');
const ours = (live) => Object.entries(live.song.slotClips).filter(([k]) => k.startsWith(`${live.song.tracks.findIndex((t) => t.name === 'Cues')}:`)).map(([k, c]) => [Number(k.split(':')[1]), c.name]).sort((a, b) => a[0] - b[0]);

test('cue clips go in empty slots; your clips are left alone', async (t) => {
  const live = await createFakeLive({ port: 14200, replyPort: 14201, tempo: 480, cuesTrack: ['Static cues', null, 'Backup'], ...COUNT_IN_SET });
  let bridge = new LiveBridge({ port: 14200, listenPort: 14201 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  await until(() => bridge.state.connected && bridge.state.cues.track !== null && bridge.cueSlots && ours(live).every((x) => x[1]) && ours(live).length === 2);
  assert.deepStrictEqual(ours(live), [[1, 'Setlist cue A'], [3, 'Setlist cue B']], 'slots 0 and 2 hold your clips');

  // play through a section change so a cue gets written and launched
  bridge.command({ type: 'playSong', id: 'Glass Harbor' });
  await until(() => live.song.time === 0);
  bridge.command({ type: 'play' });
  await until(() => bridge.state.playing);
  live.song.time = 8;
  await until(() => live.song.cuesPlayed.length > 0);
  bridge.command({ type: 'stop' });
  await until(() => !live.song.playing);

  // reconnect: it finds its own clips by name and makes no new ones
  bridge.stop();
  await wait(100);
  bridge = new LiveBridge({ port: 14200, listenPort: 14201 });
  await bridge.start();
  await until(() => bridge.state.connected && bridge.cueSlots);
  assert.deepStrictEqual(bridge.cueSlots, [1, 3]);
  assert.deepStrictEqual(ours(live), [[1, 'Setlist cue A'], [3, 'Setlist cue B']]);

  assert.deepStrictEqual(touched(live), [], 'no clip the app did not make was created over, deleted, renamed, re-looped or rewritten');
});

test('no empty slots on the Cues track: cues stay off and say why', async (t) => {
  const live = await createFakeLive({ port: 14210, replyPort: 14211, tempo: 480, cuesTrack: ['1', '2', '3', '4', '5', '6', '7', '8'], ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14210, listenPort: 14211 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  await until(() => bridge.state.connected && /two empty clip slots/.test((bridge.state.error || {}).text || ''));
  assert.strictEqual(bridge.cueSlots, null);
  bridge.command({ type: 'playSong', id: 'Glass Harbor' });
  await until(() => live.song.time === 0);
  bridge.command({ type: 'play' });
  await until(() => bridge.state.playing);
  live.song.time = 8;
  await wait(1500);
  assert.strictEqual(live.song.cuesPlayed.length, 0);
  assert.deepStrictEqual(touched(live), []);
});
