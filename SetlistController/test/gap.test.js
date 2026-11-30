// End of a song: "Break, then play next" — stop at the END, set up the next
// song, count down, then start it. Stop cancels; Play starts it early.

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

test('break between songs', async (t) => {
  // Glass Harbor 4–100 (END 100), Low Orbit from 104. 960 BPM = 16 beats/s.
  const live = await createFakeLive({ port: 13600, replyPort: 13601, tempo: 960, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 13600, listenPort: 13601 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  const title = () => s.songs[s.currentSong] && s.songs[s.currentSong].title;
  bridge.command({ type: 'setPadFade', in: 0, out: 0 }); // these tests check exact Live messages; fades are tested in padfade.test.js

  bridge.command({ type: 'updateSong', id: 'Glass Harbor', after: 'gap', gap: 2 });
  assert.deepStrictEqual([s.songs[0].after, s.songs[0].gap], ['gap', 2]);

  const playFrom = async (beat) => {
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    await until(() => live.song.time === 0);
    bridge.command({ type: 'play' });
    await until(() => s.playing);
    live.song.time = beat; // skip ahead to near the end
  };

  await t.test('stops at the END, sets up the next song, counts down, then starts it', async () => {
    await playFrom(80);
    await until(() => !live.song.playing);
    const stoppedAt = Date.now();
    assert.ok(live.song.stopPos > 98 && live.song.stopPos <= 100, `stopped at ${live.song.stopPos}`);
    await until(() => s.countdown && live.song.time === 104 && title() === 'Low Orbit');
    assert.strictEqual(s.countdown.id, 'Low Orbit');
    assert.ok(Math.abs(s.countdown.at - stoppedAt - 2000) < 300);
    await until(() => live.song.playing, 4000);
    const waited = Date.now() - stoppedAt;
    assert.ok(waited > 1800 && waited < 2600, `started after ${waited} ms`);
    assert.ok(live.song.time >= 104 && live.song.time < 140, 'plays the next song from its start');
    assert.strictEqual(s.countdown, null);
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('Stop during the break cancels it and stays stopped', async () => {
    await playFrom(80);
    await until(() => s.countdown);
    bridge.command({ type: 'stop' });
    assert.strictEqual(s.countdown, null);
    await wait(2600);
    assert.strictEqual(live.song.playing, false);
  });

  await t.test('Play during the break starts the next song straight away', async () => {
    await playFrom(80);
    await until(() => s.countdown && live.song.time === 104);
    bridge.command({ type: 'play' });
    assert.strictEqual(s.countdown, null);
    await until(() => live.song.playing, 500);
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('a break into a click & pad song starts its click and pad', async () => {
    bridge.command({ type: 'addPadSong', title: 'Interlude', bpm: 90, sigNum: 6, sigDen: 8, key: 'D', after: 'Glass Harbor' });
    await playFrom(80);
    await until(() => s.countdown && s.pad && !s.pad.playing);
    assert.strictEqual(title(), 'Interlude');
    await until(() => s.pad.playing && live.song.playingClips[1] === 'D', 4000);
    assert.strictEqual(live.song.playingClips[0], '6/8 Click');
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });
});
