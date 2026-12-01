// Checks what this Live set accepts over AbletonOSC, without the web page.
// Run with Live open (and npm start stopped, since both use port 11001):
//   npm run probe
// It reports the playhead, then tries moving it and jumping to the first locator.

const dgram = require('dgram');
const osc = require('../src/osc');

const host = process.env.LIVE_HOST || '127.0.0.1';
const port = Number(process.env.LIVE_PORT || 11000);
const sock = dgram.createSocket('udp4');
const replies = [];
sock.on('message', (buf) => { for (const m of osc.decode(buf)) replies.push(m); });

const send = (address, args = []) => sock.send(osc.encode(address, args), port, host);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(prop) {
  replies.length = 0;
  send(`/live/song/get/${prop}`);
  for (let i = 0; i < 20; i++) {
    await wait(50);
    const m = replies.find((x) => x.address === `/live/song/get/${prop}`);
    if (m) return m.args;
  }
  return null;
}

sock.bind(Number(process.env.LISTEN_PORT || 11001), async () => {
  const say = (ok, text) => console.log(`${ok ? '✓' : '✗'} ${text}`);
  replies.length = 0;
  send('/live/test');
  await wait(500);
  if (!replies.length) {
    say(false, 'No reply from AbletonOSC. Is Live open with AbletonOSC selected as a Control Surface?');
    process.exit(1);
  }
  say(true, 'AbletonOSC is answering');

  const playing = (await ask('is_playing'))[0];
  const [t0] = await ask('current_song_time');
  const cues = (await ask('cue_points')) || [];
  say(true, `Playing: ${playing ? 'yes' : 'no'} · playhead at beat ${t0.toFixed(2)} · ${cues.length / 2} locators`);

  const target = t0 > 8 ? 0 : 16;
  send('/live/song/set/current_song_time', [osc.f(target)]);
  await wait(300);
  const [t1] = await ask('current_song_time');
  const moved = Math.abs(t1 - target) < 4;
  say(moved, `Move playhead to beat ${target}: now at ${t1.toFixed(2)}${moved ? '' : ' (Live ignored it)'}`);

  if (cues.length) {
    send('/live/song/cue_point/jump', [0]);
    await wait(playing ? 2500 : 300);
    const [t2] = await ask('current_song_time');
    say(Math.abs(t2 - cues[1]) < 8, `Jump to first locator "${cues[0]}" (beat ${cues[1]}): now at ${t2.toFixed(2)}`);
  }
  // Click & pad songs: a "Pads" track with one clip per key, a "Click & Pad"
  // locator, and Live's metronome.
  const names = (await ask('track_names')) || [];
  const padIdx = names.findIndex((n) => typeof n === 'string' && /^\s*pads?\s*$/i.test(n));
  say(padIdx >= 0, padIdx >= 0 ? `Pads track found (track ${padIdx + 1} of ${names.length})` : `No track named "Pads" (tracks: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''})`);
  if (padIdx >= 0) {
    replies.length = 0;
    send('/live/track/get/clips/name', [padIdx]);
    await wait(400);
    const r = replies.find((x) => x.address === '/live/track/get/clips/name');
    const clipNames = r ? r.args.filter((x) => typeof x === 'string' && x) : [];
    say(clipNames.length > 0, r ? `Pads clips: ${clipNames.join(', ') || '(none)'}` : 'No reply listing the Pads clips');
  }
  const clickIdx = names.findIndex((n) => typeof n === 'string' && /^\s*click(\s*track)?\s*$/i.test(n));
  if (clickIdx < 0) say(true, 'No "Click" track: click & pad songs will use Live\'s metronome');
  else {
    replies.length = 0;
    send('/live/track/get/clips/name', [clickIdx]);
    await wait(400);
    const r = replies.find((x) => x.address === '/live/track/get/clips/name');
    const meters = r ? r.args.filter((x) => typeof x === 'string' && /\d{1,2}\s*\/\s*\d{1,2}/.test(x)) : [];
    say(meters.length > 0, `Click track found (track ${clickIdx + 1}). Meter clips: ${meters.join(', ') || 'none. Name clips like 4/4 or 6/8'}`);
  }
  const cuesIdx = names.findIndex((n) => typeof n === 'string' && /^\s*cues?\s*$/i.test(n));
  say(cuesIdx >= 0, cuesIdx >= 0 ? `Cues track found (track ${cuesIdx + 1})` : 'No "Cues" track: voice cues will be off (see README, Voice cues)');
  const hasArea = cues.some((x, i) => i % 2 === 0 && /^\s*click\s*(&|and|\+)?\s*pads?\s*$/i.test(x));
  say(hasArea, hasArea ? '"Click & Pad" locator found' : 'No "Click & Pad" locator (click & pad songs will use the last END, if it is the last locator)');
  const [met] = (await ask('metronome')) || [];
  send('/live/song/set/metronome', [met ? 0 : 1]);
  await wait(250);
  const [met2] = (await ask('metronome')) || [];
  send('/live/song/set/metronome', [met ? 1 : 0]); // put it back
  say(Boolean(met2) !== Boolean(met), `Turn Live's metronome on and off: ${Boolean(met2) !== Boolean(met) ? 'works' : 'Live ignored it'}`);

  // Mixer: read the first track's volume, pan, mute and solo.
  if (names.length) {
    const got = {};
    for (const p of ['volume', 'panning', 'mute', 'solo']) {
      replies.length = 0;
      send(`/live/track/get/${p}`, [0]);
      await wait(250);
      const r = replies.find((x) => x.address === `/live/track/get/${p}`);
      got[p] = r ? r.args[1] : undefined;
    }
    const ok = Object.values(got).every((v) => v !== undefined);
    say(ok, `Mixer, track 1 "${names[0]}": ${ok ? `volume ${Number(got.volume).toFixed(2)}, pan ${Number(got.panning).toFixed(2)}, mute ${got.mute ? 'on' : 'off'}, solo ${got.solo ? 'on' : 'off'}` : `no reply for ${Object.keys(got).filter((k) => got[k] === undefined).join(', ')}`}`);
  }

  // Arrangement clips: for "Only this song's tracks".
  replies.length = 0;
  send('/live/track/get/arrangement_clips/start_time', [0]);
  send('/live/track/get/is_foldable', [0]);
  await wait(400);
  const ac = replies.find((x) => x.address === '/live/track/get/arrangement_clips/start_time');
  const fo = replies.find((x) => x.address === '/live/track/get/is_foldable');
  say(!!ac && !!fo, ac && fo ? `Arrangement clips: track 1 has ${ac.args.length - 1} (only this song's tracks will work)` : 'Arrangement clips not reported: this AbletonOSC is too old for "Only this song\'s tracks". Update AbletonOSC; until then nothing is muted and the mixer shows every track');

  // The master: only reachable with the add-on (npm run patch-abletonosc).
  replies.length = 0;
  send('/live/track/get/volume', ['master']);
  await wait(400);
  const mr = replies.find((x) => x.address === '/live/track/get/volume' && x.args[0] === 'master');
  say(!!mr, mr ? `Master track: volume ${Number(mr.args[1]).toFixed(2)} (add-on installed)` : 'Master track not reachable. For the master strip, run: npm run patch-abletonosc, then restart Live');

  console.log('\nCopy these lines into the chat if something shows ✗.');
  sock.close();
});
