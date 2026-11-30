// Voice cues: the bridge writes a one-bar cue clip on the "Cues" track and
// launches it so it starts one bar before each section change.

const test = require('node:test');
const assert = require('node:assert');
const { cueWord, cueNotes, DEFAULT_MAP: M } = require('../src/cues');
const { LiveBridge } = require('../src/live');
const { createFakeLive, COUNT_IN_SET } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}

test('section names become cue words', () => {
  assert.deepStrictEqual(['Verse 2', 'PRE CHORUS', 'pre-chorus', 'Chorus', 'Last Chorus', 'Count In', 'Synth Riff', 'Bridge 1', 'Outro'].map((l) => cueWord(l)),
    ['Verse', 'Pre-Chorus', 'Pre-Chorus', 'Chorus', null, null, null, 'Bridge', 'Outro']);
});

test('a cue bar: the name on beat 1, then the count for the rest of the bar', () => {
  const pc = (label, n, d) => cueNotes(label, n, d).notes.map((x) => [x.pitch, x.start]);
  assert.deepStrictEqual(pc('Chorus', 4, 4), [[M.Chorus, 0], [M['2'], 1], [M['3'], 2], [M['4'], 3]]);
  assert.deepStrictEqual(pc('Verse', 3, 4), [[M.Verse, 0], [M['2'], 1], [M['3'], 2]]);
  assert.deepStrictEqual(pc('Bridge', 6, 8), [[M.Bridge, 0], [M['2'], 1.5]], '6/8 counts the dotted beats');
  assert.deepStrictEqual(pc('Tag', 12, 8), [[M.Tag, 0], [M['2'], 1.5], [M['3'], 3], [M['4'], 4.5]]);
  assert.deepStrictEqual(pc('Synth Riff', 4, 4), [[M['1'], 0], [M['2'], 1], [M['3'], 2], [M['4'], 3]], 'no sample for the name: just the count');
  assert.strictEqual(cueNotes('Chorus', 6, 8).length, 3, 'clip length = one bar in quarter notes');
});

test('cues in Live', async (t) => {
  // Glass Harbor: Count In 0, Intro 4, Verse 20, Chorus 52, Outro 84, END 100. 480 BPM = 8 beats/s.
  const live = await createFakeLive({ port: 14000, replyPort: 14001, tempo: 480, cuesTrack: true, ...COUNT_IN_SET });
  const bridge = new LiveBridge({ port: 14000, listenPort: 14001 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3 && s.cues.track !== null);
  const played = () => live.song.cuesPlayed;
  const cueAt = (beat) => played().find((c) => Math.abs(c.at - beat) < 1e-6);
  const secIndex = (name) => s.sections.findIndex((x) => x.name === name);

  const startAt = async (beat) => {
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    await until(() => live.song.time === 0);
    bridge.command({ type: 'play' });
    await until(() => s.playing);
    live.song.time = beat;
  };

  await t.test('the next section is announced one bar before it: "Verse, 2, 3, 4" at bar 5', async () => {
    await startAt(8);
    await until(() => cueAt(16));
    assert.deepStrictEqual(cueAt(16).notes, [[M.Verse, 0], [M['2'], 1], [M['3'], 2], [M['4'], 3]]);
  });

  await t.test('queue changed during the bar before the cue: the cue follows it', async () => {
    await until(() => s.time > 44.5 && s.time < 47); // Chorus is due at 52; its cue (starting 48) is already launched
    assert.strictEqual(s.cues.next && s.cues.next.word, 'Chorus');
    bridge.command({ type: 'queue', index: secIndex('Outro') });
    await until(() => cueAt(48));
    assert.strictEqual(cueAt(48).notes[0][0], M.Outro, 'says "Outro", not "Chorus"');
    await until(() => s.time > 85 && s.time < 90); // landed on the Outro
  });

  await t.test('the song stops at its END: no cue', async () => {
    await until(() => !live.song.playing, 8000);
    assert.ok(!cueAt(96), 'nothing announced after the last section');
  });

  await t.test('a loop announces its own section before each repeat', async () => {
    await startAt(30);
    await until(() => s.current === secIndex('Chorus'), 8000);
    bridge.command({ type: 'loop', index: s.current });
    await until(() => cueAt(80));
    assert.strictEqual(cueAt(80).notes[0][0], M.Chorus);
    bridge.command({ type: 'unloop' });
    bridge.command({ type: 'stop' });
    await until(() => !live.song.playing);
  });

  await t.test('cues off: nothing is launched', async () => {
    bridge.command({ type: 'cuesOn', on: false });
    const n = played().length;
    await startAt(12);
    await until(() => s.time > 18);
    assert.strictEqual(played().length, n);
    bridge.command({ type: 'stop' });
    bridge.command({ type: 'cuesOn', on: true });
  });
});
