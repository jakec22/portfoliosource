// Fake Ableton Live + AbletonOSC for testing without Live.
// Answers the same OSC addresses the bridge uses, advances the playhead at the
// tempo, and quantizes locator jumps to the global grid like Live does.

const dgram = require('dgram');
const osc = require('../src/osc');
const { QUANT } = require('../src/live');

// A short three-song set. Locator names follow the "Title: Section" convention;
// listed out of order on purpose, like Live can return them.
const DEMO_SET = {
  cues: [
    ['Glass Harbor: Intro', 0], ['Glass Harbor: Verse', 16], ['Glass Harbor: Chorus', 48], ['Glass Harbor: Outro', 80], ['END', 96],
    ['Paper Lanterns: Intro', 240], ['Paper Lanterns: Verse', 256], ['Paper Lanterns: Chorus', 288], ['Paper Lanterns: Outro', 320], ['END', 336],
    ['Low Orbit: Intro', 104], ['Low Orbit: Verse', 120], ['Low Orbit: Chorus', 152], ['Low Orbit: Bridge', 184], ['Low Orbit: Last Chorus', 200], ['END', 232],
  ],
  songLength: 344,
};

// The same set laid out the way most live rigs are: a one-bar count-in locator
// (no title) before each song's first titled locator. Used by the demo.
// Which arrangement clips each track has (beats: [start, length]), for "only this
// song's tracks". Electric Guitar sits out Low Orbit, BGVs are only in Paper
// Lanterns, Acoustic has no arrangement clips at all (like a live input), and
// Band is a group holding Drums and Bass.
const COUNT_IN_ARRANGEMENT = {
  groups: { Band: ['Drums', 'Bass'] },
  clips: {
    Click: [[0, 348]],
    Drums: [[0, 100], [104, 132], [240, 100]],
    Bass: [[4, 96], [108, 128], [244, 96]],
    Keys: [[0, 348]],
    'Electric Guitar': [[4, 96], [244, 96]],
    Acoustic: [],
    Vocals: [[20, 80], [124, 112], [260, 80]],
    BGVs: [[292, 48]],
    Tracks: [[0, 348]],
  },
};

const COUNT_IN_SET = {
  cues: [
    ['Count In', 0], ['Glass Harbor: Intro', 4], ['Verse', 20], ['Chorus', 52], ['Outro', 84], ['END', 100],
    ['Count In', 104], ['Low Orbit: Intro', 108], ['Verse', 124], ['Chorus', 156], ['Bridge', 188], ['Last Chorus', 204], ['END', 236],
    ['Count In', 240], ['Paper Lanterns: Intro', 244], ['Verse', 260], ['Chorus', 292], ['Outro', 324], ['END', 340],
    ['Click & Pad', 352],
  ],
  songLength: 348,
};

