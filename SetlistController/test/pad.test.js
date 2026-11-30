// Click & pad songs: not in the arrangement. The bridge plays them in Live:
// tempo + time signature + Live's metronome, the playhead on the "Click & Pad"
// locator, and the key's clip on the Pads track. Leaving puts Live back.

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
  await until(() => s.connected && s.songs.length === 3 && s.padRig.keys.length === 12);
  assert.deepStrictEqual([s.padRig.track, s.padRig.clickArea], [1, 352]);
  const title = () => s.songs[s.currentSong] && s.songs[s.currentSong].title;
  const ev = () => live.song.events.splice(0);

  bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 90, sigNum: 6, sigDen: 8, key: 'Eb', after: 'Glass Harbor' });
  const pad = s.songs.find((x) => x.title === 'Interlude');
  assert.deepStrictEqual(s.songs.map((x) => x.title), ['Glass Harbor', 'Interlude', 'Low Orbit', 'Paper Lanterns']);

  await t.test('pick it, then Play: tempo, time signature, metronome, Click & Pad locator, pad clip', async () => {
    bridge.command({ type: 'playSong', id: pad.id });
    assert.deepStrictEqual([title(), s.pad.playing], ['Interlude', false]);
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playing && live.song.playingClip);
    assert.deepStrictEqual(ev(), [['tempo', 90], ['sigNum', 6], ['sigDen', 8], ['metronome', true], ['fire', 'Eb Pad']]);
    assert.ok(live.song.time >= 352, `plays on the Click & Pad locator (at ${live.song.time})`);
    await wait(1700);
    assert.deepStrictEqual([s.pad.playing, s.playing, title()], [true, true, 'Interlude'], 'stays the current song while Live runs');
  });

  await t.test('Stop: pad stops, metronome off, tempo and time signature back', async () => {
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
    assert.deepStrictEqual(ev(), [['stopClips'], ['metronome', false], ['tempo', 480], ['sigNum', 4], ['sigDen', 4], ['reEnableAutomation']]);
    assert.deepStrictEqual([s.pad.playing, title()], [false, 'Interlude'], 'still ready');
  });

  await t.test('from one click & pad song to another while playing: new tempo and clip, Live keeps running', async () => {
    bridge.command({ type: 'addPadSong', title: 'Prayer', bpm: 60, sigNum: 4, sigDen: 4, key: 'A', after: pad.id });
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClip);
    ev();
    bridge.command({ type: 'nextSong' });
    assert.deepStrictEqual([title(), s.pad.playing], ['Prayer', true]);
    await wait(100);
    assert.deepStrictEqual(ev(), [['tempo', 60], ['sigNum', 4], ['sigDen', 4], ['metronome', true], ['fire', 'A']]);
    assert.ok(live.song.playing);
  });

  await t.test('on to a Live song: everything put back, the Live song is ready', async () => {
    bridge.command({ type: 'nextSong' }); // Low Orbit
    await until(() => !live.song.playing && live.song.time === 104 && title() === 'Low Orbit');
    assert.deepStrictEqual(ev().map((e) => e[0]), ['stopClips', 'metronome', 'tempo', 'sigNum', 'sigDen', 'reEnableAutomation']);
    assert.strictEqual(live.song.tempo, 480);
    assert.deepStrictEqual([s.pad, title()], [null, 'Low Orbit']);
  });

  await t.test('queued while a Live song plays: Live stops on the boundary, then the click & pad song starts', async () => {
    bridge.command({ type: 'play' });
    await until(() => s.playing && s.time > 110 && s.time < 120); // Low Orbit: Intro (108–124)
    bridge.command({ type: 'playSong', id: pad.id, at: 'section' });
    assert.deepStrictEqual(s.queued, { pad: pad.id, at: 'section' });
    await until(() => live.song.playingClip && live.song.playingClip.name === 'Eb Pad');
    assert.ok(live.song.events.some((e) => e[0] === 'tempo' && e[1] === 90));
    assert.strictEqual(title(), 'Interlude');
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('stopped in Live itself: the bridge puts things back too', async () => {
    bridge.command({ type: 'play' });
    await until(() => live.song.playingClip);
    await wait(1600); // past the start-up settle time
    ev();
    live.song.playing = false; // someone hits Stop in Live
    await until(() => !s.pad.playing);
    await wait(100);
    assert.deepStrictEqual(ev().map((e) => e[0]), ['stopClips', 'metronome', 'tempo', 'sigNum', 'sigDen', 'reEnableAutomation']);
  });

  await t.test('no pad clip for the key: the click still plays, with a message', async () => {
    bridge.command({ type: 'updatePadSong', id: pad.id, key: 'C#' });
    live.song.tracks[1].clips[2] = null; // remove the C# clip
    await until(() => !s.padRig.keys.includes('C#'));
    ev();
    bridge.command({ type: 'play' });
    await until(() => live.song.playing);
    assert.ok(!live.song.playingClip);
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
