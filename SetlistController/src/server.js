// HTTP server: serves the test page, streams state over Server-Sent Events,
// and takes commands as JSON POSTs. No dependencies.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LiveBridge } = require('./live');
const { createPcoClient } = require('./pco');
const { createPcoRoutes } = require('./pco-routes');

const HTTP_PORT = Number(process.env.HTTP_PORT || 3080);
const bridge = new LiveBridge({
  host: process.env.LIVE_HOST || '127.0.0.1',
  port: Number(process.env.LIVE_PORT || 11000),
  listenPort: Number(process.env.LISTEN_PORT || 11001),
});

const page = path.join(__dirname, '..', 'public', 'index.html');

// Song order, notes, skip and end-of-song options live in this file.
const setlistFile = path.resolve(process.env.SETLIST_FILE || path.join(__dirname, '..', 'setlist.json'));
try {
  bridge.loadSetlist(JSON.parse(fs.readFileSync(setlistFile, 'utf8')));
} catch (err) {
  if (err.code !== 'ENOENT') console.error(`Could not read ${setlistFile}: ${err.message}`);
}
let saveTimer = null;
bridge.on('setlist', (doc) => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = `${setlistFile}.tmp`;
    fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', (err) => {
      if (err) return console.error(`Could not save setlist: ${err.message}`);
      fs.rename(tmp, setlistFile, (e) => e && console.error(`Could not save setlist: ${e.message}`));
    });
  }, 300);
});
// Planning Center: token from pco.json (written by `npm run pco-setup`) or the
// PCO_APP_ID / PCO_SECRET environment variables. PCO_FAKE=1 uses sample data.
const pcoFile = path.join(__dirname, '..', 'pco.json');
function makePcoClient() {
  if (process.env.PCO_FAKE === '1') {
    const { createSampleFetch } = require('../sim/pco-sample');
    return createPcoClient({ appId: 'sample', secret: 'sample', fetch: createSampleFetch() });
  }
  let cfg = { appId: process.env.PCO_APP_ID, secret: process.env.PCO_SECRET };
  if (!cfg.appId || !cfg.secret) {
    try { cfg = JSON.parse(fs.readFileSync(pcoFile, 'utf8')); } catch { return null; }
  }
  return cfg.appId && cfg.secret ? createPcoClient(cfg) : null;
}
const pcoClient = makePcoClient();
const pco = createPcoRoutes({ client: pcoClient, bridge });
// Shows where Planning Center Services LIVE is (read-only, display only).
const { createPcoLiveFollower } = require('./pco-live');
const pcoLive = createPcoLiveFollower({ client: pcoClient, bridge });

// Per-service Live sets: copies of the master Live set, opened in Live on this Mac.
const { createLiveSets } = require('./livesets');
const liveSets = createLiveSets({ bridge });

// Voice cues: optional cues.json maps cue words / counts to Drum Rack notes.
try {
  const map = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cues.json'), 'utf8'));
  bridge.setCueMap(require('./cues').mergeMap(map));
  console.log('Cues: using cues.json');
} catch (err) {
  if (err.code !== 'ENOENT') console.error(`Could not read cues.json: ${err.message}`);
}

// Which version is running (shown at the bottom of the gear menu).
try {
  bridge.state.build = require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
} catch { bridge.state.build = null; }

const clients = new Set();
let pending = false;

// Throttle state pushes to ~25/s.
bridge.on('state', () => {
  if (pending) return;
  pending = true;
  setTimeout(() => {
    pending = false;
    const data = `data: ${JSON.stringify({ ...bridge.state, serverNow: Date.now() })}\n\n`;
    for (const res of clients) res.write(data);
  }, 40);
});
bridge.on('error', (err) => console.error('OSC error:', err.message));
// Level meters go out as their own small event, about 10 times a second.
bridge.on('meters', ({ tracks, master }) => {
  const r = (v) => Math.round((v || 0) * 1000) / 1000;
  const data = `event: meters\ndata: ${JSON.stringify({ t: tracks.map(r), m: r(master) })}\n\n`;
  for (const res of clients) res.write(data);
});
bridge.on('problem', (text) => console.error(`Problem: ${text}`));

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && /^\/fonts\/[\w.-]+\.woff2$/.test(req.url)) {
    const file = path.join(__dirname, '..', 'public', 'fonts', path.basename(req.url));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    // Never let a browser show an old copy of the page after an update.
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, max-age=0' });
    fs.createReadStream(page).pipe(res);
  } else if (req.method === 'GET' && req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(bridge.state)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  } else if (req.method === 'GET' && req.url === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(bridge.state));
  } else if (req.method === 'POST' && req.url === '/api/command') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      try {
        const cmd = JSON.parse(body);
        console.log(`→ ${cmd.type}${cmd.id ? ` ${cmd.id}` : ''}${cmd.index !== undefined ? ` #${cmd.index}` : ''}`);
        bridge.command(cmd);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } catch (err) {
        console.error(`  ✗ ${err.message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  } else if (req.url.startsWith('/api/liveset/')) {
    const route = new URL(req.url, 'http://localhost').pathname.slice('/api/liveset/'.length);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', async () => {
      try {
        const data = await liveSets(req.method, route, body ? JSON.parse(body) : {});
        if (req.method === 'POST') console.log(`→ Live set: ${route}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data }));
      } catch (err) {
        console.error(`  ✗ Live set: ${err.message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  } else if (req.url.startsWith('/api/pco/')) {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.slice('/api/pco/'.length);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', async () => {
      try {
        const data = await pco(req.method, route, Object.fromEntries(url.searchParams), body ? JSON.parse(body) : {});
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data }));
      } catch (err) {
        console.error(`  ✗ Planning Center: ${err.message}`);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
  } else {
    res.writeHead(404);
    res.end();
  }
});

// Quitting (Ctrl-C): put back anything the app changed in Live (muted tracks, the Pads fader) first.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { bridge.stop(); setTimeout(() => process.exit(0), 300); });
}

bridge.start().then(() => {
  pcoLive.start();
  server.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log(`Talking to AbletonOSC at ${bridge.host}:${bridge.port} (listening on ${bridge.listenPort})`);
    console.log(`Setlist file: ${setlistFile}`);
    console.log(`Planning Center: ${process.env.PCO_FAKE === '1' ? 'sample data (PCO_FAKE=1)' : fs.existsSync(pcoFile) || process.env.PCO_APP_ID ? 'connected' : 'not set up (npm run pco-setup)'}`);
    console.log(`Open the controller:\n  http://localhost:${HTTP_PORT}`);
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  http://${a.address}:${HTTP_PORT}`);
    }
  });
});
