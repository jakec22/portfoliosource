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
  console.log('\nCopy these lines into the chat if something shows ✗.');
  sock.close();
});
