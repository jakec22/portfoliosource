// Song parsing, setlist editing, and end-of-song behaviour against the fake Live.

const test = require('node:test');
const assert = require('node:assert');
const { parseSongs, orderSongs, editSetlist, normalizeDoc } = require('../src/songs');
const { LiveBridge } = require('../src/live');
const { createFakeLive } = require('../sim/fake-live');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await wait(10); }
  throw new Error('timed out');
}
const secs = (names) => names.map((name, i) => ({ name, start: i * 16, end: (i + 1) * 16 }));

test('parseSongs groups locators into songs', () => {
  const sections = secs(['A: Intro', 'Verse', 'A: Chorus', 'END', 'Loose', 'Tail', 'END', 'B: Intro', 'B: END', 'A: Intro']);
  const songs = parseSongs(sections);
  assert.deepStrictEqual(songs.map((s) => [s.id, s.sections, s.start, s.end]), [
    ['A', [0, 1, 2], 0, 48],
    ['Loose', [4, 5], 64, 96],
    ['B', [7], 112, 128],
    ['A (2)', [9], 144, 160],
  ]);
  assert.deepStrictEqual(sections.map((s) => s.label), ['Intro', 'Verse', 'Chorus', 'End', 'Loose', 'Tail', 'End', 'Intro', 'End', 'Intro']);
});

test('a count-in never names the song; it starts the next titled song', () => {
  // Count-in at bar 1, then the titled sections. No END between songs.
  const sections = secs(['Count In', 'Glass Harbor: Intro', 'Verse', 'Chorus', 'Count In', 'Low Orbit: Intro', 'Low Orbit: Verse', 'END']);
  const songs = parseSongs(sections);
  assert.deepStrictEqual(songs.map((s) => [s.title, s.sections, s.start]), [
    ['Glass Harbor', [0, 1, 2, 3], 0],
    ['Low Orbit', [4, 5, 6], 64],
  ]);
  assert.strictEqual(sections[0].label, 'Count In');
  assert.strictEqual(sections[4].songId, 'Low Orbit');

  // After an END, any plain locators wait for the next title.
  const s2 = secs(['A: Intro', 'END', 'Click', 'Pad swell', 'B: Verse', 'END']);
  assert.deepStrictEqual(parseSongs(s2).map((s) => [s.title, s.sections]), [['A', [0]], ['B', [2, 3, 4]]]);

  // A trailing click before END stays with its song.
  assert.deepStrictEqual(parseSongs(secs(['A: Intro', 'Click', 'END'])).map((s) => [s.title, s.sections]), [['A', [0, 1]]]);

  // A song with only plain names is named after its first non-count-in locator.
  assert.deepStrictEqual(parseSongs(secs(['Count In', 'Interlude', 'Drone', 'END'])).map((s) => s.title), ['Interlude']);
});

test('orderSongs follows the setlist and appends new songs', () => {
  const songs = parseSongs(secs(['A: x', 'B: x', 'C: x']));
  const v1 = { songs: [{ id: 'C', notes: 'capo 2', after: 'next' }, { id: 'Gone', notes: 'keep me' }, { id: 'A', skip: true }] };
  const out = orderSongs(songs, v1);
  assert.deepStrictEqual(out.map((s) => [s.id, s.skip, s.after, s.notes]), [
    ['C', false, 'next', 'capo 2'], ['A', true, 'stop', ''], ['B', false, 'stop', ''],
  ]);
  const edited = editSetlist(v1, out, (list) => list.splice(0, 0, ...list.splice(2, 1)));
  assert.deepStrictEqual(edited.setlists[0].songs.map((e) => e.id), ['B', 'C', 'A', 'Gone']);
  assert.deepStrictEqual(edited.notes, { C: 'capo 2', Gone: 'keep me' }, 'v1 notes carried over');
  assert.strictEqual(edited.active, 'Main');
});

