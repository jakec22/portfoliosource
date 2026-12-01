// Only this song's tracks: the mixer shows the tracks the selected song uses,
// and Live mutes the ones that neither this song nor the next one needs.

const test = require('node:test');
const assert = require('node:assert');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET, COUNT_IN_ARRANGEMENT } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('only this song\'s tracks', async (t) => {
  const live = await createFakeLive({ port: 14400, replyPort: 14401, tempo: 480, arrangement: COUNT_IN_ARRANGEMENT, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14400, listenPort: 14401 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  const names = () => (s.mixer.shown || []).map((i) => s.mixer.tracks[i].name);
  const mutedInLive = () => live.song.tracks.filter((x) => x.mute).map((x) => x.name);
  const idx = (n) => live.song.tracks.findIndex((x) => x.name === n);
  await until(() => s.connected && s.songs.length === 3 && s.mixer.shown);

  await t.test('the mixer shows the selected song\'s tracks (groups, Click and Pads, and tracks with no arrangement clips included)', async () => {
    assert.strictEqual(s.mixer.song, 'Glass Harbor');
    assert.deepStrictEqual(names(), ['Click', 'Pads', 'Band', 'Drums', 'Bass', 'Keys', 'Electric Guitar', 'Acoustic', 'Vocals', 'Tracks']);
  });

  await t.test('Live mutes what neither this song nor the next one uses', async () => {
    await until(() => mutedInLive().length === 1);
    assert.deepStrictEqual(mutedInLive(), ['BGVs'], 'Glass Harbor → Low Orbit: only BGVs sit both out');
  });

  await t.test('another song selected: the mixer follows, and its tracks are unmuted before it plays', async () => {
    bridge.command({ type: 'playSong', id: 'Low Orbit' });
    await until(() => s.mixer.song === 'Low Orbit');
    assert.ok(!names().includes('Electric Guitar') && !names().includes('BGVs'));
    await until(() => mutedInLive().length === 0);
    assert.deepStrictEqual(mutedInLive(), [], 'Paper Lanterns is next and uses everything');
  });

  await t.test('tracks you mute are yours: never unmuted by the app', async () => {
    bridge.command({ type: 'setTrack', track: idx('Keys'), mute: true });
    await until(() => live.song.tracks[idx('Keys')].mute);
    bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 90, sigNum: 4, sigDen: 4, key: 'Eb', after: 'Paper Lanterns' });
    bridge.command({ type: 'playSong', id: s.songs.find((x) => x.title === 'Interlude').id });
    await until(() => s.mixer.song === 'Interlude');
    assert.deepStrictEqual(names(), ['Click', 'Pads', 'Acoustic'], 'a click & pad song: Click, Pads, and the track with no arrangement clips');
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    await until(() => s.mixer.song === 'Glass Harbor');
    await until(() => mutedInLive().join() === 'Keys,BGVs');
    bridge.command({ type: 'setTrack', track: idx('Keys'), mute: false });
  });

  await t.test('turned off: everything the app muted is unmuted; the mixer still shows the song\'s tracks', async () => {
    await until(() => mutedInLive().join() === 'BGVs');
    bridge.command({ type: 'muteUnused', on: false });
    assert.strictEqual(s.muteUnused, false);
    await until(() => mutedInLive().length === 0);
    assert.ok(names().length === 10);
    bridge.command({ type: 'muteUnused', on: true });
    await until(() => mutedInLive().join() === 'BGVs');
  });

  await t.test('quitting unmutes', async () => {
    bridge.stop();
    await until(() => mutedInLive().length === 0, 2000);
  });
});
