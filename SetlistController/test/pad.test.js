// Click & pad songs: not in the arrangement. The bridge plays them in Live:
// tempo + time signature, the playhead on the "Click & Pad" locator, the meter's
// clip on the Click track (or Live's metronome if there isn't one) and the key's
// clip on the Pads track. Leaving puts Live back.

const test = require('node:test');
const assert = require('node:assert');
const { keyRoot, cleanPad, parseSongs } = require('../src/songs');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('keys and settings are cleaned up', () => {
  assert.deepStrictEqual(['Bb', 'F#m', 'c#', 'G - A', 'Eb major', 'H', ''].map(keyRoot), ['A#', 'F#', 'C#', 'G', 'D#', '', '']);
  assert.deepStrictEqual(cleanPad({ title: ' Interlude ', bpm: '900', sigNum: 6, sigDen: 7, key: 'Ab', length: -5 }),
    { title: 'Interlude', bpm: 300, sigNum: 6, sigDen: 4, key: 'G#', length: 0 });
});

test('the Click & Pad locator is not a song or a section', () => {
  const secs = ['A: Intro', 'END', 'Click & Pad'].map((name, i) => ({ name, start: i * 16, end: (i + 1) * 16 }));
  assert.deepStrictEqual(parseSongs(secs).map((s) => [s.title, s.sections]), [['A', [0]]]);
  assert.strictEqual(secs[2].songId, null);
});