test('each setlist has its own order and skips; notes are shared', () => {
  const songs = parseSongs(secs(['A: x', 'B: x', 'C: x']));
  const doc = normalizeDoc({ version: 2, active: 'Short', notes: { B: 'drop D' }, setlists: [
    { name: 'Full', songs: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] },
    { name: 'Short', targetEnd: '21:30', songs: [{ id: 'C' }, { id: 'B', after: 'next' }, { id: 'A', skip: true }] },
  ] });
  assert.deepStrictEqual(orderSongs(songs, doc).map((s) => [s.id, s.skip, s.after, s.notes]), [
    ['C', false, 'stop', ''], ['B', false, 'next', 'drop D'], ['A', true, 'stop', ''],
  ]);
  assert.deepStrictEqual(orderSongs(songs, { ...doc, active: 'Full' }).map((s) => s.id), ['A', 'B', 'C']);
  assert.strictEqual(normalizeDoc({ ...doc, active: 'Nope' }).active, 'Full', 'unknown active falls back');
});

test('end of song against fake Live', async (t) => {
  const live = await createFakeLive({ port: 12100, replyPort: 12101, tempo: 960 });
  const bridge = new LiveBridge({ port: 12100, listenPort: 12101 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  assert.deepStrictEqual(s.songs.map((x) => x.title), ['Glass Harbor', 'Low Orbit', 'Paper Lanterns']);

  await t.test('after "stop": stops at the END marker and parks on the next song', async () => {
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    bridge.command({ type: 'continue' });
    await until(() => s.playing && s.time > 70);
    await until(() => !live.song.playing);
    const stoppedAt = live.song.stopPos;
    assert.ok(stoppedAt > 94 && stoppedAt <= 96, `stopped at ${stoppedAt}`);
    await until(() => live.song.time === 104);
    await until(() => s.songs[s.currentSong]?.title === 'Low Orbit');
  });

  await t.test('after "next": segues into the next setlist song on the downbeat', async () => {
    bridge.command({ type: 'moveSong', id: 'Paper Lanterns', to: 1 }); // Glass Harbor → Paper Lanterns
    bridge.command({ type: 'updateSong', id: 'Glass Harbor', after: 'next' });
    assert.deepStrictEqual(s.songs.map((x) => x.title), ['Glass Harbor', 'Paper Lanterns', 'Low Orbit']);
    bridge.command({ type: 'restartSong' }); // stopped at Low Orbit start → back to previous: Paper Lanterns
    await until(() => live.song.time === 240);
    bridge.command({ type: 'playSong', id: 'Glass Harbor' });
    await until(() => live.song.time === 0);
    live.song.jumps.length = 0;
    bridge.command({ type: 'continue' });
    await until(() => live.song.jumps.length === 1);
    assert.deepStrictEqual(live.song.jumps[0], { to: 240, at: 96 });
    assert.ok(live.song.playing);
  });

  await t.test('next song while playing: at the end of the section, or of the song', async () => {
    await until(() => s.time > 260 && s.time < 280); // Paper Lanterns: Verse (256–288)
    bridge.command({ type: 'nextSong', at: 'section' }); // → Low Orbit
    await until(() => live.song.jumps.length === 2);
    assert.deepStrictEqual(live.song.jumps[1], { to: 104, at: 288 });
    await until(() => s.time > 106 && s.time < 120); // Low Orbit: Intro; song ends at 232
    bridge.command({ type: 'playSong', id: 'Glass Harbor' }); // default: end of song
    await wait(300);
    assert.strictEqual(live.song.jumps.length, 2, 'must wait for the end of the song');
    await until(() => live.song.jumps.length === 3);
    assert.deepStrictEqual(live.song.jumps[2], { to: 0, at: 232 });
  });
});

test('moving songs around in Live keeps the setlist mapping', async (t) => {
  const live = await createFakeLive({ port: 12400, replyPort: 12401, tempo: 120 });
  const bridge = new LiveBridge({ port: 12400, listenPort: 12401 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  // Setlist order: Paper Lanterns, Glass Harbor, Low Orbit, with options set.
  bridge.command({ type: 'moveSong', id: 'Paper Lanterns', to: 0 });
  bridge.command({ type: 'updateSong', id: 'Glass Harbor', notes: 'Capo 2', after: 'next' });
  bridge.command({ type: 'queue', index: s.songs[2].sections[1] }); // Low Orbit: Verse
  const queuedName = s.sections[s.queued.index].name;

  // Rearrange the Live arrangement: Low Orbit first, Glass Harbor last.
  const shift = { 'Glass Harbor': 400, 'Low Orbit': -104, 'Paper Lanterns': -100 };
  let song = null;
  live.song.cues = live.song.cues.map(([name, beat]) => {
    if (name !== 'END') song = name.split(':')[0];
    return [name, beat + shift[song]];
  });
  live.song.songLength = 500;
  await until(() => s.sections.length && s.sections[0].name === 'Low Orbit: Intro', 5000);

  assert.deepStrictEqual(s.songs.map((x) => x.title), ['Paper Lanterns', 'Glass Harbor', 'Low Orbit'], 'setlist order kept');
  const gh = s.songs.find((x) => x.id === 'Glass Harbor');
  assert.deepStrictEqual([gh.notes, gh.after, gh.start], ['Capo 2', 'next', 400], 'options kept, new position used');
  assert.strictEqual(s.sections[s.queued.index].name, queuedName, 'queued jump follows its section');
  assert.strictEqual(s.sections[s.queued.index].start, 16);
});

test('back button queues the start of the song, twice goes to the previous song', async (t) => {
  const live = await createFakeLive({ port: 12500, replyPort: 12501, tempo: 960 });
  const bridge = new LiveBridge({ port: 12500, listenPort: 12501 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  bridge.command({ type: 'playSong', id: 'Low Orbit' });
  await until(() => live.song.time === 104);
  bridge.command({ type: 'continue' });
  await until(() => s.time > 125 && s.time < 140); // Low Orbit: Verse (120–152)
  live.song.jumps.length = 0;
  bridge.command({ type: 'restartSong', at: 'section' });
  assert.strictEqual(s.sections[s.queued.index].name, 'Low Orbit: Intro', 'restart is queued');
  assert.strictEqual(live.song.jumps.length, 0, 'not sent immediately');
  await until(() => live.song.jumps.length === 1);
  assert.deepStrictEqual(live.song.jumps[0], { to: 104, at: 152 });

  await until(() => s.time > 106 && s.time < 118); // back in Low Orbit: Intro
  bridge.command({ type: 'restartSong', at: 'section' });
  bridge.command({ type: 'restartSong', at: 'section' }); // pressed again → previous song
  assert.strictEqual(s.sections[s.queued.index].name, 'Glass Harbor: Intro');
  await until(() => live.song.jumps.length === 2);
  assert.deepStrictEqual(live.song.jumps[1], { to: 0, at: 120 });
});

test('restart button puts the playhead on the song start immediately', async (t) => {
  const live = await createFakeLive({ port: 12600, replyPort: 12601, tempo: 480 });
  const bridge = new LiveBridge({ port: 12600, listenPort: 12601 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  bridge.command({ type: 'playSong', id: 'Low Orbit' });
  await until(() => live.song.time === 104);
  bridge.command({ type: 'continue' });
  await until(() => s.time > 125 && s.time < 140); // Low Orbit: Verse
  bridge.command({ type: 'loop', index: s.current });
  bridge.command({ type: 'restartNow' });
  await wait(50); // well under one beat at this tempo
  assert.ok(live.song.time >= 104 && live.song.time < 106, `playhead at ${live.song.time}`);
  assert.strictEqual(live.song.playing, true, 'keeps playing');
  assert.strictEqual(live.song.loop, false, 'loop released');
  assert.strictEqual(s.queued, null);
});

test('restart falls back to a locator jump if Live ignores the playhead move', async (t) => {
  const live = await createFakeLive({ port: 12700, replyPort: 12701, tempo: 480, ignoreSetTime: true });
  const bridge = new LiveBridge({ port: 12700, listenPort: 12701 });
  const problems = [];
  bridge.on('problem', (p) => problems.push(p));
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  bridge.command({ type: 'continue' });
  await until(() => s.time > 20 && s.time < 30); // Glass Harbor: Verse
  bridge.command({ type: 'restartNow' });
  await until(() => live.song.jumps.length === 1);
  assert.strictEqual(live.song.jumps[0].to, 0);
  assert.strictEqual(live.song.jumps[0].at % 4, 0, 'lands on a bar line');
  assert.match(problems[0], /didn't move the playhead/);
  assert.ok(s.error, 'problem is shown in the page');
});

test('restart while stopped moves Live with a locator jump', async (t) => {
  const live = await createFakeLive({ port: 12800, replyPort: 12801, tempo: 480, ignoreSetTime: true });
  const bridge = new LiveBridge({ port: 12800, listenPort: 12801 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  live.song.time = 130; // stopped in the middle of Low Orbit
  await until(() => s.current >= 0 && s.songs[s.currentSong].title === 'Low Orbit');
  bridge.command({ type: 'restartNow' });
  await until(() => live.song.time === 104);
  assert.deepStrictEqual(live.song.jumps, [{ to: 104, at: 104 }]);
  assert.strictEqual(live.song.playing, false, 'stays stopped');
  assert.strictEqual(s.error, null, 'no false alarm');
});

test('stop mid-song, restart, play: starts from the top of the song', async (t) => {
  const live = await createFakeLive({ port: 12900, replyPort: 12901, tempo: 480 });
  const bridge = new LiveBridge({ port: 12900, listenPort: 12901 });
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);

  bridge.command({ type: 'playSong', id: 'Low Orbit' });
  await until(() => live.song.time === 104);
  bridge.command({ type: 'play' });
  await until(() => s.time > 130 && s.time < 150);
  bridge.command({ type: 'stop' });
  await until(() => !s.playing);
  bridge.command({ type: 'restartNow' });
  await wait(100);
  bridge.command({ type: 'play' });
  await until(() => s.playing);
  assert.ok(live.song.time >= 104 && live.song.time < 110, `playing from ${live.song.time}`);
});

test('setlist commands: new, switch, rename, delete, target time, set timer', async (t) => {
  const live = await createFakeLive({ port: 13000, replyPort: 13001, tempo: 480 });
  const bridge = new LiveBridge({ port: 13000, listenPort: 13001 });
  const saved = [];
  bridge.on('setlist', (doc) => saved.push(doc));
  await bridge.start();
  t.after(() => { bridge.stop(); live.close(); });
  const s = bridge.state;
  await until(() => s.connected && s.songs.length === 3);
  const order = () => s.songs.map((x) => x.title);

  bridge.command({ type: 'updateSong', id: 'Low Orbit', notes: 'Key change' });
  bridge.command({ type: 'newSetlist', name: 'Short' }); // copy of Main, becomes active
  bridge.command({ type: 'moveSong', id: 'Paper Lanterns', to: 0 });
  bridge.command({ type: 'updateSong', id: 'Glass Harbor', skip: true });
  bridge.command({ type: 'setTarget', time: '21:30' });
  assert.deepStrictEqual([s.activeSetlist, s.setlists, order(), s.targetEnd], ['Short', ['Main', 'Short'], ['Paper Lanterns', 'Glass Harbor', 'Low Orbit'], '21:30']);
  assert.strictEqual(s.songs.find((x) => x.id === 'Low Orbit').notes, 'Key change', 'notes shared');

  bridge.command({ type: 'selectSetlist', name: 'Main' });
  assert.deepStrictEqual([order(), s.songs[0].skip, s.targetEnd], [['Glass Harbor', 'Low Orbit', 'Paper Lanterns'], false, null]);
  assert.throws(() => bridge.command({ type: 'newSetlist', name: 'Short' }), /already/);

  bridge.command({ type: 'selectSetlist', name: 'Short' });
  bridge.command({ type: 'renameSetlist', to: 'Festival' });
  bridge.command({ type: 'deleteSetlist' });
  assert.deepStrictEqual([s.setlists, s.activeSetlist], [['Main'], 'Main']);
  assert.throws(() => bridge.command({ type: 'deleteSetlist' }), /only setlist/);
  assert.strictEqual(saved.at(-1).setlists.length, 1, 'saved to file');

  assert.strictEqual(s.setStartedAt, null);
  bridge.command({ type: 'play' });
  await until(() => s.playing);
  assert.ok(Date.now() - s.setStartedAt < 1000, 'set timer starts on first play');
  const first = s.setStartedAt;
  bridge.command({ type: 'stop' });
  await until(() => !s.playing);
  bridge.command({ type: 'play' });
  await until(() => s.playing);
  assert.strictEqual(s.setStartedAt, first, 'keeps running across stops');
  bridge.command({ type: 'resetSetTimer' });
  assert.ok(s.setStartedAt >= first);
});