// ignoreSetTime: behave like a Live that ignores direct playhead moves (for testing the fallback).
// masterAddon: behave like AbletonOSC with the "master" add-on (npm run patch-abletonosc).
// Without it, requests for track "master" get no reply, like real AbletonOSC.
// cuesTrack: add a "Cues" MIDI track (true, or an array of the clip names already on it); cue clips the bridge writes there are
// recorded in song.cuesPlayed when Live would start them.
function createFakeLive({ port = 11000, replyPort = 11001, tempo = 120, quant = 4, log = false, cues = DEMO_SET.cues, songLength = DEMO_SET.songLength, ignoreSetTime = false, masterAddon = true, cuesTrack = false, launchFromLastStart = false, arrangement = null } = {}) {
  const song = {
    playing: false,
    time: 0,
    tempo,
    sigNum: 4,
    sigDen: 4,
    quant,
    loop: false,
    loopStart: 0,
    loopLength: 16,
    cues, // [name, beat]
    songLength,
    pendingJump: null, // { to, at }
    // Like Live: Play starts from the insert marker; Stop puts the reported
    // song time back on the marker but remembers where it stopped, and
    // Continue resumes from there.
    marker: 0,
    stopPos: null,
    metronome: false,
    // Tracks; "Pads" holds one Session clip per key (two slots left empty).
    tracks: [
      { name: 'Click', clips: ['4/4', null, '6/8 Click', '3/4'], color: 0x8f8f8f },
      { name: 'Pads', clips: ['C', null, 'C#', 'D', 'Eb Pad', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'], color: 0x5480e4 },
      { name: 'Drums', color: 0xff3a34 },
      { name: 'Bass', color: 0xffa529 },
      { name: 'Keys', color: 0x1aff2f },
      { name: 'Electric Guitar', color: 0xf7f47c },
      { name: 'Acoustic', color: 0xc49b6c },
      { name: 'Vocals', color: 0xe553a0 },
      { name: 'BGVs', color: 0xb677c6 },
      { name: 'Tracks', color: 0x10a4ee },
      // The Cues track holds one clip of its own (a static cue track) in slot 0, to prove it's left alone.
      ...(cuesTrack ? [{ name: 'Cues', color: 0xd4d4d0, clips: Array.isArray(cuesTrack) ? cuesTrack : ['Static cues'] }] : []),
    ].map((t) => ({ clips: [], volume: 0.85, panning: 0, mute: 0, solo: 0, ...t }))
      // arrangement: put group tracks in, just before their members
      .flatMap((t) => {
        const g = arrangement && Object.entries(arrangement.groups || {}).find(([, m]) => m[0] === t.name);
        return g ? [{ name: g[0], color: 0x9a9a9a, clips: [], volume: 0.85, panning: 0, mute: 0, solo: 0, foldable: true }, t] : [t];
      })
      .map((t) => ({ ...t, grouped: !!(arrangement && Object.values(arrangement.groups || {}).some((m) => m.includes(t.name))) })),
    listening: new Set(), // 'track:prop'
    slotClips: {}, // 'track:slot' -> { notes, looping, endMarker, launchQuant } (clips the bridge creates)
    pendingClips: {}, // track -> { slot, at } waiting for the next bar line
    cuesPlayed: [], // { at, words: [pitch…] } cue clips that started
    master: { name: 'Master', volume: 0.85, panning: 0 },
    playingClips: {}, // track index -> clip name
    playingSlots: {}, // track index -> { slot, at }: the clip is audible from beat `at`
    backToArranger: false,
    events: [], // what the bridge asked for, for tests
    jumps: [], // history: { to, at } for tests
  };

  const barBeats = () => (song.sigNum * 4) / song.sigDen;
  const quantBeats = () => { const q = QUANT[song.quant]; return q.bars ? q.bars * barBeats() : q.beats; };
  const nextGrid = (t) => { const q = quantBeats(); return q ? (Math.floor(t / q + 1e-9) + 1) * q : t; };

  const sock = dgram.createSocket('udp4');
  let replyHost = '127.0.0.1';
  const reply = (address, args) => sock.send(osc.encode(address, args), replyPort, replyHost);

  const getters = {
    current_song_time: () => [osc.f(song.time)],
    is_playing: () => [song.playing ? 1 : 0],
    tempo: () => [osc.f(song.tempo)],
    signature_numerator: () => [song.sigNum],
    signature_denominator: () => [song.sigDen],
    clip_trigger_quantization: () => [song.quant],
    song_length: () => [osc.f(song.songLength)],
    loop: () => [song.loop ? 1 : 0],
    loop_start: () => [osc.f(song.loopStart)],
    loop_length: () => [osc.f(song.loopLength)],
    metronome: () => [song.metronome ? 1 : 0],
    track_names: () => song.tracks.map((t) => t.name),
    cue_points: () => song.cues.flatMap(([n, t]) => [n, osc.f(t)]),
  };

  // A believable output level: moving while playing, silent when stopped, muted,
  // or not soloed while something else is; follows the fader.
  function trackOf(id) {
    if (id === 'master') return masterAddon ? song.master : null;
    return song.tracks[id];
  }

  function meterOf(i) {
    if (i === 'master') {
      const loudest = Math.max(0, ...song.tracks.map((_, k) => meterOf(k)));
      return Math.min(1, loudest * Math.pow(song.master.volume / 0.85, 2));
    }
    const t = song.tracks[i];
    const anySolo = song.tracks.some((x) => x.solo);
    if (!song.playing || t.mute || (anySolo && !t.solo)) return 0;
    const beat = song.time % 1;
    const pulse = t.name === 'Click' ? Math.max(0, 1 - beat * 6) : 0.6 + 0.25 * Math.sin(song.time * 2.1 + i) + 0.1 * Math.sin(song.time * 13.7 + i * 3);
    return Math.max(0, Math.min(1, pulse * 0.85 * Math.pow(t.volume / 0.85, 2)));
  }

  // Change a track's mixer value (as if done in Live) and tell any listener.
  function setTrack(i, prop, v) {
    const t = trackOf(i);
    if (!t) return;
    t[prop] = v;
    if (song.listening.has(`${i}:${prop}`)) reply(`/live/track/get/${prop}`, [i, prop === 'volume' || prop === 'panning' ? osc.f(v) : v]);
  }

  function jumpTo(to) {
    if (!song.playing) { song.time = song.marker = to; song.stopPos = null; song.jumps.push({ to, at: to }); return; }
    if (!quantBeats()) { song.time = to; song.jumps.push({ to, at: song.time }); return; }
    song.pendingJump = { to, at: nextGrid(song.time) };
  }

  sock.on('message', (buf, rinfo) => {
    replyHost = rinfo.address;
    for (const { address, args } of osc.decode(buf)) {
      if (log && !address.includes('/get/')) console.log('←', address, args.join(' '));
      const v = args[0];
      if (address === '/live/test') { reply('/live/test', ['ok']); continue; }
      // Track mixer: get / set / start_listen for volume, panning, mute, solo (+ get color)
      // Clips the bridge creates and writes (the Cues track)
      const userClip = (t, s) => song.tracks[t] && song.tracks[t].clips[s];
      if (address === '/live/clip_slot/create_clip') {
        const k = `${args[0]}:${args[1]}`;
        if (userClip(args[0], args[1])) { song.events.push(['touchedUserClip', song.tracks[args[0]].name, 'create']); continue; } // Live would refuse
        if (!song.slotClips[k]) song.slotClips[k] = { notes: [], looping: true, endMarker: args[2], launchQuant: 0, name: '' };
        continue;
      }
      if (address === '/live/clip_slot/delete_clip') {
        if (userClip(args[0], args[1])) song.events.push(['touchedUserClip', song.tracks[args[0]].name, 'delete']);
        delete song.slotClips[`${args[0]}:${args[1]}`];
        continue;
      }
      const cs = address.match(/^\/live\/clip\/set\/(looping|launch_quantization|end_marker|loop_end|name)$/);
      if (cs) {
        if (userClip(args[0], args[1])) { song.events.push(['touchedUserClip', song.tracks[args[0]].name, cs[1]]); continue; }
        const c = song.slotClips[`${args[0]}:${args[1]}`];
        if (c) c[{ looping: 'looping', launch_quantization: 'launchQuant', end_marker: 'endMarker', loop_end: 'loopEnd', name: 'name' }[cs[1]]] = args[2];
        continue;
      }
      if ((address === '/live/clip/remove/notes' || address === '/live/clip/add/notes') && userClip(args[0], args[1])) { song.events.push(['touchedUserClip', song.tracks[args[0]].name, 'notes']); continue; }
      if (address === '/live/clip/remove/notes') { const c = song.slotClips[`${args[0]}:${args[1]}`]; if (c) c.notes = []; continue; }
      if (address === '/live/clip/add/notes') {
        const c = song.slotClips[`${args[0]}:${args[1]}`];
        if (c) for (let i = 2; i + 4 < args.length + 1; i += 5) c.notes.push({ pitch: args[i], start: args[i + 1], duration: args[i + 2] });
        continue;
      }
      if (address === '/live/clip_slot/fire' && song.slotClips[`${args[0]}:${args[1]}`]) {
        // Launch quantization 1 Bar: starts on the next bar line (a later launch on the same track replaces it).
        const bar = barBeats();
        song.pendingClips[args[0]] = { slot: args[1], at: song.playing ? (Math.floor(song.time / bar + 1e-9) + 1) * bar : song.time };
        continue;
      }
      if (address === '/live/track/get/playing_slot_index') {
        const p = song.playingSlots[args[0]];
        reply(address, [args[0], p && song.playing && song.time >= p.at - 1e-9 ? p.slot : -1]);
        continue;
      }
      // Arrangement clips and groups: only with `arrangement` (like an AbletonOSC that has them).
      const ac = address.match(/^\/live\/track\/get\/(arrangement_clips\/start_time|arrangement_clips\/length|is_foldable|is_grouped)$/);
      if (ac) {
        const t = song.tracks[args[0]];
        if (!arrangement || !t) continue;
        const clips = (arrangement.clips || {})[t.name] || [];
        if (ac[1] === 'is_foldable') reply(address, [args[0], t.foldable ? 1 : 0]);
        else if (ac[1] === 'is_grouped') reply(address, [args[0], t.grouped ? 1 : 0]);
        else reply(address, [args[0], ...clips.map((c) => osc.f(ac[1].endsWith('start_time') ? c[0] : c[1]))]);
        continue;
      }
      if (address === '/live/track/get/output_meter_level') {
        const t = trackOf(args[0]);
        if (t) reply(address, [args[0], osc.f(meterOf(args[0]))]);
        continue;
      }
      const tm = address.match(/^\/live\/track\/(get|set|start_listen)\/(volume|panning|mute|solo|color)$/);
      if (tm) {
        const [, verb, prop] = tm;
        const t = trackOf(args[0]);
        if (!t || (args[0] === 'master' && !(prop in t))) continue; // the master has no mute/solo/color
        if (verb === 'get') reply(address, [args[0], prop === 'volume' || prop === 'panning' ? osc.f(t[prop]) : t[prop]]);
        else if (verb === 'set') { setTrack(args[0], prop, prop === 'mute' || prop === 'solo' ? (args[1] ? 1 : 0) : args[1]); song.events.push(['track', t.name, prop, args[1], song.time]); }
        else song.listening.add(`${args[0]}:${prop}`);
        continue;
      }
      if (address === '/live/track/get/clips/name') {
        const t = song.tracks[v];
        if (t) {
          const n = Math.max(t.clips.length, 8);
          reply(address, [v, ...Array.from({ length: n }, (_, i) => t.clips[i] || (song.slotClips[`${v}:${i}`] || {}).name || '')]);
        }
        continue;
      }
      const get = address.match(/^\/live\/song\/get\/(\w+)$/);
      if (get && getters[get[1]]) { reply(address, getters[get[1]]()); continue; }
      switch (address) {
        case '/live/song/start_playing': song.time = song.marker; song.stopPos = null; song.playing = true; song.lastStart = song.time; break;
        case '/live/song/continue_playing': if (!song.playing && song.stopPos !== null) song.time = song.stopPos; song.stopPos = null; song.playing = true; break;
        case '/live/song/stop_playing':
          if (song.playing) { song.stopPos = song.time; song.time = song.marker; }
          song.playing = false; song.pendingJump = null; song.playingClips = {}; song.playingSlots = {}; break;
        case '/live/song/set/loop': song.loop = !!v; break;
        case '/live/song/set/tempo': song.tempo = v; song.events.push(['tempo', v]); break;
        case '/live/song/set/signature_numerator': song.sigNum = v; song.events.push(['sigNum', v]); break;
        case '/live/song/set/signature_denominator': song.sigDen = v; song.events.push(['sigDen', v]); break;
        case '/live/song/set/metronome': song.metronome = !!v; song.events.push(['metronome', !!v]); break;
        case '/live/song/set/back_to_arranger': song.backToArranger = !!v; break;
        case '/live/song/re_enable_automation': song.events.push(['reEnableAutomation']); break;
        case '/live/clip_slot/fire': {
          // Like Live: launching a clip while stopped starts the transport.
          const [track, slot] = args;
          if (!song.tracks[track] || !song.tracks[track].clips[slot]) break;
          song.playingClips[track] = song.tracks[track].clips[slot];
          // Live's launch quantization (1 bar): while running, the clip is heard from the next bar line.
          // Clips launched together with the one that started the transport start with it.
          { const bar = barBeats(); const fresh = !song.playing || Date.now() - (song.firedStartAt || 0) < 60; song.playingSlots[track] = { slot, at: fresh ? (song.playing ? song.time : song.marker) : (Math.floor(song.time / bar + 1e-9) + 1) * bar }; }
          song.backToArranger = true;
          song.events.push(['fire', song.tracks[track].clips[slot]]);
          // launchFromLastStart: a Live that starts a clip launch from where playback last began, ignoring locator moves since.
          if (!song.playing) { song.time = launchFromLastStart ? song.lastStart || 0 : song.marker; song.stopPos = null; song.playing = true; song.firedStartAt = Date.now(); song.lastStart = song.time; }
          break;
        }
        case '/live/track/stop_all_clips':
          song.events.push(['stopClips', song.tracks[v] ? song.tracks[v].name : v]);
          delete song.playingClips[v];
          delete song.playingSlots[v];
          break;
        case '/live/song/set/loop_start': song.loopStart = v; break;
        case '/live/song/set/loop_length': song.loopLength = v; break;
        case '/live/song/set/current_song_time':
          if (ignoreSetTime) break;
          song.time = v; song.jumps.push({ to: v, at: null });
          if (!song.playing) { song.marker = v; song.stopPos = null; }
          break;
        case '/live/song/cue_point/jump': {
          const cue = typeof v === 'string' ? song.cues.find((c) => c[0] === v) : song.cues[v];
          if (cue) jumpTo(cue[1]);
          break;
        }
      }
    }
  });

  // Advance the playhead in small steps so jumps and loops are hit precisely.
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    let dt = ((now - last) / 1000) * (song.tempo / 60);
    last = now;
    while (song.playing && dt > 0) {
      const step = Math.min(dt, 0.01);
      dt -= step;
      const next = song.time + step;
      for (const [t, p] of Object.entries(song.pendingClips)) {
        if (next < p.at) continue;
        const c = song.slotClips[`${t}:${p.slot}`];
        if (c) song.cuesPlayed.push({ at: p.at, notes: c.notes.map((n) => [n.pitch, n.start]) });
        delete song.pendingClips[t];
      }
      const loopEnd = song.loopStart + song.loopLength;
      if (song.pendingJump && next >= song.pendingJump.at) {
        song.jumps.push({ to: song.pendingJump.to, at: song.pendingJump.at });
        song.time = song.pendingJump.to + (next - song.pendingJump.at);
        song.pendingJump = null;
      } else if (song.loop && song.time < loopEnd && next >= loopEnd) {
        song.time = song.loopStart + (next - loopEnd);
      } else {
        song.time = next;
      }
      // Like Live, the transport keeps running past the end of the arrangement.
    }
  }, 5);

  return new Promise((resolve) => sock.bind(port, () => resolve({
    song,
    setTrack,
    close: () => { clearInterval(timer); sock.close(); },
  })));
}

module.exports = { createFakeLive, DEMO_SET, COUNT_IN_SET, COUNT_IN_ARRANGEMENT };

if (require.main === module) {
  createFakeLive({ log: true, masterAddon: process.env.MASTER_ADDON !== '0', cuesTrack: true, arrangement: COUNT_IN_ARRANGEMENT, ...COUNT_IN_SET }).then(() => console.log('Fake Live listening on UDP 11000 (3 songs with count-ins, 120 BPM, 1 bar quantization)'));
}
