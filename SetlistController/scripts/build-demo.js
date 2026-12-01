// Builds demo/index.html: the controller page + the real bridge code + the fake
// Live, all running in the browser. No Ableton or server needed.
// The OSC/UDP layer is replaced by in-memory message passing; the bridge's
// section, queue and loop logic is the exact code from src/live.js.
// Run: npm run demo

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const page = read('public/index.html');

const pick = (re, label) => {
  const m = page.match(re);
  if (!m) throw new Error(`build-demo: could not find ${label} in public/index.html`);
  return m[1];
};
const style = pick(/<style>([\s\S]*?)<\/style>/, '<style>')
  // Fonts as data URIs: the published demo can't load files from the Mac.
  .replace(/url\('fonts\/([\w.-]+\.woff2)'\)/g, (m, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(root, 'public', 'fonts', f)).toString('base64')})`);
const main = pick(/<body>\s*([\s\S]*?)<script>/, 'page markup');
const pageScript = pick(/<script>([\s\S]*?)<\/script>/, 'page script');

const mod = (name, file) => `define(${JSON.stringify(name)}, function (module, exports, require) {\n${read(file)}\n});`;

const shims = `
// ---- tiny CommonJS loader -------------------------------------------------
const modules = {};
function define(name, fn) { modules[name] = { fn, module: null }; }
function require(name) {
  const m = modules[name];
  if (!m) throw new Error('demo: no module ' + name);
  if (!m.module) { m.module = { exports: {} }; m.fn(m.module, m.module.exports, require); }
  return m.module.exports;
}

define('events', function (module) {
  class EventEmitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    emit(ev, ...a) { (this._h[ev] || []).forEach((fn) => fn(...a)); return true; }
  }
  module.exports = EventEmitter;
});

// OSC messages travel as plain objects instead of bytes.
define('./osc', function (module) {
  const unwrap = (a) => (a && typeof a === 'object' && 'f' in a ? a.f : a);
  module.exports = {
    f: (value) => ({ f: value }),
    encode: (address, args = []) => ({ address, args: args.map(unwrap) }),
    decode: (msg) => [msg],
  };
});
define('../src/osc', function (module, exports, require) { module.exports = require('./osc'); });

// UDP sockets become in-memory ports with a couple of ms of latency.
define('dgram', function (module) {
  const ports = {};
  module.exports = {
    createSocket() {
      const h = {};
      const sock = {
        on(ev, fn) { h[ev] = fn; return sock; },
        bind(port, cb) { sock.port = port; ports[port] = h; if (cb) setTimeout(cb, 0); },
        send(msg, port) { setTimeout(() => { const t = ports[port]; if (t && t.message) t.message(msg, { address: '127.0.0.1', port: sock.port }); }, 2); },
        close() { delete ports[sock.port]; },
      };
      return sock;
    },
  };
});
`;

const boot = `
const { LiveBridge } = require('./live');
const { createFakeLive, COUNT_IN_SET, COUNT_IN_ARRANGEMENT } = require('../sim/fake-live');
const bridge = new LiveBridge();
let fake;
// The demo keeps the setlist in this browser instead of setlist.json.
try { const saved = localStorage.getItem('demo-setlist'); if (saved) bridge.loadSetlist(JSON.parse(saved)); } catch {}
bridge.on('setlist', (doc) => { try { localStorage.setItem('demo-setlist', JSON.stringify(doc)); } catch {} });
const ready = createFakeLive({ tempo: 120, cuesTrack: true, arrangement: COUNT_IN_ARRANGEMENT, ...COUNT_IN_SET }).then((f) => { fake = f; return bridge.start(); });

// Planning Center with sample plans (made-up songs), answered in the browser.
const { createPcoClient } = require('./pco');
const { createPcoRoutes } = require('./pco-routes');
const { createSampleFetch } = require('../sim/pco-sample');
const pcoClient = createPcoClient({ appId: 'demo', secret: 'demo', fetch: createSampleFetch() });
const pcoHandle = createPcoRoutes({ client: pcoClient, bridge });
// PCO Live in the demo steps through the sample plan every 15 seconds.
ready.then(() => require('./pco-live').createPcoLiveFollower({ client: pcoClient, bridge }).start());

