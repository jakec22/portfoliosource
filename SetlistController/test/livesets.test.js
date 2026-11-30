// Per-service Live sets: copies of the master Live set, opened in Live on the Mac.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLiveSets } = require('../src/livesets');
const { LiveBridge } = require('../src/live');

function setup(platform = 'darwin') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livesets-'));
  const project = path.join(dir, 'Worship Project');
  fs.mkdirSync(project);
  const master = path.join(project, 'Master.als');
  fs.writeFileSync(master, 'MASTER-TEMPLATE');
  const bridge = new LiveBridge(); // not started: only the setlist document is used
  const opened = [];
  const handle = createLiveSets({ bridge, platform, open: async (args) => { opened.push(args); } });
  return { dir, project, master, bridge, opened, handle };
}

test('master Live set: checked before it is remembered', async () => {
  const { dir, master, bridge, handle } = setup();
  await assert.rejects(handle('POST', 'template', { path: '' }), /full path/);
  await assert.rejects(handle('POST', 'template', { path: 'Master.als' }), /starting with \//);
  await assert.rejects(handle('POST', 'template', { path: path.join(dir, 'notes.txt') }), /\.als/);
  await assert.rejects(handle('POST', 'template', { path: path.join(dir, 'Missing.als') }), /Can’t find/);
  const r = await handle('POST', 'template', { path: `"${master}"` }); // quotes from "Copy as Pathname" are fine
  assert.deepStrictEqual([r.template, r.templateOk, r.liveSet], [master, true, null]);
  assert.strictEqual(bridge.state.liveTemplate, master);
});

test('create: copies the master into its own project folder, named after the setlist, never overwriting', async () => {
  const { project, master, bridge, handle } = setup();
  await assert.rejects(handle('POST', 'create'), /master Live set first/);
  await handle('POST', 'template', { path: master });
  bridge.command({ type: 'newSetlist', name: 'Dec 6: Sunday / AM', copy: false });
  const r = await handle('POST', 'create');
  assert.strictEqual(r.liveSet.file, 'Dec 6- Sunday - AM.als', 'characters Finder dislikes are replaced');
  assert.strictEqual(path.dirname(r.liveSet.path), project, 'same project folder as the master');
  assert.strictEqual(fs.readFileSync(r.liveSet.path, 'utf8'), 'MASTER-TEMPLATE');
  assert.strictEqual(bridge.state.liveSet.path, r.liveSet.path);

  // A file with that name already there: a new name, the old file untouched.
  fs.writeFileSync(path.join(project, 'Other.als'), 'KEEP ME');
  bridge.command({ type: 'newSetlist', name: 'Other', copy: false });
  const r2 = await handle('POST', 'create');
  assert.strictEqual(r2.liveSet.file, 'Other (2).als');
  assert.strictEqual(fs.readFileSync(path.join(project, 'Other.als'), 'utf8'), 'KEEP ME');

  // Each setlist keeps its own Live set.
  bridge.command({ type: 'selectSetlist', name: 'Dec 6: Sunday / AM' });
  assert.strictEqual((await handle('GET', 'status')).liveSet.file, 'Dec 6- Sunday - AM.als');
  assert.ok(bridge.setlist.setlists.find((x) => x.name === 'Other').liveSet.path.endsWith('Other (2).als'), 'saved in the setlist file');
});

test('open and reveal: only the setlist’s own .als, only on the Mac', async () => {
  const { master, bridge, handle, opened } = setup();
  await handle('POST', 'template', { path: master });
  await assert.rejects(handle('POST', 'open'), /no Live set yet/);
  const { liveSet } = await handle('POST', 'create');
  const r = await handle('POST', 'open');
  assert.strictEqual(r.opened, true);
  await handle('POST', 'reveal');
  assert.deepStrictEqual(opened, [[liveSet.path], ['-R', liveSet.path]]);

  // Moved or renamed in Finder: say so, offer to make a new copy or unlink.
  fs.unlinkSync(liveSet.path);
  assert.strictEqual((await handle('GET', 'status')).liveSet.exists, false);
  await assert.rejects(handle('POST', 'open'), /Can’t find/);
  const f = await handle('POST', 'forget');
  assert.strictEqual(f.liveSet, null);
  assert.strictEqual(bridge.state.liveSet, null);

  const { handle: onLinux, master: m2 } = setup('linux');
  await onLinux('POST', 'template', { path: m2 });
  await onLinux('POST', 'create');
  await assert.rejects(onLinux('POST', 'open'), /only works on the Mac/);
});
