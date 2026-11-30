# Setlist Controller

Lets you jump between song sections in Ableton Live, queue a section to play next, and loop a section, from any phone, tablet or laptop on your network.

This is step 1: the bridge to Live plus a test page. The full setlist UI comes next.

## How it works

```
 phone / tablet  ──HTTP──▶  bridge (Node, this repo)  ──OSC/UDP──▶  AbletonOSC  ──▶  Ableton Live
                 ◀─events──                            ◀──────────
```

- **Sections are the locators in Live's Arrangement View.** Each locator starts a section, and the section ends at the next locator (or at the end of the song).
- **Jump** goes to a section immediately. While Live is playing, it waits for the next line of your Global Quantization grid, so the jump stays in time.
- **Queue** jumps to a section when the current section ends. Live has no queue of its own, so the bridge watches the playhead and sends the jump during the last quantization step before the boundary. Live then lands it exactly on the downbeat.
- **Loop** sets Live's arrangement loop to the section, so it repeats with no gaps. If you queue something while a section loops, the loop is released and the jump happens at the end of the loop. Looping a section that isn't playing yet queues a jump into it.

## Setup

1. Install [AbletonOSC](https://github.com/ideoforms/AbletonOSC). It's free and open source:
   - Download it and copy the `AbletonOSC` folder into your Remote Scripts folder:
     - macOS: `~/Music/Ableton/User Library/Remote Scripts/`
     - Windows: `\Users\<you>\Documents\Ableton\User Library\Remote Scripts\`
   - Restart Live. In **Settings → Link, Tempo & MIDI**, set a Control Surface slot to **AbletonOSC**.
2. Install Node.js 18 or newer. The bridge has no npm dependencies.
3. On the computer running Live:
   ```
   cd SetlistController
   npm start
   ```
4. Open one of the URLs it prints. Use the `http://192.168.x.x:3080` one from other devices.

In your Live set:
- Put one locator at the start of each section (Intro, Verse 1, Chorus, …).
- Set **Global Quantization** to `1 Bar` (top-left of Live). That's the grid jumps land on. With `None`, jumps happen instantly and can sound off-beat.

## Try it without Live

```
npm run sim     # terminal 1: fake Live with 6 sections at 120 BPM
npm start       # terminal 2
```

## Tests

```
npm test
```

The tests run the real bridge against the simulator over UDP. They check that queued jumps land exactly on section boundaries, that immediate jumps snap to the bar grid, and that a looped section exits on its loop end.

## Settings (environment variables)

| Variable      | Default     | Meaning                                       |
|---------------|-------------|-----------------------------------------------|
| `HTTP_PORT`   | `3080`      | Port for the web UI                           |
| `LIVE_HOST`   | `127.0.0.1` | Computer running Live + AbletonOSC            |
| `LIVE_PORT`   | `11000`     | Port AbletonOSC listens on                    |
| `LISTEN_PORT` | `11001`     | Port AbletonOSC replies to                    |

## API

- `GET /events` streams the full state as Server-Sent Events.
- `GET /api/state` returns the current state as JSON.
- `POST /api/command` takes JSON, one of:
  - `{"type":"play"}`, `{"type":"continue"}`, `{"type":"stop"}`
  - `{"type":"jump","index":2}`
  - `{"type":"queue","index":0}`, `{"type":"cancelQueue"}`
  - `{"type":"loop","index":1}`, `{"type":"unloop"}`
  - `{"type":"refresh"}` re-reads the locators. They are also re-read every 2 seconds.

`index` is the section's position in `state.sections`, which is sorted by time.

## Limits to know before a show

- It works with Arrangement View only. Session View clips aren't supported yet.
- If Global Quantization is longer than a section (say `4 Bars` on a 2-bar section), queued jumps land late. The page shows a warning when that happens.
- Locators should sit on bar lines. Quantized jumps snap to the bar grid counted from the start of the song, and tempo or time-signature changes inside the set aren't handled.
- AbletonOSC is a community project, not an official Ableton product. Do a full run-through with your Live version before playing live.
