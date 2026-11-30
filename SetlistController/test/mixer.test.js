// Mixer: every Live track's volume, pan, mute and solo, read and set over AbletonOSC.

const test = require('node:test');
const assert = require('node:assert');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('mixer', async (t) => {
  const live = await createFakeLive({ port: 13700, replyPort: 13701, tempo: 120, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13700, listenPort: 13701 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  const tracks = () => s.mixer.tracks;
  await until(() => tracks().length === 10 && tracks().every((x) => x.volume !== null && x.color !== null));

  await t.test('reads every track: name, colour, volume, pan, mute, solo', () => {
    assert.deepStrictEqual(tracks().map((x) => x.name), ['Click', 'Pads', 'Drums', 'Bass', 'Keys', 'Electric Guitar', 'Acoustic', 'Vocals', 'BGVs', 'Tracks']);
    const drums = tracks()[2];
    assert.deepStrictEqual([drums.index, drums.color, drums.pan, drums.mute, drums.solo], [2, 0xff3a34, 0, false, false]);
    assert.ok(Math.abs(drums.volume - 0.85) < 1e-6);
  });

  await t.test('setting volume, pan, mute and solo goes to Live', async () => {
    live.song.events.length = 0;
    bridge.command({ type: 'setTrack', track: 3, volume: 0.6 });
    bridge.command({ type: 'setTrack', track: 3, pan: -0.5 });
    bridge.command({ type: 'setTrack', track: 7, mute: true });
    bridge.command({ type: 'setTrack', track: 8, solo: true });
    assert.deepStrictEqual([tracks()[3].volume, tracks()[3].pan, tracks()[7].mute, tracks()[8].solo], [0.6, -0.5, true, true], 'shown straight away');
    await until(() => live.song.events.length === 4);
    const ev = live.song.events.map(([, name, prop, v]) => [name, prop, typeof v === 'number' ? Math.round(v * 100) / 100 : v]);
    assert.deepStrictEqual(ev, [['Bass', 'volume', 0.6], ['Bass', 'panning', -0.5], ['Vocals', 'mute', 1], ['BGVs', 'solo', 1]]);
    assert.ok(Math.abs(live.song.tracks[3].volume - 0.6) < 1e-6);
  });

  await t.test('a change made in Live shows up', async () => {
    await wait(800); // past the echo hold
    live.setTrack(4, 'volume', 0.42); // someone moves the Keys fader in Live
    live.setTrack(4, 'mute', 1);
    await until(() => Math.abs(tracks()[4].volume - 0.42) < 1e-6 && tracks()[4].mute === true, 2000);
  });

  await t.test('while a fader is being moved, Live’s echo of an older value is ignored', async () => {
    bridge.command({ type: 'setTrack', track: 5, volume: 0.9 });
    live.setTrack(5, 'volume', 0.3); // a stale reply arriving mid-drag
    await wait(150);
    assert.strictEqual(tracks()[5].volume, 0.9);
  });

  await t.test('values are kept in range; unknown tracks are refused', () => {
    bridge.command({ type: 'setTrack', track: 2, volume: 7, pan: -9 });
    assert.deepStrictEqual([tracks()[2].volume, tracks()[2].pan], [1, -1]);
    assert.throws(() => bridge.command({ type: 'setTrack', track: 99, mute: true }), /No track 99/);
  });

  await t.test('level meters: only while the Mixer is open; follow playback and mute', async () => {
    const got = [];
    bridge.on('meters', (m) => got.push(m.slice()));
    await wait(400);
    assert.ok(got.length === 0 || got.every((m) => m.every((v) => !v)), 'nothing while the Mixer is closed');
    bridge.command({ type: 'setTrack', track: 2, mute: false });
    bridge.command({ type: 'setTrack', track: 8, solo: false }); // an earlier test left BGVs soloed
    bridge.command({ type: 'play' });
    await until(() => s.playing);
    bridge.command({ type: 'mixerOpen' });
    await until(() => got.length && got[got.length - 1][2] > 0, 3000);
    const last = got[got.length - 1];
    assert.strictEqual(last.length, tracks().length, 'one level per track');
    assert.strictEqual(last[7], 0, 'the muted Vocals track reads 0');
    bridge.command({ type: 'setTrack', track: 3, solo: true });
    await until(() => { const m = got[got.length - 1]; return m[3] > 0 && m[2] === 0; }, 3000); // soloing Bass silences the rest
    bridge.command({ type: 'setTrack', track: 3, solo: false });
    bridge.command({ type: 'stop' });
    await until(() => got[got.length - 1].every((v) => !v), 3000);
  });

  await t.test('a renamed or added track updates the strips', async () => {
    live.song.tracks.push({ name: 'Choir', clips: [], volume: 0.85, panning: 0, mute: 0, solo: 0, color: 0x777777 });
    await until(() => tracks().length === 11 && tracks()[10].volume !== null, 4000);
    assert.strictEqual(tracks()[10].name, 'Choir');
    assert.ok(Math.abs(tracks()[3].volume - 0.6) < 1e-6, 'existing strips keep their values');
  });
});
