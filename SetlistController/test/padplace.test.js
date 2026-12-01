// A click & pad song must play in the Click & Pad area. If Live starts it
// somewhere else (back at a song's start, so the arrangement tracks play
// along), the bridge moves it there at once.

const test = require('node:test');
const assert = require('node:assert');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(5); }
  throw new Error('timed out');
}

test('a click & pad song started at the wrong place is moved to the Click & Pad area', async (t) => {
  const live = await createFakeLive({ port: 14300, replyPort: 14301, tempo: 120, launchFromLastStart: true, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14300, listenPort: 14301 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3 && s.padRig.keys.length === 12 && s.padRig.clickArea !== null);
  bridge.command({ type: 'setPadFade', in: 0, out: 0 });
  const area = s.padRig.clickArea;

  // A Live song plays from its start and is stopped: Live remembers that start.
  bridge.command({ type: 'playSong', id: 'Glass Harbor' });
  bridge.command({ type: 'play' });
  await until(() => live.song.playing && live.song.time > 2);
  bridge.command({ type: 'stop' });
  await until(() => !live.song.playing);
  await wait(300);

  const keys = live.song.tracks.findIndex((x) => x.name === 'Keys');
  bridge.command({ type: 'setTrack', track: keys, mute: true }); // you muted Keys yourself
  await until(() => s.mixer.tracks[keys].mute);
  bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 120, sigNum: 4, sigDen: 4, key: 'Eb' });
  bridge.command({ type: 'playSong', id: s.songs.find((x) => x.title === 'Interlude').id });
  bridge.command({ type: 'play' });
  await until(() => live.song.playing, 3000);
  assert.ok(live.song.time < area, 'this Live really did start back at the song (reproduces the problem)');
  const startedAt = Date.now();
  // Every moment Live plays outside the Click & Pad area, only Click and Pads can be heard.
  const heard = new Set();
  while (live.song.time < area && Date.now() - startedAt < 1000) {
    live.song.tracks.forEach((x) => { if (!x.mute && x.name !== 'Click' && x.name !== 'Pads') heard.add(x.name); });
    await wait(1);
  }
  assert.deepStrictEqual([...heard], [], 'no arrangement track audible before the Click & Pad area');
  const ms = Date.now() - startedAt;
  assert.ok(ms < 250, `moved to the Click & Pad area within ${ms} ms`);
  const into = (live.song.time - area) % 4;
  assert.ok(into < 1, `still near the start of a bar (${into.toFixed(2)} beats in)`);
  assert.match(s.lastAction.text, /Moved to Click & Pad/);
  await wait(500);
  assert.ok(live.song.time >= area, 'stays there');
  const muted = live.song.tracks.filter((x) => x.mute).map((x) => x.name);
  assert.deepStrictEqual(muted, ['Keys'], 'everything unmuted again, except the track you muted');
});

test('started in the right place: nothing is moved', async (t) => {
  const live = await createFakeLive({ port: 14310, replyPort: 14311, tempo: 120, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14310, listenPort: 14311 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3 && s.padRig.keys.length === 12 && s.padRig.clickArea !== null);
  bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 120, sigNum: 4, sigDen: 4, key: 'Eb' });
  bridge.command({ type: 'playSong', id: s.songs.find((x) => x.title === 'Interlude').id });
  bridge.command({ type: 'play' });
  await until(() => live.song.playing);
  await wait(800);
  assert.ok(live.song.time >= s.padRig.clickArea);
  assert.ok(!/Moved to Click & Pad/.test((s.lastAction || {}).text || ''));
  assert.deepStrictEqual(live.song.tracks.filter((x) => x.mute).map((x) => x.name), [], 'all unmuted');
  assert.strictEqual(live.song.jumps.filter((j) => j.at === null && j.to > s.padRig.clickArea).length, 0, 'no correction sent');
});
