// Runs the real bridge against the fake Live over UDP and checks timing.
// Uses a fast tempo so tests finish quickly. Run: npm test

const test = require('node:test');
const assert = require('node:assert');
const osc = require('../src/osc');
const { LiveBridge } = require('../src/live');
const { createFakeLive } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('OSC round trip', () => {
  const [m] = osc.decode(osc.encode('/a/b', [1, 2.5, 'hi', osc.f(3), true]));
  assert.deepStrictEqual(m, { address: '/a/b', args: [1, 2.5, 'hi', 3, true] });
});

test('bridge against fake Live', async (t) => {
  // 480 BPM = 8 beats/s; 1 bar quantization
  const cues = [['Intro', 0], ['Verse 1', 16], ['Chorus', 48], ['Verse 2', 80], ['Bridge', 112], ['Outro', 128]];
  const live = await createFakeLive({ port: 12000, replyPort: 12001, tempo: 480, cues, songLength: 144 });
  const bridge = new LiveBridge({ port: 12000, listenPort: 12001 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;

  await until(() => s.connected && s.sections.length === 6);

  await t.test('sections are sorted locators with ends', () => {
    assert.deepStrictEqual(s.sections.map((x) => [x.name, x.start, x.end]), [
      ['Intro', 0, 16], ['Verse 1', 16, 48], ['Chorus', 48, 80], ['Verse 2', 80, 112], ['Bridge', 112, 128], ['Outro', 128, 144],
    ]);
  });

  await t.test('queued jump lands exactly on the end of the current section', async () => {
    bridge.command({ type: 'play' });
    await until(() => s.playing && s.current === 1 && s.time > 17); // in Verse 1 (16–48)
    bridge.command({ type: 'queue', index: 0 }); // go back to Intro after Verse 1
    assert.strictEqual(live.song.jumps.length, 0, 'should not fire early');
    await until(() => live.song.jumps.length === 1);
    assert.deepStrictEqual(live.song.jumps[0], { to: 0, at: 48 });
    assert.strictEqual(s.queued, null);
  });

  await t.test('immediate jump is quantized to the next bar', async () => {
    await until(() => s.time > 5 && s.time < 14);
    const before = s.time;
    bridge.command({ type: 'jump', index: 2 }); // Chorus
    await until(() => live.song.jumps.length === 2);
    const j = live.song.jumps[1];
    assert.strictEqual(j.to, 48);
    assert.strictEqual(j.at % 4, 0);
    assert.ok(j.at > before && j.at - before <= 4.5);
  });

  await t.test('loop holds a section, then queue exits at loop end', async () => {
    await until(() => s.current === 2);
    bridge.command({ type: 'loop', index: 2 });
    await until(() => live.song.loop);
    // Let it wrap at least once
    await until(() => s.time > 70);
    await until(() => s.time < 60 && s.current === 2);
    bridge.command({ type: 'queue', index: 4 }); // Bridge
    await until(() => live.song.jumps.length === 3);
    assert.deepStrictEqual(live.song.jumps[2], { to: 112, at: 80 });
    assert.strictEqual(live.song.loop, false);
  });
});
