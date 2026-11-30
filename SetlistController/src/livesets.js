// Per-service Live sets, made from a master Live set (your template with the
// Pads and Click tracks, the Click & Pad locator and named channels).
//
//   GET  liveset/status            { template, templateOk, liveSet, canOpen }
//   POST liveset/template { path } remember the master .als
//   POST liveset/create            copy the master for the active setlist
//   POST liveset/open              open the active setlist's set in Live
//   POST liveset/reveal            show it in Finder
//   POST liveset/forget            unlink it from the setlist (the file stays)
//
// Copies go in the master's own folder (the same Live project), so samples the
// master uses (pads, click) are still found. Nothing is ever overwritten, and
// only .als files this app created are opened.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const macOpen = (args) => new Promise((resolve, reject) => execFile('open', args, (err) => (err ? reject(err) : resolve())));

function createLiveSets({ bridge, open = macOpen, platform = process.platform }) {
  const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const isAls = (p) => /\.als$/i.test(p);
  const active = () => bridge.setlist.setlists.find((x) => x.name === bridge.setlist.active) || bridge.setlist.setlists[0];
  // A file name from the setlist's name: no characters Finder or Live dislike.
  const safeName = (n) => String(n).replace(/[\/\\:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Service';

  function status() {
    const t = bridge.setlist.liveTemplate;
    const ls = active().liveSet;
    return {
      template: t || null,
      templateOk: !!t && isFile(t),
      liveSet: ls ? { path: ls.path, file: path.basename(ls.path), exists: isFile(ls.path), createdAt: ls.createdAt || null } : null,
      canOpen: platform === 'darwin',
    };
  }

  return async function handle(method, route, body = {}) {
    if (method === 'GET' && route === 'status') return status();

    if (method === 'POST' && route === 'template') {
      let p = String(body.path || '').trim().replace(/^["']|["']$/g, '');
      if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1));
      if (!p) throw new Error('Paste the full path of your master Live set (.als).');
      if (!path.isAbsolute(p)) throw new Error('Use the full path, starting with / (for example /Users/you/Music/Worship Project/Master.als).');
      if (!isAls(p)) throw new Error('That isn’t a Live set: the file should end in .als.');
      if (!isFile(p)) throw new Error(`Can’t find ${p} on this Mac.`);
      bridge.setLiveTemplate(p);
      return status();
    }

    if (method === 'POST' && route === 'create') {
      const t = bridge.setlist.liveTemplate;
      if (!t || !isFile(t)) throw new Error('Set your master Live set first.');
      const list = active();
      const dir = path.dirname(t);
      const base = safeName(list.name);
      let target = path.join(dir, `${base}.als`);
      for (let k = 2; isFile(target) || target === t; k++) target = path.join(dir, `${base} (${k}).als`);
      fs.copyFileSync(t, target, fs.constants.COPYFILE_EXCL); // never overwrites
      bridge.setLiveSet(list.name, { path: target, createdAt: new Date().toISOString() });
      return status();
    }

    const ls = active().liveSet;
    if (method === 'POST' && (route === 'open' || route === 'reveal')) {
      if (!ls) throw new Error('This setlist has no Live set yet.');
      if (!isAls(ls.path) || !isFile(ls.path)) throw new Error(`Can’t find ${path.basename(ls.path)} any more. It may have been moved or renamed.`);
      if (platform !== 'darwin') throw new Error('Opening Live sets only works on the Mac.');
      await open(route === 'reveal' ? ['-R', ls.path] : [ls.path]);
      return { ...status(), opened: route === 'open' };
    }

    if (method === 'POST' && route === 'forget') {
      bridge.setLiveSet(active().name, null);
      return status();
    }

    throw new Error(`Unknown Live set request: ${method} ${route}`);
  };
}

module.exports = { createLiveSets };