test('click & pad songs play through Live', async (t) => {
  const live = await createFakeLive({ port: 13300, replyPort: 13301, tempo: 480, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13300, listenPort: 13301 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3 && s.padRig.keys.length === 12 && s.padRig.meters.length === 3);
  assert.deepStrictEqual([s.padRig.clickTrack, s.padRig.track, s.padRig.clickArea, s.padRig.meters], [0, 1, 352, ['4/4', '6/8', '3/4']]);
  const title = () => s.songs[s.currentSong] && s.songs[s.currentSong].title;
  // (the start's brief arrangement mutes are tested in padplace.test.js)
  const ev = () => live.song.events.splice(0).filter((e) => !(e[0] === 'track' && e[2] === 'mute'));
  bridge.command({ type: 'setPadFade', in: 0, out: 0 }); // these tests check exact Live messages; fades are tested in padfade.test.js

  const clips = () => live.song.playingClips;

  bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 90, sigNum: 6, sigDen: 8, key: 'Eb', after: 'Glass Harbor' });
  const pad = s.songs.find((x) => x.title === 'Interlude');
  assert.deepStrictEqual(s.songs.map((x) => x.title), ['Glass Harbor', 'Interlude', 'Low Orbit', 'Paper Lanterns']);

  await t.test('Play: tempo, time signature, metronome off, the 6/8 click clip and the pad clip together', async () => {
    bridge.command({ type: 'playSong', id: pad.id });
    assert.deepStrictEqual([title(), s.pad.playing], ['Interlude', false]);
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playing && clips()[0] && clips()[1]);
    assert.deepStrictEqual(ev(), [['tempo', 90], ['sigNum', 6], ['sigDen', 8], ['metronome', false], ['fire', '6/8 Click'], ['fire', 'Eb Pad']]);
    assert.ok(live.song.time >= 352, `plays on the Click & Pad locator (at ${live.song.time})`);
    await wait(1700);
    assert.deepStrictEqual([s.pad.playing, s.pad.click, s.playing, title()], [true, 'track', true, 'Interlude'], 'stays the current song while Live runs');
  });

  await t.test('Stop: click and pad clips stop, Live put back', async () => {
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
    await wait(100);
    assert.deepStrictEqual(ev(), [['stopClips', 'Pads'], ['stopClips', 'Click'], ['metronome', false], ['tempo', 480], ['sigNum', 4], ['sigDen', 4], ['reEnableAutomation']]);
    assert.deepStrictEqual([s.pad.playing, title()], [false, 'Interlude'], 'still ready');
  });

  await t.test('from one click & pad song to another while playing: new tempo, click and pad clips', async () => {
    bridge.command({ type: 'addPadSong', title: 'Prayer', bpm: 60, sigNum: 4, sigDen: 4, key: 'A', after: pad.id });
    bridge.command({ type: 'play' });
    await until(() => clips()[1]);
    ev();
    bridge.command({ type: 'nextSong' });
    assert.deepStrictEqual([title(), s.pad.playing], ['Prayer', true]);
    await wait(100);
    assert.deepStrictEqual(ev(), [['tempo', 60], ['sigNum', 4], ['sigDen', 4], ['metronome', false], ['fire', '4/4'], ['fire', 'A']]);
    assert.ok(live.song.playing);
  });

  await t.test('a meter with no click clip falls back to Live\'s metronome', async () => {
    bridge.command({ type: 'addPadSong', title: 'Odd One', bpm: 100, sigNum: 5, sigDen: 4, key: 'G', after: s.songs[s.currentSong].id });
    ev();
    bridge.command({ type: 'nextSong' });
    assert.strictEqual(title(), 'Odd One');
    await wait(100);
    assert.deepStrictEqual(ev(), [['tempo', 100], ['sigNum', 5], ['sigDen', 4], ['metronome', true], ['stopClips', 'Click'], ['fire', 'G']]);
    assert.strictEqual(s.pad.click, 'metronome');
  });

  await t.test('on to a Live song: everything put back, the Live song is ready', async () => {
    bridge.command({ type: 'nextSong' }); // Low Orbit
    await until(() => !live.song.playing && live.song.time === 104 && title() === 'Low Orbit');
    assert.deepStrictEqual(ev().map((e) => e[0]), ['stopClips', 'stopClips', 'metronome', 'tempo', 'sigNum', 'sigDen', 'reEnableAutomation']);
    assert.strictEqual(live.song.tempo, 480);
    assert.strictEqual(live.song.metronome, false, 'metronome back off');
    assert.strictEqual(s.pad, null);
  });

  await t.test('queued while a Live song plays: Live stops on the boundary, then the click & pad song starts', async () => {
    bridge.command({ type: 'play' });
    await until(() => s.playing && s.time > 110 && s.time < 120); // Low Orbit: Intro (108–124)
    bridge.command({ type: 'playSong', id: pad.id, at: 'section' });
    assert.deepStrictEqual(s.queued, { pad: pad.id, at: 'section' });
    await until(() => clips()[1] === 'Eb Pad' && clips()[0] === '6/8 Click');
    assert.ok(live.song.events.some((e) => e[0] === 'tempo' && e[1] === 90));
    assert.strictEqual(title(), 'Interlude');
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('stopped in Live itself: the bridge puts things back too', async () => {
    bridge.command({ type: 'play' });
    await until(() => clips()[1]);
    await wait(1600); // past the start-up settle time
    ev();
    live.song.playing = false; // someone hits Stop in Live
    await until(() => !s.pad.playing);
    await wait(100);
    assert.deepStrictEqual(ev().map((e) => e[0]), ['stopClips', 'stopClips', 'metronome', 'tempo', 'sigNum', 'sigDen', 'reEnableAutomation']);
  });

  await t.test('no pad clip for the key: the click still plays, with a message', async () => {
    bridge.command({ type: 'updatePadSong', id: pad.id, key: 'C#' });
    live.song.tracks[1].clips[2] = null; // remove the C# clip
    await until(() => !s.padRig.keys.includes('C#'));
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playing);
    assert.ok(!clips()[1]);
    assert.strictEqual(clips()[0], '6/8 Click');
    assert.match(s.error.text, /no clip for C#/);
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('deleting the playing song stops it', async () => {
    bridge.command({ type: 'play' });
    await until(() => live.song.playing);
    bridge.command({ type: 'deletePadSong', id: pad.id });
    await until(() => !live.song.playing);
    assert.strictEqual(s.pad, null);
  });
});
