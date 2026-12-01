// Talks to Ableton Live through the AbletonOSC remote script and keeps a live
// picture of the transport + arrangement locators ("sections").
// Adds what Live doesn't have natively: a queued jump that fires on time.

const dgram = require('dgram');
const EventEmitter = require('events');
const osc = require('./osc');
const { cueNotes, DEFAULT_MAP, isLeadIn } = require('./cues');
const { parseSongs, orderSongs, editSetlist, normalizeDoc, activeSetlist, setlistFromPlan, cleanPad, newPadId, keyRoot, CLICK_AREA } = require('./songs');

// Song.clip_trigger_quantization enum -> length in bars or beats (quarter notes).
const QUANT = [
  { name: 'None', beats: 0 },
  { name: '8 Bars', bars: 8 },
  { name: '4 Bars', bars: 4 },
  { name: '2 Bars', bars: 2 },
  { name: '1 Bar', bars: 1 },
  { name: '1/2', beats: 2 },
  { name: '1/2T', beats: 4 / 3 },
  { name: '1/4', beats: 1 },
  { name: '1/4T', beats: 2 / 3 },
  { name: '1/8', beats: 0.5 },
  { name: '1/8T', beats: 1 / 3 },
  { name: '1/16', beats: 0.25 },
  { name: '1/16T', beats: 1 / 6 },
  { name: '1/32', beats: 0.125 },
];

const PAD_TAIL_MS = 8000; // after a pad fades out and stops, how long its tail is kept down
const GET = (prop) => `/live/song/get/${prop}`;