window.SETLIST_TRANSPORT = {
  pco: (method, route, query, body) => ready.then(() => pcoHandle(method, route, query || {}, body || {})),
  // Making and opening Live sets needs the files on the Mac, so the demo only explains it.
  liveset: (method, route) => (route === 'status'
    ? Promise.resolve({ template: null, templateOk: false, liveSet: null, canOpen: false, demo: true })
    : Promise.reject(new Error('Creating and opening Live sets happens on the Mac, where the files are.'))),
  send: (cmd) => ready.then(() => { try { bridge.command(cmd); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }),
  subscribe(onState, onError, onMeters) {
    if (onMeters) bridge.on('meters', (m) => onMeters({ t: m.tracks.slice(), m: m.master }));
    let queued = false;
    bridge.on('state', () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; onState(bridge.state); });
    });
  },
};

// Simulator controls: change what "Live" is doing.
ready.then(() => {
  const tempo = document.getElementById('simTempo');
  const quant = document.getElementById('simQuant');
  tempo.value = fake.song.tempo;
  quant.value = fake.song.quant;
  document.getElementById('simTempoVal').textContent = fake.song.tempo;
  tempo.addEventListener('input', () => { fake.song.tempo = Number(tempo.value); document.getElementById('simTempoVal').textContent = tempo.value; });
  quant.addEventListener('change', () => { fake.song.quant = Number(quant.value); });
});
`;

const simPanel = `
  <hr>
  <section class="sim">
    <div class="simhead"><b>Simulated Live</b><span>This demo runs in your browser. On your Mac it talks to Ableton.</span></div>
    <div class="simrow">
      <label for="simTempo">Tempo <b id="simTempoVal">120</b></label>
      <input id="simTempo" type="range" min="60" max="200" step="1" value="120">
      <label for="simQuant">Global quantization</label>
      <select id="simQuant">
        <option value="0">None</option>
        <option value="11">1/16</option>
        <option value="7">1/4</option>
        <option value="5">1/2</option>
        <option value="4" selected>1 Bar</option>
        <option value="3">2 Bars</option>
        <option value="2">4 Bars</option>
        <option value="1">8 Bars</option>
      </select>
    </div>
  </section>`;

const simStyle = `
  .sim { padding: 8px 10px 10px; }
  .simhead { display: grid; gap: 2px; margin-bottom: 10px; }
  .simhead span { color: var(--dim); font-size: 13px; }
  .simrow { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 12px; align-items: center; font-size: 14px; }
  .simrow input[type=range] { width: 100%; accent-color: var(--accent); }
  .simrow select { font: inherit; font-size: 16px; color: var(--text); background: var(--raise); border: 1px solid var(--line); border-radius: 10px; padding: 8px; }
`;

const out = `<title>Setlist Controller</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>${style}${simStyle}
  html, body { background: var(--bg); }
</style>
${main.replace('<!-- demo-slot -->', simPanel)}
<script>
{
${shims}
${mod('./songs', 'src/songs.js')}
${mod('./cues', 'src/cues.js')}
${mod('./live', 'src/live.js')}
${mod('./pco', 'src/pco.js')}
${mod('./pco-routes', 'src/pco-routes.js')}
${mod('./pco-live', 'src/pco-live.js')}
${mod('../sim/pco-sample', 'sim/pco-sample.js')}
define('../src/live', function (module, exports, require) { module.exports = require('./live'); });
${mod('../sim/fake-live', 'sim/fake-live.js')}
${boot}
}
</script>
<script>
{${pageScript}}
</script>
`;

const dir = path.join(root, 'demo');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'index.html'), out);
console.log('Wrote demo/index.html');
