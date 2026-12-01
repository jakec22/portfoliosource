// Pad fades: the Pads track's volume fades in when a pad starts and out when it
// stops (Live keeps running until the fade-out ends), then goes back to its level.

const test = require('node:test');
const assert = require('node:assert');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('pad fades', async (t) => {
  const live = await createFakeLive({ port: 14100, replyPort: 14101, tempo: 480, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14100, listenPort: 14101, padTailMs: 1200 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3 && s.padRig.keys.length === 12 && s.mixer.tracks.length && s.mixer.tracks[1].volume !== null);
  bridge.command({ type: 'setPadFade', in: 0.6, out: 0.6 });
  assert.deepStrictEqual(s.padFade, { in: 0.6, out: 0.6 });
  bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 90, sigNum: 6, sigDen: 8, key: 'Eb', after: 'Glass Harbor' });
  bridge.command({ type: 'addPadSong', title: 'Prayer', bpm: 60, sigNum: 4, sigDen: 4, key: 'A' });
  const pad = s.songs.find((x) => x.title === 'Interlude');
  const prayer = s.songs.find((x) => x.title === 'Prayer');
  const ev = () => live.song.events.splice(0);
  const padVols = (events) => events.filter((e) => e[0] === 'track' && e[1] === 'Pads' && e[2] === 'volume').map((e) => Math.round(e[3] * 100) / 100);
  const padsVolume = () => live.song.tracks[1].volume;

  await t.test('start: silent first, then fades in to the Pads level', async () => {
    bridge.command({ type: 'playSong', id: pad.id });
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClips[1] === 'Eb Pad');
    await wait(900);
    const e = ev();
    const firstVol = e.findIndex((x) => x[0] === 'track' && x[1] === 'Pads');
    const fire = e.findIndex((x) => x[0] === 'fire' && x[1] === 'Eb Pad');
    assert.ok(firstVol >= 0 && firstVol < fire, 'set to silent before the pad is launched');
    const v = padVols(e);
    assert.strictEqual(v[0], 0);
    assert.ok(v.length >= 5, `a ramp, not a jump (${v.length} steps)`);
    assert.ok(v.every((x, i) => i === 0 || x >= v[i - 1]), 'only goes up');
    assert.strictEqual(v[v.length - 1], 0.85, 'ends at the Pads track’s level');
  });

  await t.test('stop: the click stops now, the pad fades out while Live runs, then Live stops and the level is put back', async () => {
    bridge.command({ type: 'stop' });
    assert.strictEqual(s.playing, false, 'the app shows stopped straight away');
    await wait(250);
    const mid = ev();
    assert.ok(mid.some((x) => x[0] === 'stopClips' && x[1] === 'Click'), 'click stopped at once');
    assert.ok(live.song.playing, 'Live still running during the fade');
    await until(() => !live.song.playing, 3000);
    await wait(150);
    const v = padVols([...mid, ...ev()]);
    assert.ok(v.includes(0), 'faded all the way down');
    assert.ok(v.slice(0, v.indexOf(0) + 1).every((x, i, a) => i === 0 || x <= a[i - 1]), 'only goes down');
    assert.ok(padsVolume() < 1e-6, 'kept down just after Live stops, so a reverb or release tail isn’t brought back loud');
    await wait(600);
    assert.ok(padsVolume() < 1e-6, 'still down while the tail rings');
    await until(() => Math.abs(padsVolume() - 0.85) < 1e-6, 2000);
    assert.strictEqual(s.pad.playing, false);
  });

  await t.test('stopped while the tail is held down: Play on a Live song puts the Pads level back first', async () => {
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClips[1]);
    await wait(800);
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing, 3000);
    await wait(100);
    assert.ok(padsVolume() < 1e-6);
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playing);
    await wait(50);
    const e = ev();
    const up = e.findIndex((x) => x[0] === 'track' && x[1] === 'Pads' && x[2] === 'volume' && Math.abs(x[3] - 0.85) < 1e-6);
    assert.ok(up >= 0, 'level put back as Play is pressed');
    assert.ok(Math.abs(padsVolume() - 0.85) < 1e-6);
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
    bridge.command({ type: 'playSong', id: pad.id });
  });

  await t.test('on to a Live song: the pad fades out first, then the song is set up', async () => {
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClips[1]);
    await wait(800);
    bridge.command({ type: 'playSong', id: 'Low Orbit' });
    await wait(200);
    assert.ok(live.song.playing, 'still fading');
    await until(() => !live.song.playing && live.song.time === 104 && (s.songs[s.currentSong] || {}).title === 'Low Orbit', 4000);
    assert.strictEqual(s.pad, null);
    await until(() => Math.abs(padsVolume() - 0.85) < 1e-6, 2500); // after the tail hold
  });

  await t.test('Play during the Stop fade-out: the same pad comes back up from where it got to', async () => {
    bridge.command({ type: 'playSong', id: pad.id });
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClips[1]);
    await wait(800);
    bridge.command({ type: 'stop' });
    await wait(250);
    ev();
    bridge.command({ type: 'play' }); // start it again straight away
    assert.strictEqual(bridge.padFading, null, 'the fade-out was dropped');
    assert.strictEqual(s.pad.playing, true);
    await wait(900);
    const e = ev();
    const v = padVols(e);
    assert.ok(live.song.playing, 'Live never stopped');
    assert.ok(!e.some((x) => x[0] === 'fire' && x[1] === 'Eb Pad'), 'same pad clip kept, not relaunched');
    assert.ok(v.length >= 5 && v[0] > 0.1, `rises from the level it had faded to, not from silence (${v[0]})`);
    assert.ok(v.every((x, i) => i === 0 || x >= v[i - 1]), 'only goes up');
    assert.strictEqual(v[v.length - 1], 0.85);
  });

  await t.test('Stop, then another click & pad song: switches pads at the fade floor and rises back up', async () => {
    bridge.command({ type: 'stop' });
    await wait(250);
    ev();
    bridge.command({ type: 'playSong', id: prayer.id });
    assert.strictEqual(s.pad.id, prayer.id);
    assert.strictEqual(s.pad.playing, true);
    assert.strictEqual(s.playing, true);
    const seen = [];
    await until(() => { seen.push(...ev()); const v = padVols(seen); return live.song.playingClips[1] === 'A' && v.length > 2 && v[v.length - 1] === 0.85; }, 9000);
    const v = padVols(seen);
    assert.ok(live.song.playing, 'Live never stopped');
    assert.ok(Math.min(...v) > 0.1, `never down to silence (lowest ${Math.min(...v)})`);
    assert.ok(v.every((x, i) => i === 0 || x >= v[i - 1]), 'only goes up from the floor');
    assert.ok(seen.some((x) => x[0] === 'tempo' && x[1] === 60), 'the new song’s tempo');
    // back to the Eb pad the same way, for the next test
    bridge.command({ type: 'stop' });
    await wait(250);
    bridge.command({ type: 'playSong', id: pad.id });
    await until(() => live.song.playingClips[1] === 'Eb Pad' && Math.abs(padsVolume() - 0.85) < 1e-6, 9000);
  });

  await t.test('changing songs while playing: pad to pad goes straight through, no dip', async () => {
    await until(() => !bridge.padRampTimer);
    ev();
    bridge.command({ type: 'playSong', id: prayer.id });
    await until(() => live.song.playingClips[1] === 'A', 4000);
    await wait(500);
    const e = ev();
    assert.ok(e.some((x) => x[0] === 'fire' && x[1] === 'A'), 'the new pad is launched');
    assert.deepStrictEqual(padVols(e), [], 'the Pads volume is never touched');
    assert.ok(Math.abs(padsVolume() - 0.85) < 1e-6);
    assert.ok(live.song.playing);
    bridge.command({ type: 'setPadFade', in: 0, out: 0 });
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });
});