class LiveBridge extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 11000, listenPort = 11001, padTailMs = PAD_TAIL_MS } = {}) {
    super();
    this.padTailMs = padTailMs;
    this.host = host;
    this.port = port;
    this.listenPort = listenPort;
    this.lastReply = 0;
    this.timers = [];
    this.rawCues = '';
    this.setlist = normalizeDoc(null);
    this.endHandled = null; // song id whose end has already been acted on
    this.jumpInFlightUntil = 0; // wall-clock ms; a sent jump hasn't landed yet
    this.padClips = {}; // key -> clip slot index on the Pads track
    this.cueMap = DEFAULT_MAP; // cue word / count -> Drum Rack note
    this.cueSlot = 0; // the two cue clips take turns
    this.cueSlots = null; // [slotA, slotB] on the Cues track: clips this app made (named "Setlist cue …")
    this.cueSlotNames = null; // clip names on the Cues track, from Live
    this.cueArmed = null; // { key, slot } the cue already launched for the coming change
    this.clickClips = {}; // '6/8' -> clip slot index on the Click track
    this.saved = null; // Live's tempo / time signature / metronome before a click & pad song
    this.padHome = null; // the Pads track's level for the current pad (fades go to and from it)
    this.padLevel = null; // your Pads level, learned only when nothing is fading
    this.padVolSetAt = 0;
    this.padKey = null; // the key whose pad clip is playing
    this.padFading = null; // { after } while the pad fades out (Live still running)
    this.padRampTimer = null;
    this.lastPadVol = null;
    this.clickCue = null; // cue index of the Click & Pad locator
    this.padSettleUntil = 0; // ignore transport flicker while starting a click & pad song
    this.mixHold = {}; // 'track:prop' -> ms; ignore Live's echo while a fader is being moved
    // Only this song's tracks: each track's arrangement clips and group info from Live.
    this.arr = {}; // track index -> { starts, lens, foldable, grouped }
    this.songTracksCache = {}; // song id -> Set of track indices, or null (unknown)
    this.autoMuted = new Set(); // tracks this app muted because the song doesn't use them
    this.activeKey = '';
    this.extraActive = null; // { songId, until }: a song being jumped to (its tracks are unmuted first)
    this.mixerOpenUntil = 0; // someone has the Mixer tab open: check more often
    this.meters = []; // track index -> output level 0–1 (Live's meter scale), sent as 'meters' events
    this.masterMeter = 0;
    this.masterProbeAt = 0; // without the add-on, ask about the master only every 30 s (keeps Live's log quiet)
    this.state = {
      connected: false,
      playing: false,
      time: 0, // beats
      tempo: 120,
      sigNum: 4,
      sigDen: 4,
      quant: 4,
      quantName: '1 Bar',
      songLength: 0,
      loop: { on: false, start: 0, length: 0 },
      sections: [], // { name, label, songId, start, end, cue } sorted by start; cue = AbletonOSC cue index
      current: -1,
      songs: [], // setlist order: { id, title, start, end, sections: [index], notes, skip, after }
      setlists: ['Main'], // names of saved setlists
      activeSetlist: 'Main',
      targetEnd: null, // 'HH:MM' the active setlist should finish by
      setStartedAt: null, // wall-clock ms of the first Play of the set
      plan: null, // the active setlist's Planning Center plan: { title, dates, dividers, missing }
      liveTemplate: null, // path of the master Live set on the Mac
      liveSet: null, // the active setlist's own Live set: { path, createdAt }
      // Click & pad song in charge: armed when playing is false. While playing,
      // Live runs on the "Click & Pad" locator with its metronome on and the
      // song's clip on the Pads track. startBeat: where the click started.
      pad: null, // { id, playing, startBeat }
      // A break between songs that ends by starting the next song: { id, title, at }
      // (at = wall-clock ms when it starts). Any transport button cancels it.
      countdown: null,
      // Mixer: every track in the Live set (index = Live's track number).
      // volume 0–1 (0.85 = 0 dB, like Live's fader), pan -1–1, mute/solo booleans.
      // master: Live's master track. AbletonOSC only reaches it with the small
      // add-on (npm run patch-abletonosc); until it answers, available is false.
      mixer: { tracks: [], master: { available: false, volume: null, pan: null } },
      // Planning Center Services LIVE, for display only (see pco-live.js).
      pcoFollow: true,
      pcoLive: { status: 'off', current: null, next: null },
      // What the Live set offers for click & pad songs.
      // track: Pads track index; clickTrack: Click track index; meters: click clips found
      padRig: { track: null, keys: [], clickTrack: null, meters: [], clickArea: null }, // clickArea: beat of the Click & Pad locator
      // Voice cues from the "Cues" MIDI track: next = { label, word, at } (at = beat the cue starts)
      cues: { on: true, track: null, next: null },
      padFade: { in: 4, out: 4 }, // seconds; the Pads track's volume fades in and out
      currentSong: -1,
      nextSong: -1,
      queued: null, // { index, keepLoop }
      lastAction: null,
      error: null, // { text, at } last problem talking to Live, shown in the UI
      api: LiveBridge.API,
      warning: null,
    };
  }

  start() {
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (buf) => {
      let msgs;
      try { msgs = osc.decode(buf); } catch { return; }
      for (const m of msgs) this._onMessage(m);
    });
    this.sock.on('error', (err) => this.emit('error', err));
    return new Promise((resolve) => {
      this.sock.bind(this.listenPort, () => {
        const every = (ms, fn) => { fn(); this.timers.push(setInterval(fn, ms)); };
        every(40, () => this.send(GET('current_song_time')));
        every(200, () => { this.send(GET('is_playing')); this.send(GET('loop')); this.send(GET('loop_start')); this.send(GET('loop_length')); });
        every(1000, () => {
          this.send('/live/test');
          for (const p of ['tempo', 'signature_numerator', 'signature_denominator', 'clip_trigger_quantization', 'song_length']) this.send(GET(p));
          this._setConnected(Date.now() - this.lastReply < 2500);
        });
        every(2000, () => {
          this.send(GET('cue_points'));
          this.send(GET('track_names'));
          if (this.state.padRig.track !== null) this.send('/live/track/get/clips/name', [this.state.padRig.track]);
          if (this.state.padRig.clickTrack !== null) this.send('/live/track/get/clips/name', [this.state.padRig.clickTrack]);
          if (this.state.cues.track !== null) this.send('/live/track/get/clips/name', [this.state.cues.track]);
        });
        every(10000, () => this._pollArrangement()); // you may edit the arrangement
        every(1000, () => this.send(GET('metronome')));
        // Level meters: only while the Mixer is open. Ask for every track's level,
        // then send out the last readings (one small 'meters' event, not the whole state).
        every(100, () => {
          if (Date.now() >= this.mixerOpenUntil) {
            if (this.meters.some((v) => v > 0) || this.masterMeter > 0) {
              this.meters = this.meters.map(() => 0);
              this.masterMeter = 0;
              this.emit('meters', { tracks: this.meters, master: 0 });
            }
            return;
          }
          for (const t of this.state.mixer.tracks) this.send('/live/track/get/output_meter_level', [t.index]);
          if (this.state.mixer.master.available) this.send('/live/track/get/output_meter_level', ['master']);
          this.emit('meters', { tracks: this.meters.slice(0, this.state.mixer.tracks.length), master: this.masterMeter });
        });
        let mixTick = 0;
        every(1000, () => {
          // Every second while the Mixer tab is open, otherwise every 10 s.
          // Live also pushes changes as they happen (listeners, see _listenMixer).
          if (Date.now() < this.mixerOpenUntil || mixTick++ % 10 === 0) this._pollMixer();
        });
        resolve();
      });
    });
  }

  stop() {
    if (this.closed) return;
    const tidy = this.padRestoreTimer || this.autoMuted.size;
    if (this.padRestoreTimer) this._restorePadVol(); // never leave the Pads fader down
    for (const i of [...this.autoMuted]) this._autoMute(i, false); // never leave tracks muted
    this.closed = true;
    this.timers.forEach(clearInterval);
    this.timers = [];
    clearTimeout(this.arrTimer);
    const sock = this.sock;
    // give those last messages a moment to go out
    if (sock) setTimeout(() => { try { sock.close(); } catch { /* already closed */ } }, tidy ? 150 : 0);
  }

  send(address, args = []) {
    if (this.closed) return; // a delayed send after shutdown
    this.sock.send(osc.encode(address, args), this.port, this.host);
  }

  // ---- incoming ---------------------------------------------------------

  _onMessage({ address, args }) {
    this.lastReply = Date.now();
    this._setConnected(true);
    const s = this.state;
    const v = args[0];
    switch (address) {
      case GET('current_song_time'):
        s.time = v;
        if (this.padPlace) this._checkPadPlace();
        this._updateCurrent();
        this._checkQueue();
        this._checkSongEnd();
        this._checkCues();
        break;
      case GET('is_playing'):
        if (this.padFading) { this.liveRunning = !!v; break; } // fading out: Live keeps running until the fade ends
        if (!v && s.pad && s.pad.playing && Date.now() < this.padSettleUntil) break; // still starting up
        if (Date.now() > this.padSettleUntil) {
          // Started in Live while a click & pad song was only armed: Live takes over.
          if (v && !s.playing && s.pad && !s.pad.playing) s.pad = null;
          // Stopped in Live while a click & pad song played: stop it properly.
          if (!v && s.playing && s.pad && s.pad.playing) { s.pad = { ...s.pad, playing: false, startBeat: null }; this._padLeave(); }
        }
        if (v && !s.playing && Date.now() - (this.stopSentAt || 0) < 400) break; // reply sent before our Stop arrived
        if (v && !s.playing && s.countdown) this._cancelCountdown();
        if (v && this.padRestoreTimer && !(s.pad && s.pad.playing)) this._restorePadVol();
        s.playing = !!v;
        this.liveRunning = !!v;
        if (s.playing && !s.setStartedAt) s.setStartedAt = Date.now();
        break;
      case GET('tempo'): s.tempo = v; break;
      case GET('signature_numerator'): s.sigNum = v; this._buildSections(); break;
      case GET('signature_denominator'): s.sigDen = v; this._buildSections(); break;
      case GET('clip_trigger_quantization'):
        s.quant = v;
        s.quantName = (QUANT[v] || {}).name || String(v);
        break;
      case GET('song_length'):
        if (s.songLength !== v) { s.songLength = v; this._buildSections(); }
        break;
      case GET('loop'): s.loop.on = !!v; break;
      case GET('metronome'): this.metronome = !!v; break;
      case GET('track_names'): {
        const find = (re) => { const i = args.findIndex((n) => typeof n === 'string' && re.test(n)); return i >= 0 ? i : null; };
        const track = find(/^\s*pads?\s*$/i);
        const clickTrack = find(/^\s*click(\s*track)?\s*$/i);
        let cuesTrack = find(/^\s*cues?\s*$/i);
        if (cuesTrack !== null && (cuesTrack === track || cuesTrack === clickTrack)) cuesTrack = null; // never the Pads or Click track
        if (cuesTrack !== s.cues.track) {
          s.cues = { ...s.cues, track: cuesTrack };
          this.cueSlots = null;
          this.cueSlotNames = null;
          if (cuesTrack !== null) this.send('/live/track/get/clips/name', [cuesTrack]);
        }
        s.padRig = { ...s.padRig, track, clickTrack };
        this._mixerTracks(args);
        if (track === null) { this.padClips = {}; s.padRig.keys = []; }
        if (clickTrack === null) { this.clickClips = {}; s.padRig.meters = []; }
        break;
      }
      case '/live/track/get/clips/name': {
        // Replies "track index, name, name, …" (empty slots come back empty/null).
        const track = typeof args[0] === 'number' ? args[0] : s.padRig.track;
        const names = typeof args[0] === 'number' ? args.slice(1) : args;
        const clips = {};
        if (track === s.padRig.clickTrack) {
          // Click clips are named by meter: "4/4", "6/8 Click" …
          names.forEach((n, slot) => {
            const m = typeof n === 'string' && n.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
            if (m && !(`${+m[1]}/${+m[2]}` in clips)) clips[`${+m[1]}/${+m[2]}`] = slot;
          });
          this.clickClips = clips;
          s.padRig = { ...s.padRig, meters: Object.keys(clips) };
        } else if (track === s.cues.track) {
          this.cueSlotNames = names.map((n) => (typeof n === 'string' ? n : ''));
          if (!this.cueSlots) this._setupCueClips();
        } else if (track === s.padRig.track) {
          names.forEach((n, slot) => { const k = typeof n === 'string' ? keyRoot(n) : ''; if (k && !(k in clips)) clips[k] = slot; });
          this.padClips = clips;
          s.padRig = { ...s.padRig, keys: Object.keys(clips) };
        }
        break;
      }
      case '/live/track/get/output_meter_level':
        if (args[0] === 'master') this.masterMeter = Math.max(0, Math.min(1, Number(args[1]) || 0));
        else if (typeof args[0] === 'number') this.meters[args[0]] = Math.max(0, Math.min(1, Number(args[1]) || 0));
        return; // no state change: sent separately as 'meters'
      case '/live/track/get/arrangement_clips/start_time':
      case '/live/track/get/arrangement_clips/length': {
        if (typeof args[0] !== 'number') return;
        const a = (this.arr[args[0]] = this.arr[args[0]] || {});
        a[address.endsWith('start_time') ? 'starts' : 'lens'] = args.slice(1).map(Number);
        this._arrChanged();
        return;
      }
      case '/live/track/get/is_foldable':
      case '/live/track/get/is_grouped': {
        if (typeof args[0] !== 'number') return;
        const a = (this.arr[args[0]] = this.arr[args[0]] || {});
        a[address.endsWith('foldable') ? 'foldable' : 'grouped'] = !!args[1];
        this._arrChanged();
        return;
      }
      case '/live/track/get/playing_slot_index':
        if (args[0] === s.padRig.track) this.padPlayingSlot = args[1];
        return;
      case '/live/track/get/volume':
      case '/live/track/get/panning':
      case '/live/track/get/mute':
      case '/live/track/get/solo':
      case '/live/track/get/color': {
        if (args[0] === 'master') {
          const prop = { volume: 'volume', panning: 'pan' }[address.split('/').pop()];
          if (!prop) return;
          const m = s.mixer.master;
          const first = !m.available;
          if (!first && (this.mixHold[`master:${prop}`] || 0) > Date.now()) break;
          s.mixer.master = { ...m, available: true, [prop]: Number(args[1]) };
          if (first) { this._listenMaster(); this.send('/live/track/get/panning', ['master']); }
          break;
        }
        const t = s.mixer.tracks[args[0]];
        const prop = { volume: 'volume', panning: 'pan', mute: 'mute', solo: 'solo', color: 'color' }[address.split('/').pop()];
        if (!t || (this.mixHold[`${args[0]}:${prop}`] || 0) > Date.now()) break;
        const val = prop === 'mute' || prop === 'solo' ? !!args[1] : Number(args[1]);
        if (prop === 'mute' && !val && this.autoMuted.has(args[0])) this.autoMuted.delete(args[0]); // you unmuted it in Live
        if (prop === 'volume' && args[0] === s.padRig.track && this.padRestoreTimer && Date.now() - this.padVolSetAt > 1000 && Math.abs(val - (this.lastPadVol || 0)) > 0.02) {
          // moved in Live while the pad's tail was held down: that's your level now
          clearTimeout(this.padRestoreTimer);
          this.padRestoreTimer = null;
          this.padHome = null;
          this.lastPadVol = null;
        }
        if (prop === 'volume' && args[0] === s.padRig.track && !this.padRampTimer && this.padHome === null && Date.now() - this.padVolSetAt > 1000) this.padLevel = val;
        if (t[prop] === val) return; // no change: no redraw
        s.mixer.tracks[args[0]] = { ...t, [prop]: val };
        break;
      }
      case GET('loop_start'): s.loop.start = v; break;
      case GET('loop_length'): s.loop.length = v; break;
      case GET('cue_points'): {
        const key = JSON.stringify(args);
        if (key !== this.rawCues) { this.rawCues = key; this._buildSections(); }
        break;
      }
      default: return;
    }
    this._changed();
  }

  _setConnected(on) {
    if (this.state.connected !== on) { this.state.connected = on; this._changed(); }
  }

  _changed() { this.emit('state', this.state); }

  // ---- derived state ----------------------------------------------------

  barBeats() { return (this.state.sigNum * 4) / this.state.sigDen; }

  quantBeats() {
    const q = QUANT[this.state.quant];
    if (!q) return this.barBeats();
    return q.bars ? q.bars * this.barBeats() : q.beats;
  }

  _buildSections() {
    const args = this.rawCues ? JSON.parse(this.rawCues) : [];
    const cues = [];
    for (let i = 0; i + 1 < args.length; i += 2) cues.push({ name: args[i], start: args[i + 1], cue: i / 2 });
    cues.sort((a, b) => a.start - b.start);
    const s = this.state;
    const queuedSec = s.queued && s.sections[s.queued.index];
    s.sections = cues.map((c, i) => {
      const next = cues[i + 1];
      const end = next ? next.start : Math.max(s.songLength, c.start + 4 * this.barBeats());
      return { ...c, end };
    });
    // Locators moved in Live: keep a queued jump pointing at the same section
    // (same name; the nearest one if the name appears more than once).
    if (queuedSec) {
      let best = -1;
      s.sections.forEach((x, i) => {
        if (x.name === queuedSec.name && (best < 0 || Math.abs(x.start - queuedSec.start) < Math.abs(s.sections[best].start - queuedSec.start))) best = i;
      });
      if (best < 0) s.queued = null;
      else s.queued.index = best;
    }
    // Where click & pad songs play: the "Click & Pad" locator, or else the last
    // locator if it's an END (the empty space after the last song).
    const last = s.sections[s.sections.length - 1];
    const area = s.sections.find((x) => CLICK_AREA.test(x.name)) || (last && /^end$/i.test(last.name.replace(/^.*:\s*/, '')) ? last : null);
    s.padRig = { ...s.padRig, clickArea: area ? area.start : null };
    this.clickCue = area ? area.cue : null;
    this._buildSongs();
  }

  _buildSongs() {
    const s = this.state;
    s.songs = orderSongs(parseSongs(s.sections), this.setlist);
    s.setlists = this.setlist.setlists.map((x) => x.name);
    s.activeSetlist = activeSetlist(this.setlist).name;
    s.targetEnd = activeSetlist(this.setlist).targetEnd;
    s.liveTemplate = this.setlist.liveTemplate || null;
    s.padFade = this.setlist.padFade || { in: 4, out: 4 };
    s.muteUnused = this.setlist.muteUnused !== false;
    this.activeKey = '';
    s.liveSet = activeSetlist(this.setlist).liveSet || null;
    const plan = activeSetlist(this.setlist).plan;
    s.plan = plan ? { serviceTypeId: plan.serviceTypeId, planId: plan.planId, title: plan.title, dates: plan.dates, dividers: plan.dividers, missing: plan.missing } : null;
    this._updateCurrent();
  }

  loadSetlist(doc) {
    this.setlist = normalizeDoc(doc);
    this._buildSongs();
    this._changed();
  }

  _editSetlist(fn) {
    this.setlist = editSetlist(this.setlist, this.state.songs, fn);
    this._buildSongs();
    this.emit('setlist', this.setlist);
  }

  // Planning Center import. Creates a setlist named after the plan, or replaces
  // the one already made from the same plan ("Update from Planning Center").
  // Song matches are remembered so the next plan with the same song links itself.
  importPlan({ plan, items, picks, name, liveSongs }) {
    const fromSamePlan = this.setlist.setlists.find((x) => x.plan && x.plan.planId === String(plan.id));
    let label = String(name || '').trim() || (fromSamePlan && fromSamePlan.name) || [plan.dates, plan.title].filter(Boolean).join(' · ') || `Plan ${plan.id}`;
    label = label.slice(0, 60);
    const taken = (n) => this.setlist.setlists.some((x) => x.name === n && x !== fromSamePlan);
    for (let k = 2; taken(label); k++) label = `${label.replace(/ \(\d+\)$/, '')} (${k})`;
    // Plan songs set to "Click & pad" become new click & pad songs (key, BPM and
    // meter from the plan when it has them).
    picks = { ...picks };
    const newPads = {};
    for (const it of items) {
      if (it.type !== 'song' || picks[it.id] !== 'new-pad') continue;
      const id = newPadId({ ...this.setlist.padSongs, ...newPads });
      const [num, den] = String(it.meter || '').split('/').map(Number);
      newPads[id] = cleanPad({ title: it.songTitle || it.title, key: keyRoot(it.key), bpm: it.bpm || 120, sigNum: num || 4, sigDen: den || 4, length: it.length });
      picks[it.id] = id;
    }
    liveSongs = [...liveSongs, ...Object.entries(newPads).map(([id, p]) => ({ id, title: p.title }))];
    const list = setlistFromPlan(label, plan, items, picks, liveSongs);
    if (fromSamePlan) list.targetEnd = fromSamePlan.targetEnd;
    this._editDoc((doc) => {
      Object.assign(doc.padSongs, newPads);
      for (const it of items) {
        if (it.type !== 'song' || !it.songId || !(it.id in picks)) continue;
        if (picks[it.id]) doc.pcoLinks[it.songId] = picks[it.id];
        else delete doc.pcoLinks[it.songId];
      }
      const i = doc.setlists.findIndex((x) => x.plan && x.plan.planId === String(plan.id));
      if (i >= 0) doc.setlists[i] = list;
      else doc.setlists.push(list);
      doc.active = list.name;
    });
    const n = list.songs.filter((x) => !x.skip).length;
    this._action(`Loaded ${list.name} from Planning Center (${n} song${n === 1 ? '' : 's'})`);
  }

  // ---- mixer ----
  // The track list changed (or was re-read): keep known values, ask for the rest.
  _mixerTracks(names) {
    const s = this.state;
    const old = s.mixer.tracks;
    const same = old.length === names.length && old.every((t, i) => t.name === names[i]);
    if (same) return;
    s.mixer = {
      ...s.mixer,
      tracks: names.map((name, index) => {
        const was = old[index] && old[index].name === name ? old[index] : null;
        return was || { index, name: String(name), color: null, volume: null, pan: null, mute: null, solo: null };
      }),
    };
    this._listenMixer();
    this._pollMixer(true);
    // Track numbers may have moved: follow the tracks this app muted by name.
    const mutedNames = [...this.autoMuted].map((i) => old[i] && old[i].name).filter(Boolean);
    this.autoMuted = new Set(mutedNames.map((n) => names.indexOf(n)).filter((i) => i >= 0));
    this.arr = {};
    this._pollArrangement();
  }

  // ---- only this song's tracks ----
  // A song uses a track when the track has an arrangement clip inside the song
  // (count-in included), or it's a group holding such a track. Always used:
  // Click, Pads and Cues, and tracks with no arrangement clips at all (live
  // inputs, instruments you play). A click & pad song uses only Click, Pads, Cues.

  _pollArrangement() {
    for (const t of this.state.mixer.tracks) {
      for (const p of ['arrangement_clips/start_time', 'arrangement_clips/length', 'is_foldable', 'is_grouped']) this.send(`/live/track/get/${p}`, [t.index]);
    }
  }

  _arrChanged() {
    if (this.arrTimer) return;
    this.arrTimer = setTimeout(() => {
      this.arrTimer = null;
      this.songTracksCache = {};
      this.activeKey = '';
      this._updateActive();
      this._changed();
    }, 60);
  }

  // Set of track indices `song` uses, or null when Live hasn't said (an older AbletonOSC).
  _songTracks(song) {
    if (!song) return null;
    if (song.id in this.songTracksCache) return this.songTracksCache[song.id];
    const s = this.state;
    const tracks = s.mixer.tracks;
    const fixed = [s.padRig.clickTrack, s.padRig.track, s.cues.track].filter((i) => i !== null && i !== undefined);
    let used = null;
    const known = tracks.length && tracks.every((t) => { const a = this.arr[t.index]; return a && a.starts && a.lens; });
    if (known) {
      used = new Set(fixed);
      for (const t of tracks) {
        const a = this.arr[t.index];
        if (a.foldable === undefined) { used.add(t.index); continue; } // not sure it isn't a group
        if (a.foldable) continue; // a group goes by what's inside it (below)
        if (!a.starts.length) { used.add(t.index); continue; } // no arrangement clips anywhere: never muted
        if (song.kind === 'pad') continue; // a click & pad song plays nothing from the arrangement
        if (a.starts.some((st, k) => st < song.end - 0.01 && st + (a.lens[k] || 0) > song.start + 0.01)) used.add(t.index);
      }
      // A group is used when anything inside it is: its members follow it.
      for (const t of tracks) {
        if (!this.arr[t.index].foldable) continue;
        for (let j = t.index + 1; j < tracks.length && this.arr[j] && this.arr[j].grouped; j++) {
          if (used.has(j) && !this.arr[j].foldable) { used.add(t.index); break; }
        }
      }
    }
    this.songTracksCache[song.id] = used;
    return used;
  }

  _songAtCue(cue) {
    const s = this.state;
    const sec = s.sections.find((x) => x.cue === cue);
    return sec && sec.songId ? s.songs.find((x) => x.id === sec.songId) : null;
  }

  // Which tracks to show in the mixer, and which to mute in Live.
  _updateActive() {
    const s = this.state;
    const cur = s.songs[s.currentSong];
    const shownSet = this._songTracks(cur || s.songs[s.nextSong]);
    const shown = shownSet ? [...shownSet].sort((a, b) => a - b) : null;
    // Tracks that must be able to sound: the song playing, the one after it,
    // whatever's queued, and a song being jumped to.
    if (this.extraActive && (Date.now() > this.extraActive.until || (cur && cur.id === this.extraActive.songId))) this.extraActive = null;
    const queuedSong = s.queued ? (s.queued.pad ? s.songs.find((x) => x.id === s.queued.pad) : s.sections[s.queued.index] && s.songs.find((x) => x.id === s.sections[s.queued.index].songId)) : null;
    const extra = this.extraActive && s.songs.find((x) => x.id === this.extraActive.songId);
    const need = [cur, s.songs[s.nextSong], queuedSong, extra].filter(Boolean);
    let used = need.length ? new Set() : null;
    for (const song of need) {
      const u = this._songTracks(song);
      if (!u) { used = null; break; }
      u.forEach((i) => used.add(i));
    }
    if (!s.muteUnused) used = null;
    const key = JSON.stringify([shown, used && [...used].sort((a, b) => a - b), s.mixer.tracks.length]);
    if (key === this.activeKey) return;
    this.activeKey = key;
    s.mixer = { ...s.mixer, shown, song: shown && (cur || s.songs[s.nextSong]) ? (cur || s.songs[s.nextSong]).title : null };
    this._applyMutes(used);
  }

  // Mute what isn't used; unmute what this app muted once it's needed. Tracks
  // you muted are never touched, and one you unmute stays unmuted.
  _applyMutes(used) {
    const s = this.state;
    const hush = this.padHush || [];
    for (const t of s.mixer.tracks) {
      const i = t.index;
      const want = !!used && !used.has(i);
      if (want && !this.autoMuted.has(i)) {
        if (t.mute && !hush.includes(i)) continue; // you muted it
        this._autoMute(i, true);
        if (hush.includes(i)) this.padHush = hush.filter((x) => x !== i); // stays muted after the start
      } else if (!want && this.autoMuted.has(i)) {
        this._autoMute(i, false);
      }
    }
  }

  _autoMute(i, on) {
    const s = this.state;
    if (on) this.autoMuted.add(i); else this.autoMuted.delete(i);
    this.send('/live/track/set/mute', [i, on ? 1 : 0]);
    this.mixHold[`${i}:mute`] = Date.now() + 700;
    if (s.mixer.tracks[i]) s.mixer.tracks[i] = { ...s.mixer.tracks[i], mute: on };
  }

  // Ask Live to report changes to each track's mixer as they happen.
  _listenMixer() {
    for (const t of this.state.mixer.tracks) {
      for (const p of ['volume', 'panning', 'mute', 'solo']) this.send(`/live/track/start_listen/${p}`, [t.index]);
    }
  }

  _listenMaster() {
    for (const p of ['volume', 'panning']) this.send(`/live/track/start_listen/${p}`, ['master']);
  }

  _pollMixer(withColor) {
    // The master: read it once it has answered; until then just ask now and then.
    if (this.state.mixer.master.available) {
      for (const p of ['volume', 'panning']) this.send(`/live/track/get/${p}`, ['master']);
    } else if (Date.now() - this.masterProbeAt > 30000) {
      this.masterProbeAt = Date.now();
      this.send('/live/track/get/volume', ['master']);
    }
    for (const t of this.state.mixer.tracks) {
      for (const p of ['volume', 'panning', 'mute', 'solo']) this.send(`/live/track/get/${p}`, [t.index]);
      if (withColor || t.color === null) this.send('/live/track/get/color', [t.index]);
    }
  }

  // ---- voice cues ----
  setCueMap(map) { this.cueMap = map; }

  // Two empty MIDI clips on the Cues track: not looped, and launched on the next
  // bar line whatever Live's global quantization is (1 Bar = 5).
  // Two cue clips on the Cues track, made by this app in EMPTY slots and named
  // "Setlist cue A" / "Setlist cue B". Clips it finds with those names are
  // reused. It never deletes or changes any other clip.
  _setupCueClips() {
    const t = this.state.cues.track;
    const names = this.cueSlotNames;
    if (t === null || !names) return;
    const MARK = ['Setlist cue A', 'Setlist cue B'];
    const slots = MARK.map((m) => names.indexOf(m));
    const free = names.map((n, i) => (n ? -1 : i)).filter((i) => i >= 0);
    for (let k = 0; k < 2; k++) {
      if (slots[k] >= 0) continue;
      const slot = free.shift();
      if (slot === undefined) {
        this._error('Voice cues need two empty clip slots on the Cues track. Add scenes in Live, or clear two slots on that track.');
        this.cueSlots = null;
        return;
      }
      slots[k] = slot;
      names[slot] = MARK[k];
      this.send('/live/clip_slot/create_clip', [t, slot, osc.f(4)]);
      this.send('/live/clip/set/name', [t, slot, MARK[k]]);
      this.send('/live/clip/set/looping', [t, slot, 0]);
      this.send('/live/clip/set/launch_quantization', [t, slot, 5]);
    }
    this.cueSlots = slots;
    this.cueArmed = null;
  }

  // What the coming change goes to: a queued section, the looped section again,
  // the next section of this song, or (playing into the next song) its first section.
  _cueTarget() {
    const s = this.state;
    if (s.queued) return s.queued.pad ? null : (s.sections[s.queued.index] || {}).label || null;
    const loopEnd = s.loop.start + s.loop.length;
    if (s.loop.on && s.time >= s.loop.start && s.time < loopEnd) {
      const sec = s.sections.find((x) => Math.abs(x.start - s.loop.start) < 1e-3);
      return sec ? sec.label : null;
    }
    const song = s.songs[s.currentSong];
    if (!song || song.kind === 'pad') return null;
    const i = song.sections.indexOf(s.current);
    if (i >= 0 && i < song.sections.length - 1) return s.sections[song.sections[i + 1]].label;
    const next = s.songs[s.nextSong];
    if (song.after === 'next' && next && next.kind !== 'pad') return s.sections[next.sections[0]].label;
    return null; // the song stops here: no cue
  }

  // In the bar before the cue bar: write the cue and launch it so Live starts it
  // one bar before the change. If the target changes before then, rewrite it in
  // the other slot and launch that instead (Live keeps only the latest launch).
  _checkCues() {
    const s = this.state;
    const c = s.cues;
    if (!c.on || c.track === null || !this.cueSlots || !s.playing || s.pad) return;
    const bar = this.barBeats();
    const change = this._boundary();
    if (!Number.isFinite(change)) return;
    const cueAt = change - bar;
    if (s.time < cueAt - bar || s.time >= cueAt - 0.05) return;
    let label = this._cueTarget();
    if (isLeadIn(label)) label = null; // a count-in carries its own count: no cue into it
    const key = `${change}|${label}`;
    if (this.cueArmed && this.cueArmed.key === key) return;
    if (!label) {
      if (this.cueArmed && this.cueArmed.key.startsWith(`${change}|`)) this.send('/live/track/stop_all_clips', [c.track]);
      this.cueArmed = { key, slot: null };
      s.cues = { ...c, next: null };
      return;
    }
    const { word, notes, length } = cueNotes(label, s.sigNum, s.sigDen, this.cueMap);
    this.cueSlot = this.cueSlot ? 0 : 1;
    const slot = this.cueSlots[this.cueSlot]; // only ever a clip this app made
    this.send('/live/clip/remove/notes', [c.track, slot]);
    this.send('/live/clip/set/loop_end', [c.track, slot, osc.f(length)]);
    this.send('/live/clip/set/end_marker', [c.track, slot, osc.f(length)]);
    if (notes.length) this.send('/live/clip/add/notes', [c.track, slot, ...notes.flatMap((n) => [n.pitch, osc.f(n.start), osc.f(n.duration), 110, 0])]);
    this.send('/live/clip_slot/fire', [c.track, slot]);
    this.cueArmed = { key, slot };
    s.cues = { ...c, next: { label, word, at: cueAt } };
    this._changed();
  }

  // ---- break between songs ----
  _startCountdown(next, seconds) {
    this._cancelCountdown();
    const ms = Math.max(1, Number(seconds) || 10) * 1000;
    this.state.countdown = { id: next.id, title: next.title, at: Date.now() + ms };
    this.countdownTimer = setTimeout(() => this._countdownFire(), ms);
  }

  _cancelCountdown() {
    clearTimeout(this.countdownTimer);
    this.countdownTimer = null;
    this.state.countdown = null;
  }

  // The break is over: start the song that's been set up.
  _countdownFire() {
    const s = this.state;
    const c = s.countdown;
    this._cancelCountdown();
    if (!c || s.playing) return;
    const song = s.songs.find((x) => x.id === c.id);
    if (!song) return;
    if (song.kind === 'pad') {
      if (!s.pad || s.pad.id !== song.id) s.pad = { id: song.id, playing: false, startBeat: null };
      this._padPlay();
    } else {
      this.send('/live/song/start_playing');
    }
    this._action(`Break over · ${song.title}`);
  }

  // Display only: where Planning Center Services LIVE is. Never touches the transport.
  setPcoLive(v) {
    this.state.pcoLive = v;
    this._changed();
  }

  // Per-service Live sets (see livesets.js, which does the file work on the Mac).
  setLiveTemplate(p) {
    this._editDoc((doc) => { doc.liveTemplate = p; });
  }

  setLiveSet(setlistName, liveSet) {
    this._editDoc((doc) => {
      const list = doc.setlists.find((x) => x.name === setlistName);
      if (!list) throw new Error(`No setlist "${setlistName}"`);
      if (liveSet) list.liveSet = liveSet;
      else delete list.liveSet;
    });
  }

  // Changes to the document itself (which setlist, names, notes, target time).
  _editDoc(fn) {
    const doc = normalizeDoc(this.setlist);
    fn(doc);
    this.setlist = normalizeDoc(doc);
    this._buildSongs();
    this.emit('setlist', this.setlist);
  }

  _updateCurrent() {
    const { sections, time } = this.state;
    let cur = -1;
    for (let i = 0; i < sections.length; i++) if (time >= sections[i].start - 1e-6) cur = i;
    this.state.current = cur;

    const s = this.state;
    const sec = s.sections[cur];
    s.currentSong = sec && sec.songId ? s.songs.findIndex((x) => x.id === sec.songId) : -1;
    if (s.pad) {
      s.currentSong = s.songs.findIndex((x) => x.id === s.pad.id);
      if (s.currentSong < 0) s.pad = null; // deleted
      else s.current = -1;
    }
    const song = s.songs[s.currentSong];
    if (!song || song.id !== this.endHandled) this.endHandled = null;

    // Next song: the next non-skipped one in setlist order. Between songs, the
    // nearest one ahead in the arrangement.
    s.nextSong = -1;
    if (song) {
      for (let j = s.currentSong + 1; j < s.songs.length; j++) if (!s.songs[j].skip) { s.nextSong = j; break; }
    } else {
      let best = Infinity;
      s.songs.forEach((x, j) => { if (!x.skip && x.start >= s.time - 1e-6 && x.start < best) { best = x.start; s.nextSong = j; } });
      if (s.nextSong < 0) s.nextSong = s.songs.findIndex((x) => !x.skip);
    }
    this._updateActive();
  }

  // ---- end of song ------------------------------------------------------
  // after: 'next'  queue the next setlist song so it lands on this song's end
  // after: 'stop'  stop at the end, then park the playhead on the next song

  _checkSongEnd() {
    const s = this.state;
    const song = s.songs[s.currentSong];
    if (!s.playing || !song || this.endHandled === song.id || s.queued || Date.now() < this.jumpInFlightUntil) return;
    const loopEnd = s.loop.start + s.loop.length;
    if (s.loop.on && s.time >= s.loop.start && s.time < loopEnd) return; // vamping: never end the song
    const next = s.songs[s.nextSong];
    if (s.pad) return;
    if (next && next.kind === 'pad') {
      // Stop Live on the song's end; then play straight into the click & pad song, or arm it.
      if (s.time < song.end - (0.08 * s.tempo) / 60) return;
      this.endHandled = song.id;
      this.send('/live/song/stop_playing');
      s.playing = false;
      this.padSettleUntil = Date.now() + 1500; // ignore "still playing" replies already on their way
      s.pad = { id: next.id, playing: false, startBeat: null };
      this._updateCurrent();
      if (song.after === 'next') setTimeout(() => this._padPlay(), 250);
      if (song.after === 'gap') this._startCountdown(next, song.gap);
      this._action(song.after === 'next' ? `Segue → ${next.title}` : `${song.title} ended · ready: ${next.title}`);
      return;
    }
    if (song.after === 'next' && next) {
      if (s.current !== song.sections[song.sections.length - 1]) return;
      this.endHandled = song.id;
      s.queued = { index: next.sections[0], keepLoop: false };
      this._action(`Segue → ${next.title}`);
      this._checkQueue();
    } else if (s.time >= song.end - (0.08 * s.tempo) / 60) {
      // ~80 ms early so nothing of the next song is heard
      this.endHandled = song.id;
      this.send('/live/song/stop_playing');
      s.playing = false;
      // Set up the next song a moment after Live has stopped (cancelled if you pick something meanwhile).
      if (next) this.parkTimer = setTimeout(() => { this.parkTimer = null; this._jump([s.sections[next.sections[0]].cue]); }, 250);
      if (next && song.after === 'gap') this._startCountdown(next, song.gap);
      this._action(next ? `${song.title} ended · ${song.after === 'gap' && next ? `break, then ${next.title}` : `ready: ${next.title}`}` : `${song.title} ended · end of set`);
    }
  }

  // at: 'song' (end of current song, default) | 'section' (end of section) | 'now' (next quantize step)
  _goToSong(i, at = 'song') {
    const s = this.state;
    const song = s.songs[i];
    if (!song) throw new Error('No such song');
    if (song.kind === 'pad') return this._goToPad(song, at);
    // Leaving a click & pad song: fade its pad out, stop it and put Live back as it was.
    if (s.pad && s.pad.playing && s.padFade.out > 0 && this.padKey !== null) { this._padExit(() => this._goToSong(i, at)); return; }
    if (s.pad) this._padExit();
    const sec = s.sections[song.sections[0]];
    if (s.playing && at === 'now') {
      s.queued = null;
      if (s.loop.on) this._setLoop(false);
      this._jump([sec.cue]);
      this._action(`Jump → ${song.title}`);
    } else if (s.playing) {
      s.queued = { index: song.sections[0], keepLoop: false, at: at === 'section' ? 'section' : 'song' };
      this._action(`Queued ${song.title}`);
      this._checkQueue();
    } else {
      if (s.loop.on) this._setLoop(false);
      this._jump([sec.cue]);
      this.endHandled = null;
      this._action(`Ready: ${song.title}`);
    }
  }

  // ---- queue scheduler --------------------------------------------------
  // Live quantizes locator jumps to the global quantization grid while playing.
  // So we send the jump once the playhead is inside the last quantum before the
  // section ends, and Live lands it exactly on the boundary.

  _boundary() {
    const s = this.state;
    const cur = s.sections[s.current];
    let end = cur ? cur.end : s.sections[0] ? s.sections[0].start : Infinity;
    // A song queued "at song end" waits for the end of the current song.
    const song = s.songs[s.currentSong];
    if (s.queued && s.queued.at === 'song' && song) end = song.end;
    const loopEnd = s.loop.start + s.loop.length;
    if (s.loop.on && s.time >= s.loop.start && s.time < loopEnd) end = loopEnd;
    return end;
  }

  _goToPad(song, at) {
    const s = this.state;
    if (s.playing && !s.pad && at !== 'now') {
      // A Live song is playing: switch at the end of its section or song.
      s.queued = { pad: song.id, at: at === 'section' ? 'section' : 'song' };
      this._action(`Queued ${song.title}`);
      this._checkQueue();
      return;
    }
    if (s.pad && s.pad.playing) {
      // From one click & pad song to another: Live keeps running; new tempo and
      // metronome now, the new pad clip on Live's next launch step.
      s.pad = { id: song.id, playing: true, startBeat: s.time };
      this._updateCurrent();
      this._padSound(song);
      this._action(`Playing ${song.title}`);
      return;
    }
    if (s.playing) {
      s.queued = null;
      this.send('/live/song/stop_playing');
      s.playing = false;
      this.padSettleUntil = Date.now() + 1500;
      s.pad = { id: song.id, playing: false, startBeat: null };
      this._updateCurrent();
      setTimeout(() => this._padPlay(), 250);
      return;
    }
    s.pad = { id: song.id, playing: false, startBeat: null };
    this.endHandled = null;
    this._updateCurrent();
    this._action(`Ready: ${song.title}`);
  }

  // Start the armed click & pad song: Live's tempo, time signature and
  // metronome; the playhead on the Click & Pad locator; the key's pad clip.
  _padPlay() {
    const s = this.state;
    const song = s.pad && s.songs.find((x) => x.id === s.pad.id);
    if (!song) return;
    if (this.clickCue === null) {
      this._error('Add a locator named "Click & Pad" in an empty part of the arrangement (after your last song) so click & pad songs have somewhere to play.');
      return;
    }
    if (!this.saved) this.saved = { tempo: s.tempo, sigNum: s.sigNum, sigDen: s.sigDen, metronome: !!this.metronome };
    clearTimeout(this.padRestoreTimer); // its fade-in goes up to your level
    this.padRestoreTimer = null;
    this.padSettleUntil = Date.now() + 1500;
    this._jump([this.clickCue]); // stopped: moves Live's insert marker there
    if (s.padRig.clickArea !== null) this.send('/live/song/set/current_song_time', [osc.f(s.padRig.clickArea)]);
    this._padSound(song);
    const click = this._clickSlot(song);
    const fading = this._padSlot(song) !== null && s.padFade.in > 0; // also reports a missing pad clip now
    if (fading) {
      if (this.padHome === null) this.padHome = this._padTrackVol();
      this._setPadVol(0); // silent until it's launched, then fade in
    }
    setTimeout(() => {
      // Launching clips starts Live's transport. Both go out back to back so they
      // start together; with neither, start the transport ourselves (metronome).
      // Uses the song that's current now, in case Next was pressed meanwhile.
      const cur = s.pad && s.pad.playing && s.songs.find((x) => x.id === s.pad.id);
      if (!cur) return;
      const c = this._clickSlot(cur);
      const p = this._padSlot(cur, true);
      // Mute the arrangement for the moment Live starts, in case it starts
      // somewhere other than the Click & Pad area: only the click and pad clips
      // can be heard until it's confirmed there. Tracks you muted stay muted.
      const keep = [c !== null ? s.padRig.clickTrack : -1, p !== null ? s.padRig.track : -1];
      this._padUnhush();
      this.padHush = s.mixer.tracks.filter((t) => !t.mute && !keep.includes(t.index)).map((t) => t.index);
      for (const i of this.padHush) this.send('/live/track/set/mute', [i, 1]);
      clearTimeout(this.padHushTimer);
      this.padHushTimer = setTimeout(() => this._padUnhush(), 3000); // never left muted
      if (c !== null) this.send('/live/clip_slot/fire', [s.padRig.clickTrack, c]);
      if (p !== null) this.send('/live/clip_slot/fire', [s.padRig.track, p]);
      this.padKey = p !== null ? keyRoot(cur.key) : null;
      if (p !== null && fading) this._whenPadStarts(p, () => this._rampPads(0, this.padHome, s.padFade.in));
      if (c === null && p === null) this.send('/live/song/start_playing');
      this.padPlace = { until: Date.now() + 2500, last: null, moved: false };
      setTimeout(() => { if (s.pad && s.pad.playing && !this.liveRunning) this.send('/live/song/start_playing'); }, 300);
    }, 120);
    s.pad = { id: song.id, playing: true, startBeat: s.padRig.clickArea, click: click === null ? 'metronome' : 'track' };
    s.playing = true;
    if (!s.setStartedAt) s.setStartedAt = Date.now();
    this._updateCurrent();
    this._action(`Playing ${song.title}`);
  }

  // Just after a click & pad song starts: Live must be playing in the Click &
  // Pad area. If it started somewhere else (back at a song's start, so your
  // arrangement tracks play along), move it there straight away, keeping the
  // position within the bar so the click stays on the beat.
  _checkPadPlace() {
    const s = this.state, p = this.padPlace, area = s.padRig.clickArea;
    if (Date.now() > p.until || !s.pad || !s.pad.playing || area === null) { this.padPlace = null; this._padUnhush(); return; }
    const moving = p.last !== null && s.time > p.last + 1e-6;
    p.last = s.time;
    if (!moving) return; // not running yet
    if (s.time >= area - 0.01) { this.padPlace = null; this._padUnhush(); return; } // in the right place: unmute
    if (p.moved) return;
    p.moved = true;
    const bar = this.barBeats();
    const into = ((s.time % bar) + bar) % bar;
    this.jumpInFlightUntil = Date.now() + 300;
    this.send('/live/song/set/current_song_time', [osc.f(area + into)]);
    this._action(`Moved to Click & Pad (Live started at beat ${s.time.toFixed(1)}; your tracks were muted meanwhile)`);
  }

  // Unmute the tracks muted for the start of a click & pad song.
  _padUnhush() {
    clearTimeout(this.padHushTimer);
    this.padHushTimer = null;
    if (!this.padHush) return;
    for (const i of this.padHush) if (!this.autoMuted.has(i)) this.send('/live/track/set/mute', [i, 0]);
    this.padHush = null;
  }

  // Tempo and time signature; the click (a clip on the Click track for this
  // meter, or Live's metronome when there isn't one); and, when Live is already
  // running, the click and pad clips (they switch on Live's next launch step).
  _padSound(song, from) {
    const s = this.state;
    const click = this._clickSlot(song);
    this.send('/live/song/set/tempo', [osc.f(song.bpm)]);
    this.send('/live/song/set/signature_numerator', [song.sigNum]);
    this.send('/live/song/set/signature_denominator', [song.sigDen]);
    this.send('/live/song/set/metronome', [click === null ? 1 : 0]);
    Object.assign(s, { tempo: song.bpm, sigNum: song.sigNum, sigDen: song.sigDen });
    s.pad = s.pad && { ...s.pad, click: click === null ? 'metronome' : 'track' };
    if (s.playing || (s.pad && s.pad.playing)) {
      if (click !== null) this.send('/live/clip_slot/fire', [s.padRig.clickTrack, click]);
      else if (s.padRig.clickTrack !== null) this.send('/live/track/stop_all_clips', [s.padRig.clickTrack]);
      this._padChangeKey(song, from);
    }
  }

  // During a pad fade-out: which click & pad song this command would start, if any.
  _crossfadeTarget(cmd) {
    const s = this.state;
    if (this.padKey === null || s.padRig.track === null) return null;
    let song = null;
    if (cmd.type === 'playSong') song = s.songs.find((x) => x.id === cmd.id);
    else if (cmd.type === 'nextSong') song = s.songs[s.nextSong];
    else if ((cmd.type === 'play' || cmd.type === 'continue') && this.padFading.resume) song = s.songs.find((x) => x.id === this.padFading.resume);
    return song && song.kind === 'pad' ? song : null;
  }

  // Stop the fade-out where it is (the floor), make `song` the playing click &
  // pad song, switch to its pad at that level and fade back up to your level.
  _padCrossfade(song) {
    const s = this.state;
    const floor = this.lastPadVol !== null ? this.lastPadVol : 0;
    clearInterval(this.padRampTimer);
    this.padRampTimer = null;
    this.padFading = null; // Live keeps running: the stop it was heading for is dropped
    s.queued = null;
    s.pad = { id: song.id, playing: true, startBeat: s.time };
    s.playing = true;
    this.endHandled = null;
    this._updateCurrent();
    this._padSound(song, floor);
    this._action(`Playing ${song.title}`);
  }

  // ---- pad fades (the Pads track's volume) ----
  // Your Pads level: what you set, never a value caught half-way through a fade.
  _padTrackVol() {
    if (this.padLevel !== null) return this.padLevel;
    const t = this.state.mixer.tracks[this.state.padRig.track];
    return t && typeof t.volume === 'number' ? t.volume : 0.85;
  }

  _setPadVol(v) {
    const t = this.state.padRig.track;
    if (t === null || t === undefined) return;
    this.lastPadVol = v;
    this.padVolSetAt = Date.now();
    this.send('/live/track/set/volume', [t, osc.f(v)]);
  }

  // Move the Pads fader from one level to another over `seconds` (20 steps a second).
  // A pad clip launched while Live is running waits for the next bar line. Run
  // go() (the fade-in) once Live says that clip is actually playing, so none
  // of the fade is spent in silence. If Live doesn't say, go after a bar.
  _whenPadStarts(slot, go) {
    const s = this.state;
    const track = s.padRig.track, key = this.padKey;
    clearInterval(this.padWaitTimer);
    this.padPlayingSlot = null;
    const giveUp = Date.now() + (this.barBeats() * 60000) / (s.tempo || 120) + 700;
    const tick = () => {
      if (this.padKey !== key || !(s.pad && s.pad.playing) || this.padFading) { clearInterval(this.padWaitTimer); this.padWaitTimer = null; return; }
      if (this.padPlayingSlot === slot || Date.now() > giveUp) { clearInterval(this.padWaitTimer); this.padWaitTimer = null; go(); return; }
      this.send('/live/track/get/playing_slot_index', [track]);
    };
    this.padWaitTimer = setInterval(tick, 40);
    tick();
  }

  _rampPads(from, to, seconds, done) {
    clearInterval(this.padRampTimer);
    this.padRampTimer = null;
    const ms = Math.max(0, seconds * 1000);
    if (!ms) { this._setPadVol(to); if (done) done(); return; }
    const start = Date.now();
    this._setPadVol(from);
    this.padRampTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - start) / ms);
      this._setPadVol(from + (to - from) * k);
      if (k >= 1) { clearInterval(this.padRampTimer); this.padRampTimer = null; if (done) done(); }
    }, 50);
  }

  // Key change between click & pad songs while playing (the click has already switched).
  _padChangeKey(song, from) {
    const s = this.state;
    const key = keyRoot(song.key) || null;
    const slot = this._padSlot(song);
    const track = s.padRig.track;
    if (track === null) return;
    if (from !== undefined) {
      // Crossfade from a fade-out: already down at `from`, so no dip. Same key
      // keeps its clip; a new key switches clips at `from`. Then back up.
      if (this.padHome === null) this.padHome = this._padTrackVol();
      const up = () => this._rampPads(from, this.padHome, s.padFade.in);
      if (key === this.padKey) { up(); return; }
      if (slot === null) { this.send('/live/track/stop_all_clips', [track]); this.padKey = null; this._setPadVol(this.padHome); return; }
      this._setPadVol(from);
      this.send('/live/clip_slot/fire', [track, slot]);
      this.padKey = key;
      this._whenPadStarts(slot, up);
      return;
    }
    if (key === this.padKey) return;
    const had = this.padKey;
    if (slot === null) {
      // On to a song with no pad: fade the old one out, then stop it.
      this.padKey = null;
      if (!had) return;
      if (!(s.padFade.out > 0)) { this.send('/live/track/stop_all_clips', [track]); return; }
      if (this.padHome === null) this.padHome = this._padTrackVol();
      this._rampPads(this.lastPadVol === null ? this._padTrackVol() : this.lastPadVol, 0, s.padFade.out, () => {
        if (this.padKey !== null) return; // a pad started again meanwhile
        this.send('/live/track/stop_all_clips', [track]);
        this._setPadVol(this.padHome);
      });
      return;
    }
    if (had) {
      // Pad to pad: straight through. The new key takes over on Live's next
      // launch step with no dip; the volume isn't touched (a fade-in still
      // running carries on).
      this.send('/live/clip_slot/fire', [track, slot]);
      this.padKey = key;
      return;
    }
    // No pad playing before (or one still fading out to nothing): fade the new one in.
    this.send('/live/clip_slot/fire', [track, slot]);
    this.padKey = key;
    const wasFading = !!this.padRampTimer; // the old pad still fading out to nothing
    clearInterval(this.padRampTimer);
    this.padRampTimer = null;
    if (!(s.padFade.in > 0)) { if (wasFading) this._setPadVol(this.padHome === null ? this._padTrackVol() : this.padHome); return; }
    if (this.padHome === null) this.padHome = this._padTrackVol();
    this._setPadVol(0);
    this._whenPadStarts(slot, () => this._rampPads(0, this.padHome, s.padFade.in));
  }

  // Stop the click now, fade the pad out while Live keeps running, then `after`.
  _padFadeOutThen(after) {
    const s = this.state;
    if (!(s.padFade.out > 0) || s.padRig.track === null || this.padKey === null) { after(); return; }
    if (this.padHome === null) this.padHome = this._padTrackVol();
    clearInterval(this.padWaitTimer); // a fade-in still waiting for its bar line won't start
    this.padWaitTimer = null;
    const from = this.padRampTimer && this.lastPadVol !== null ? this.lastPadVol : this._padTrackVol();
    if (s.padRig.clickTrack !== null) this.send('/live/track/stop_all_clips', [s.padRig.clickTrack]);
    this.send('/live/song/set/metronome', [0]);
    this.padFading = { after };
    this._changed();
    this._rampPads(from, 0, s.padFade.out, () => this._padFadeDone());
  }

  // The fade-out has ended (or was cut short by another button): finish stopping.
  _padFadeDone() {
    const f = this.padFading;
    this.padFading = null;
    clearInterval(this.padRampTimer);
    this.padRampTimer = null;
    if (f) f.after();
  }

  _restorePadVol() {
    clearTimeout(this.padRestoreTimer);
    this.padRestoreTimer = null;
    clearInterval(this.padRampTimer);
    this.padRampTimer = null;
    if (this.padHome !== null) this._setPadVol(this.padHome);
    this.padHome = null;
    this.lastPadVol = null;
  }

  // Clip on the Click track for the song's meter, or null (use Live's metronome).
  _clickSlot(song) {
    if (this.state.padRig.clickTrack === null) return null;
    const slot = this.clickClips[`${song.sigNum}/${song.sigDen}`];
    return slot === undefined ? null : slot;
  }

  _padSlot(song, quiet) {
    const s = this.state;
    const key = keyRoot(song.key);
    if (!key) return null;
    if (quiet) return s.padRig.track !== null && key in this.padClips ? this.padClips[key] : null;
    if (s.padRig.track === null) { this._error('No track named "Pads" in the Live set, so there\'s no pad. The click still plays.'); return null; }
    if (!(key in this.padClips)) { this._error(`The Pads track has no clip for ${key}. Name a clip "${key}" to add one. The click still plays.`); return null; }
    return this.padClips[key];
  }

  // Stop the pad and put Live's tempo, time signature and metronome back.
  _padLeave() {
    const s = this.state;
    if (s.padRig.track !== null) this.send('/live/track/stop_all_clips', [s.padRig.track]);
    this.padKey = null;
    if (this.padHome !== null && this.lastPadVol !== null && this.lastPadVol < this.padHome - 0.01) {
      // The pad was faded down. A reverb, delay or long release on the Pads track
      // keeps ringing after Live stops, so putting the fader straight back up
      // would bring that tail back loud. Keep it down for a while; it goes back
      // up sooner if anything needs the Pads track (Play, a click & pad song).
      clearInterval(this.padRampTimer);
      this.padRampTimer = null;
      clearTimeout(this.padRestoreTimer);
      this.padRestoreTimer = setTimeout(() => this._restorePadVol(), this.padTailMs);
    } else this._restorePadVol();
    if (s.padRig.clickTrack !== null) this.send('/live/track/stop_all_clips', [s.padRig.clickTrack]);
    this.send('/live/song/set/back_to_arranger', [0]);
    if (this.saved) {
      const v = this.saved;
      this.saved = null;
      this.send('/live/song/set/metronome', [v.metronome ? 1 : 0]);
      this.send('/live/song/set/tempo', [osc.f(v.tempo)]);
      this.send('/live/song/set/signature_numerator', [v.sigNum]);
      this.send('/live/song/set/signature_denominator', [v.sigDen]);
      this.send('/live/song/re_enable_automation'); // songs with tempo automation follow it again
      Object.assign(s, { tempo: v.tempo, sigNum: v.sigNum, sigDen: v.sigDen });
    }
  }

  // Leave the current click & pad song entirely (stopping Live if it was playing).
  _padExit(after) {
    const s = this.state;
    if (after && s.pad && s.pad.playing && s.padFade.out > 0 && this.padKey !== null) {
      // Fade the pad out first; Live stops and the next song is set up afterwards.
      s.pad = { ...s.pad, playing: false, startBeat: null };
      s.playing = false;
      this._padFadeOutThen(() => { s.pad = { ...s.pad, playing: true }; this._padExit(); after(); });
      return;
    }
    if (s.pad && s.pad.playing) {
      this.send('/live/song/stop_playing');
      s.playing = false;
      this.padSettleUntil = Date.now() + 800;
    }
    if (s.pad) this._padLeave();
    s.pad = null;
    this._updateCurrent();
  }

  _checkQueue() {
    const s = this.state;
    if (s.queued && s.queued.pad && s.playing) {
      // Click & pad song queued after a Live song: stop Live on the boundary, then start it.
      if (s.time < this._boundary() - (0.08 * s.tempo) / 60) return;
      const id = s.queued.pad;
      s.queued = null;
      this.send('/live/song/stop_playing');
      s.playing = false;
      this.padSettleUntil = Date.now() + 1500;
      s.pad = { id, playing: false, startBeat: null };
      this.endHandled = null;
      this._updateCurrent();
      setTimeout(() => this._padPlay(), 250);
      return;
    }
    if (!s.queued || !s.playing) return;
    const q = this.quantBeats();
    const lead = q > 0 ? q - 0.02 : (0.15 * s.tempo) / 60; // no quantization: ~150 ms early
    if (s.time >= this._boundary() - lead) this._fireQueued();
  }

  _fireQueued() {
    const { index, keepLoop } = this.state.queued;
    const sec = this.state.sections[index];
    this.state.queued = null;
    if (!sec) return;
    if (this.state.loop.on && !keepLoop) this._setLoop(false);
    this._jump([sec.cue]);
    this._action(`Queued jump → ${sec.name}`);
  }

  // Live lands the jump on the next quantize step; until then, don't treat
  // reaching the song's end as the song ending.
  _jump(args) {
    const s = this.state;
    const q = this.quantBeats() || 0;
    this.jumpInFlightUntil = Date.now() + ((q * 60) / s.tempo) * 1000 + 300;
    const to = this._songAtCue(args[0]);
    if (to) { this.extraActive = { songId: to.id, until: Date.now() + ((q * 60) / s.tempo) * 1000 + 3000 }; this._updateActive(); }
    this.send('/live/song/cue_point/jump', args);
  }

  _setLoop(on) {
    this.send('/live/song/set/loop', [on ? 1 : 0]);
    this.state.loop.on = on;
  }

  _error(text) {
    this.state.error = { text, at: Date.now() };
    this.emit('problem', text);
    this._changed();
  }

  _action(text) {
    this.state.lastAction = { text, at: Date.now() };
    this._changed();
  }

  // ---- commands (from the UI) ------------------------------------------

  command(cmd) {
    const s = this.state;
    const sec = s.sections[cmd.index];
    const needsSection = ['jump', 'queue', 'loop'].includes(cmd.type);
    if (needsSection && !sec) throw new Error(`No section at index ${cmd.index}`);
    const xfade = this.padFading && this._crossfadeTarget(cmd);
    if (xfade) {
      // A click & pad song chosen while a pad is fading out: don't go down to
      // silence. Switch pads where the fade has got to, then rise back up.
      if (this.parkTimer) { clearTimeout(this.parkTimer); this.parkTimer = null; }
      if (s.countdown) this._cancelCountdown();
      this._padCrossfade(xfade);
      return;
    }
    if (this.padFading && ['play', 'continue', 'stop', 'jump', 'queue', 'loop', 'playSong', 'nextSong', 'restartNow', 'restartSong', 'deletePadSong'].includes(cmd.type)) {
      this._padFadeDone(); // finish stopping straight away, then do what was asked
      if (cmd.type === 'stop') { this._changed(); return; }
    }
    if (this.parkTimer && ['jump', 'queue', 'loop', 'playSong', 'nextSong', 'restartNow', 'restartSong'].includes(cmd.type)) {
      clearTimeout(this.parkTimer); // your choice wins over setting up the next song
      this.parkTimer = null;
    }
    if (s.countdown && ['play', 'continue', 'stop', 'jump', 'queue', 'loop', 'playSong', 'nextSong', 'restartNow', 'restartSong', 'cancelQueue', 'cancelCountdown'].includes(cmd.type)) {
      this._cancelCountdown();
      if (cmd.type === 'cancelCountdown' || cmd.type === 'cancelQueue') this._action('Break cancelled');
    }
    if (needsSection && s.pad) this._padExit();
    const songIdx = (id) => {
      const i = s.songs.findIndex((x) => x.id === id);
      if (i < 0) throw new Error(`No song "${id}"`);
      return i;
    };

    switch (cmd.type) {
      case 'play':
      case 'continue':
        if (s.pad) {
          if (!s.pad.playing) this._padPlay();
          break;
        }
        if (this.padRestoreTimer) this._restorePadVol(); // a Live song may use the Pads track
        this.send(cmd.type === 'play' ? '/live/song/start_playing' : '/live/song/continue_playing');
        this._action(cmd.type === 'play' ? 'Play' : 'Continue');
        break;
      case 'stop':
        // A click & pad song stops and stays ready; Live goes back to how it was.
        if (s.pad && s.pad.playing) {
          s.pad = { ...s.pad, playing: false, startBeat: null };
          if (s.padFade.out > 0 && this.padKey !== null) {
            // Click stops now; the pad fades out while Live keeps running, then Live stops.
            this._padFadeOutThen(() => {
              this.send('/live/song/stop_playing');
              this.padSettleUntil = Date.now() + 800;
              this.stopSentAt = Date.now();
              this._padLeave();
              this._changed();
            });
            if (this.padFading) this.padFading.resume = s.pad.id; // Play during the fade brings it back up
            s.playing = false;
            this._action('Stop (pad fading out)');
            break;
          }
          this.padSettleUntil = Date.now() + 800;
          this._padLeave();
        }
        this.send('/live/song/stop_playing');
        s.playing = false; // don't wait for Live's next status reply
        this.stopSentAt = Date.now();
        this._action('Stop');
        break;
      case 'jump':
        // Immediate (Live still quantizes it to the next grid line while playing).
        s.queued = null;
        if (s.loop.on) this._setLoop(false);
        this._jump([sec.cue]);
        this._action(`Jump → ${sec.name}`);
        break;
      case 'queue':
        s.queued = { index: cmd.index, keepLoop: false, at: cmd.at === 'song' ? 'song' : 'section' };
        this._action(`Queued ${sec.label || sec.name}`);
        this._checkQueue();
        break;
      case 'cancelCountdown':
        break;
      case 'cancelQueue':
        s.queued = null;
        this._action('Queue cleared');
        break;
      case 'loop':
        // Loop brace = the section. If it isn't playing yet, queue a jump into it.
        this.send('/live/song/set/loop_start', [osc.f(sec.start)]);
        this.send('/live/song/set/loop_length', [osc.f(sec.end - sec.start)]);
        this._setLoop(true);
        Object.assign(s.loop, { start: sec.start, length: sec.end - sec.start });
        if (cmd.index !== s.current) s.queued = { index: cmd.index, keepLoop: true };
        this._action(`Looping ${sec.name}`);
        break;
      case 'unloop':
        this._setLoop(false);
        this._action('Loop released');
        break;
      case 'playSong':
        this._goToSong(songIdx(cmd.id), cmd.at);
        break;
      case 'nextSong':
        if (s.nextSong < 0) throw new Error('No next song');
        this._goToSong(s.nextSong, cmd.at);
        break;
      case 'restartNow': {
        // Dedicated restart: put the playhead on the song's first beat right
        // away (no quantize wait), whether playing or stopped.
        const song = s.songs[s.currentSong >= 0 ? s.currentSong : s.nextSong];
        if (!song) throw new Error('No song to restart');
        if (song.kind === 'pad') {
          if (!s.pad || s.pad.id !== song.id) this._goToPad(song, 'song');
          else if (s.pad.playing && this.clickCue !== null) this._jump([this.clickCue]); // back to bar 1 of the click
          this._action(`Restart ${song.title}`);
          break;
        }
        s.queued = null;
        if (s.loop.on) this._setLoop(false);
        this.endHandled = null;
        if (!s.playing) {
          // Stopped: Live starts from its insert marker, which only a locator
          // jump moves (setting the song time doesn't). Not quantized when stopped.
          this._jump([s.sections[song.sections[0]].cue]);
          this.send('/live/song/set/current_song_time', [osc.f(song.start)]);
          this._action(`Restart ${song.title}`);
          break;
        }
        this.jumpInFlightUntil = Date.now() + 300;
        this.send('/live/song/set/current_song_time', [osc.f(song.start)]);
        this._action(`Restart ${song.title}`);
        // Check that Live really moved. If it ignored the move, fall back to a
        // locator jump (lands on the next quantize step) and say so.
        const sentAt = Date.now();
        setTimeout(() => {
          const t = this.state.time;
          const slack = ((Date.now() - sentAt + 200) / 1000) * (this.state.tempo / 60) + 0.5;
          if (t >= song.start - 0.01 && t < song.start + slack) return;
          this._error(`Live didn't move the playhead to ${song.title} (still at beat ${t.toFixed(1)}). Used a locator jump instead.`);
          this._jump([s.sections[song.sections[0]].cue]);
        }, 400);
        break;
      }
      case 'restartSong': {
        // Back button. While playing it queues the start of the current song
        // (at: 'section' = end of this section, 'now' = next quantize step).
        // Pressed again while that restart is queued, or when stopped at the
        // start of a song, it goes to the previous setlist song instead.
        const song = s.songs[s.currentSong];
        if (song && song.kind === 'pad' && s.pad && s.pad.playing) {
          if (this.clickCue !== null) this._jump([this.clickCue]);
          this._action(`Restart ${song.title}`);
          break;
        }
        const first = song && song.sections[0];
        const restartQueued = s.queued && s.queued.index === first;
        if (song && !restartQueued && (s.playing || s.time - song.start > 0.5)) {
          if (s.playing && cmd.at !== 'now') {
            s.queued = { index: first, keepLoop: false, at: 'section' };
            this._action(`Queued restart: ${song.title}`);
            this._checkQueue();
          } else {
            s.queued = null;
            if (s.loop.on) this._setLoop(false);
            this._jump([s.sections[first].cue]);
            this._action(`Restart ${song.title}`);
          }
        } else {
          let j = (song ? s.currentSong : s.nextSong) - 1;
          while (j >= 0 && s.songs[j].skip) j--;
          if (j < 0) throw new Error('Already at the start of the first song');
          if (restartQueued) s.queued = null;
          this._goToSong(j, cmd.at === 'now' ? 'now' : 'section');
        }
        break;
      }
      case 'updateSong': {
        const i = songIdx(cmd.id);
        if (typeof cmd.notes === 'string') {
          this._editDoc((doc) => {
            const text = cmd.notes.slice(0, 2000);
            if (text) doc.notes[cmd.id] = text;
            else delete doc.notes[cmd.id];
          });
        }
        this._editSetlist((list) => {
          const e = list[i];
          if (typeof cmd.skip === 'boolean') e.skip = cmd.skip;
          if (['stop', 'next', 'gap'].includes(cmd.after)) e.after = cmd.after;
          if (cmd.gap !== undefined) e.gap = Math.min(600, Math.max(1, Math.round(Number(cmd.gap) || 10)));
        });
        break;
      }
      case 'moveSong': {
        const i = songIdx(cmd.id);
        const to = Math.max(0, Math.min(s.songs.length - 1, Number(cmd.to)));
        this._editSetlist((list) => list.splice(to, 0, ...list.splice(i, 1)));
        break;
      }
      // ---- click & pad songs ----
      case 'addPadSong': {
        // New click & pad song, added to the active setlist (after the current song if any).
        const id = newPadId(this.setlist.padSongs);
        const pad = cleanPad(cmd);
        this._editDoc((doc) => { doc.padSongs[id] = pad; });
        const at = s.songs.findIndex((x) => x.id === id);
        const to = cmd.after ? s.songs.findIndex((x) => x.id === cmd.after) + 1 : s.songs.length - 1;
        this._editSetlist((list) => {
          const [e] = list.splice(at, 1);
          e.skip = false;
          list.splice(Math.max(0, Math.min(list.length, to)), 0, e);
        });
        this._action(`Added click & pad song: ${pad.title}`);
        break;
      }
      case 'updatePadSong': {
        if (!this.setlist.padSongs[cmd.id]) throw new Error('No such click & pad song');
        const { type, id, ...fields } = cmd;
        this._editDoc((doc) => { doc.padSongs[cmd.id] = cleanPad({ ...doc.padSongs[cmd.id], ...fields }); });
        break;
      }
      case 'deletePadSong': {
        if (!this.setlist.padSongs[cmd.id]) throw new Error('No such click & pad song');
        if (s.pad && s.pad.id === cmd.id) this._padExit();
        this._editDoc((doc) => {
          delete doc.padSongs[cmd.id];
          for (const l of doc.setlists) l.songs = l.songs.filter((e) => e.id !== cmd.id);
          for (const k of Object.keys(doc.pcoLinks)) if (doc.pcoLinks[k] === cmd.id) delete doc.pcoLinks[k];
        });
        break;
      }

      // ---- setlists ----
      case 'selectSetlist':
        if (!this.setlist.setlists.some((x) => x.name === cmd.name)) throw new Error(`No setlist "${cmd.name}"`);
        this._editDoc((doc) => { doc.active = cmd.name; });
        this._action(`Setlist: ${cmd.name}`);
        break;
      case 'newSetlist': {
        // A copy of the active setlist (or the arrangement order with copy: false).
        const name = String(cmd.name || '').trim().slice(0, 60);
        if (!name) throw new Error('Give the setlist a name');
        if (this.setlist.setlists.some((x) => x.name === name)) throw new Error(`There's already a setlist called "${name}"`);
        this._editDoc((doc) => {
          const from = activeSetlist(doc);
          doc.setlists.push(cmd.copy === false ? { name, targetEnd: null, songs: [] } : { ...from, name, songs: from.songs.map((e) => ({ ...e })) });
          doc.active = name;
        });
        this._action(`New setlist: ${name}`);
        break;
      }
      case 'renameSetlist': {
        const to = String(cmd.to || '').trim().slice(0, 60);
        if (!to) throw new Error('Give the setlist a name');
        if (this.setlist.setlists.some((x) => x.name === to)) throw new Error(`There's already a setlist called "${to}"`);
        this._editDoc((doc) => { activeSetlist(doc).name = to; doc.active = to; });
        break;
      }
      case 'deleteSetlist': {
        if (this.setlist.setlists.length < 2) throw new Error("Can't delete the only setlist");
        const gone = s.activeSetlist;
        this._editDoc((doc) => {
          doc.setlists = doc.setlists.filter((x) => x.name !== gone);
          doc.active = doc.setlists[0].name;
        });
        this._action(`Deleted setlist: ${gone}`);
        break;
      }
      case 'setTarget': // { time: 'HH:MM' } or { time: null }
        if (cmd.time !== null && !/^\d{2}:\d{2}$/.test(cmd.time || '')) throw new Error('Use a time like 21:30');
        this._editDoc((doc) => { activeSetlist(doc).targetEnd = cmd.time; });
        break;
      case 'mixerOpen': // the Mixer tab is showing somewhere: keep it fresh
        this.mixerOpenUntil = Date.now() + 5000;
        this._pollMixer();
        return;
      case 'setTrack': { // { track, volume?, pan?, mute?, solo? }  track: index or 'master'
        if (cmd.track === 'master') {
          const m = s.mixer.master;
          if (!m.available) throw new Error('The master needs the AbletonOSC add-on: on the Mac, run npm run patch-abletonosc, then restart Live.');
          if (cmd.mute !== undefined || cmd.solo !== undefined) throw new Error('The master has no mute or solo');
          const next = { ...m };
          if (cmd.volume !== undefined) {
            next.volume = Math.min(1, Math.max(0, Number(cmd.volume) || 0));
            this.send('/live/track/set/volume', ['master', osc.f(next.volume)]);
            this.mixHold['master:volume'] = Date.now() + 700;
          }
          if (cmd.pan !== undefined) {
            next.pan = Math.min(1, Math.max(-1, Number(cmd.pan) || 0));
            this.send('/live/track/set/panning', ['master', osc.f(next.pan)]);
            this.mixHold['master:pan'] = Date.now() + 700;
          }
          s.mixer.master = next;
          this._changed();
          return;
        }
        const t = s.mixer.tracks[cmd.track];
        if (!t) throw new Error(`No track ${cmd.track}`);
        const next = { ...t };
        const hold = (prop) => { this.mixHold[`${t.index}:${prop}`] = Date.now() + 700; };
        if (cmd.volume !== undefined) {
          next.volume = Math.min(1, Math.max(0, Number(cmd.volume) || 0));
          this.send('/live/track/set/volume', [t.index, osc.f(next.volume)]);
          hold('volume');
          if (t.index === s.padRig.track) {
            this.padLevel = next.volume;
            if (this.padRestoreTimer) { clearTimeout(this.padRestoreTimer); this.padRestoreTimer = null; this.padHome = null; this.lastPadVol = null; }
            if (this.padHome !== null && !this.padRampTimer) this.padHome = next.volume;
          }
        }
        if (cmd.pan !== undefined) {
          next.pan = Math.min(1, Math.max(-1, Number(cmd.pan) || 0));
          this.send('/live/track/set/panning', [t.index, osc.f(next.pan)]);
          hold('pan');
        }
        if (cmd.mute !== undefined) {
          next.mute = !!cmd.mute;
          this.autoMuted.delete(t.index); // your choice now
          this.send('/live/track/set/mute', [t.index, next.mute ? 1 : 0]);
          hold('mute');
        }
        if (cmd.solo !== undefined) {
          next.solo = !!cmd.solo;
          this.send('/live/track/set/solo', [t.index, next.solo ? 1 : 0]);
          hold('solo');
        }
        s.mixer.tracks[t.index] = next;
        this._changed();
        return;
      }
      case 'cuesOn': // voice cues on or off
        s.cues = { ...s.cues, on: !!cmd.on, next: null };
        if (!cmd.on && s.cues.track !== null) this.send('/live/track/stop_all_clips', [s.cues.track]);
        this.cueArmed = null;
        break;
      case 'muteUnused': // { on }: mute the tracks a song doesn't use
        this._editDoc((doc) => { doc.muteUnused = !!cmd.on; });
        break;
      case 'setPadFade': // { in, out } seconds
        this._editDoc((doc) => { doc.padFade = { in: cmd.in ?? doc.padFade.in, out: cmd.out ?? doc.padFade.out }; });
        break;
      case 'followPcoLive': // show where Planning Center Services LIVE is (display only)
        s.pcoFollow = !!cmd.on;
        if (!s.pcoFollow) s.pcoLive = { status: 'off', current: null, next: null };
        break;
      case 'resetSetTimer':
        s.setStartedAt = s.playing ? Date.now() : null;
        this._action('Set timer reset');
        break;
      case 'refresh':
        this.rawCues = '';
        this.send(GET('cue_points'));
        break;
      default:
        throw new Error(`Unknown command: ${cmd.type}`);
    }
    // Warn when the grid is coarser than a section: Live would overshoot the boundary.
    const q = this.quantBeats();
    const short = s.sections.find((x) => x.end - x.start < q - 1e-6);
    s.warning = short ? `Global quantization (${s.quantName}) is longer than section "${short.name}"; queued jumps will land late.` : null;
    this._changed();
  }
}

// Bumped when the page and the bridge need each other's newer features.
LiveBridge.API = 2;

module.exports = { LiveBridge, QUANT };
