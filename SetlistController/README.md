# Setlist Controller

A stage controller for Ableton Live. It runs your setlist, jumps between song sections, queues a section to play next, and loops a section. Use it from any phone, tablet or laptop on your network.

## How it works

```
 phone / tablet  ──HTTP──▶  bridge (Node, this repo)  ──OSC/UDP──▶  AbletonOSC  ──▶  Ableton Live
                 ◀─events──                            ◀──────────
```

- **Sections are the locators in Live's Arrangement View.** Each locator starts a section, and the section ends at the next locator (or at the end of the song).
- **Jump** goes to a section immediately. While Live is playing, it waits for the next line of your Global Quantization grid, so the jump stays in time.
- **Queue** jumps to a section when the current section ends. Live has no queue of its own, so the bridge watches the playhead and sends the jump during the last quantization step before the boundary. Live then lands it exactly on the downbeat.
- **Loop** sets Live's arrangement loop to the section, so it repeats with no gaps. If you queue something while a section loops, the loop is released and the jump happens at the end of the loop. Looping a section that isn't playing yet queues a jump into it.

## Songs and the setlist

Name your locators in Live's Arrangement View like this:

| Locator name | Meaning |
|---|---|
| `Count In` | A count-in or click bar. It belongs to the song that follows, and the song starts here, but it never gives the song its name |
| `Glass Harbor: Intro` | The first locator with a title. This is where the song gets its name |
| `Glass Harbor: Chorus` | Another section of the same song |
| `Chorus` | A plain name is a section of the song above it |
| `END` | Where the song stops. The space until the next song isn't played |

The song's name comes from the first locator with a `Title:` prefix, not from the first locator, so put your count-in at bar 1 and name it however you like. Names treated as count-ins: `Count In`, `Count`, `Count Off`, `Click`, `Pre Roll`, `Lead In`, `Cue`, `Metronome`. You can also give a count-in the title, for example `Glass Harbor: Count In`.

Any other plain locators right after an `END` wait for the next titled locator and join that song. A locator with a new title before the colon starts a new song.

The **Setlist** panel shows the songs in play order. Tap **Edit** to:
- reorder songs by dragging the handle on the right (or with ↑/↓). The play order is independent of the arrangement. Each song stays linked to its own locators by name, so it keeps working if you reorder the setlist, move songs around in Live, or change their lengths. Notes, skip and end-of-song settings move with the song, and a queued jump follows its section.
- choose what happens at the end of each song:
  - **Stop at the end** (default): a full stop. Live stops just before the next song, and the next setlist song is set up ready for Play.
  - **Play into next song**: the next setlist song starts on the downbeat where this one ends, even if it's somewhere else in the arrangement.
  - **Break, then next song**: Live stops at the song's END, the next song is set up, and a countdown you set (in seconds) runs. When it reaches zero, the next song starts by itself. The Performance view shows "Starts in 0:08", and a chip in the transport bar shows the countdown. Stop, or tapping the chip, cancels the break and stays stopped. Play starts the next song straight away. This also works into a click & pad song.
- skip a song for tonight.
- write notes that show large on the Perform screen (capo, who counts in, cues).

### Multiple setlists

Tap the setlist name at the top of the Setlist view to switch setlists, create a new one (it starts with every song from the Live set, in arrangement order, ready to reorder and skip), or rename or delete the current one. Each setlist has its own song order, skips, end-of-song choices and an optional **must end by** time. Song notes are shared by every setlist. Older `setlist.json` files are converted automatically into a setlist called "Main".

These settings are saved to `setlist.json` next to the code. Set `SETLIST_FILE` to keep a different file per show. The link is the song title, so renaming a song in Live creates a new setlist entry at the end of the list. The old entry's notes stay in the file, and renaming it back brings them back.

### Planning Center

Load a Planning Center Services plan as a setlist. This is **read-only**: the app only reads plans and never changes anything in Services or Services LIVE.

**One-time setup on the Mac:**
1. In Terminal, in the `SetlistController` folder, run `npm run pco-setup`.
2. Follow its prompt. It sends you to https://api.planningcenteronline.com/oauth/applications to create a **Personal Access Token**. Paste the Application ID and Secret.
3. It checks the token works, then saves it to `pco.json`. Only you can read that file and git never commits it, so the token stays on this Mac. You can use the `PCO_APP_ID` and `PCO_SECRET` environment variables instead.
4. Restart `npm start`.

**Loading a plan:** tap the setlist name, choose **Load from Planning Center**, pick the service type, then the plan, then check the song matches.
- Songs are matched to your Live songs by title. The matching ignores capitals, punctuation, a leading "The" and anything in brackets, so "Low Orbit (Acoustic)" finds "Low Orbit".
- Fix any wrong match with the dropdown, or choose "Not in my Live set". Matches you set by hand are remembered, so next week's plan links those songs automatically.
- **Create setlist** makes a setlist named after the plan:
  - Plan songs come first, in plan order. Live songs that aren't in the plan are added at the end, skipped.
  - Only songs appear in the setlist; non-song plan items (welcome, announcements, sermon) are left out.
  - Plan songs that aren't in your Live set are listed in one orange line under the setlist name ("Not in this Live set: …").
  - Each song's key and plan notes show in the setlist and on stage.
- If the plan changes, open the setlist menu and choose **Update from Planning Center**. That setlist is rebuilt from the current plan and keeps its must-end-by time.

To try it without a token, run `PCO_FAKE=1 npm start`, which uses built-in sample plans.

**Following PCO Live (display only):** when the active setlist was loaded from Planning Center, a strip under the top bar shows where Planning Center Services LIVE is. It shows the current item (a song, or a break such as "Announcements" or "Sermon") and what's next, and the matching row in the setlist is marked **PCO Live**.
- The app checks every 3 seconds, reads only, and never writes to Planning Center.
- It never starts, stops, queues or changes anything in the app or in Live, whether or not a song is playing.
- Turn it off in the gear menu with **Follow PCO Live**.
- If Planning Center can't be reached, the strip keeps the last position and says so.

### A Live set per service

Each setlist can have its own Live set, copied from a **master Live set**: your template with the Pads and Click tracks, the `Click & Pad` locator and every channel named the way you like.

1. In the setlist menu, under **Live set for this setlist**, paste the master's full path on the Mac. In Finder, right-click the `.als`, hold Option, and choose "Copy … as Pathname". You only do this once.
2. **Create a Live set for this setlist** copies the master into the **same Live project folder** and names it after the setlist, for example `December 6, 2026 · Light in the Harbor.als`. Keeping it in the same folder means the pad and click samples the master uses are still found. It never overwrites a file; a repeat name gets " (2)".
3. **Open in Live** opens it on the Mac. Live asks whether to save the set that's open now, and the app reconnects to the new set by itself. **Show in Finder** shows the file.
4. Drag each song's stems in from Live's Browser, with their locators (`Song: Section`, `END`). Plan songs that aren't in the open Live set are listed in orange under the setlist name, so that's your checklist.

Each setlist remembers its own Live set (saved in `setlist.json`), so for next week's service you just switch setlists and tap Open. If you move or rename the file in Finder, the menu says so and offers to make a new copy or unlink it.

What it can't do: add songs to the new set for you. Live's remote control can't import songs from other sets. The app only copies the master into its own folder and only opens `.als` files it created.

### Voice cues

The app speaks the next section through Live, in your in-ears, one bar before each change. It says the section name on beat 1 and then counts the rest of the bar: "Chorus, 2, 3, 4". In 3/4 that's "Verse, 2, 3", and in 6/8 the count is in dotted beats ("Bridge, 2").

Unlike a cues track in the arrangement, it follows what's really going to happen:
- **Queued sections or songs:** the cue names what you queued. Change the queue during the bar before the cue and it's rewritten in time.
- **Loops:** the looped section is announced again before each repeat. When you release the loop or queue out, the cue names what comes next.
- **Play into next song:** the next song's first section is announced. A Count In carries its own count, so there's no cue into it; the count-in bar announces the section after it.
- **A song that stops at its END** gets no cue.

**Setup in Live (once, in the master Live set):**
1. Make your cue words a **Drum Rack on a MIDI track named `Cues`**, routed to your in-ears. Your cues are one static audio track, so slice it: put the audio clip in Arrangement or Session, right-click it, choose **Slice to New MIDI Track**, then trim each pad to a single word.
2. Put each word on its note (C1 = 36):

   | Note | Cue | Note | Cue | Note | Cue |
   |---|---|---|---|---|---|
   | 36 C1 | Intro | 44 G#1 | Outro | 52 E2 | All In |
   | 37 C#1 | Verse | 45 A1 | Turnaround | 53 F2 | Repeat |
   | 38 D1 | Pre-Chorus | 46 A#1 | Ending | 54 F#2 | Last Time |
   | 39 D#1 | Chorus | 47 B1 | Breakdown | 55 G2 | Key Change |
   | 40 E1 | Bridge | 48 C2 | Refrain | 56 G#2 | Post-Chorus |
   | 41 F1 | Instrumental | 49 C#2 | Vamp | 57 A2 | Solo |
   | 42 F#1 | Interlude | 50 D2 | Build | | |
   | 43 G1 | Tag | 51 D#2 | Down | 60–71 C3–B3 | counts 1–12 |

   If your slices are on other notes, create `cues.json` next to the code with just the ones that differ, for example `{ "Chorus": 40, "2": 61 }`, and restart `npm start`.
3. Leave at least two empty clip slots on the Cues track (any scenes). The app makes two short MIDI clips there, named **Setlist cue A** and **Setlist cue B**, and only ever rewrites those two. They play once, aren't looped, and are set to launch on the next bar line, so the timing comes from Live, not the network. **The app never deletes or changes any other clip** (your pads, click and static cue clips are left exactly as they are). If the Cues track has no empty slots, voice cues stay off and the app tells you why.

Section names map to cue words automatically: "Verse 2" → Verse, "PRE CHORUS" → Pre-Chorus. A name with no matching word (for example "Synth Riff") gets just the count, "1, 2, 3, 4". Turn cues on or off in the gear menu with **Voice cues**. The gear menu and `npm run probe` show whether the Cues track was found.

A cue needs about a bar of warning. A change decided less than a bar before it happens (a jump on a short quantize step, or a section shorter than a bar) may get no cue.

### Click & pad songs

For songs that aren't in your Ableton arrangement, a click & pad song plays Live's own metronome at the song's tempo and time signature, with a pad in the song's key. Everything comes out of Live, through your usual routing.

**One-time setup in Live:**
1. **A `Click & Pad` locator.** Put it in an empty part of the arrangement, after your last song. Click & pad songs play from there, because Live's metronome only sounds while the transport runs. Without it, the last locator is used if it's an `END`.
2. **A track named `Pads`.** Give it one Session clip per key, named by the key: `C`, `C#` or `Db`, `D` … `B`. Names like `Eb Pad` also work. Set the clips to loop. The track should be empty in the arrangement.
3. **The click: a dedicated `Click` track (recommended).** Give it one-bar Session clips, one per time signature you use, named by the meter: `4/4`, `3/4`, `6/8` … (`6/8 Click` also works). Use MIDI clips (for example a Simpler or Drum Rack with your click sounds, accent on beat 1) or warped one-bar audio clicks, set to loop. Route the track to your in-ears like any click stem. It can be the same Click track your songs' stems use: Session clips take over that track only during a click & pad song, and the app hands it back to the arrangement afterwards.
   - For a meter with no clip, and when there's no Click track at all, the app uses **Live's metronome** instead. Route Live's cue output to your in-ears if you rely on it. The Performance view says "Live metronome" when that happens.

The gear menu shows a ✓ or ✗ for the locator, the Click track (with the meters it found) and the Pads track (with the keys it found). `npm run probe` checks the same things against your Live set.

**Making one:** in Edit setlist, tap **+ Click & pad song**. Set the title, BPM, time signature, pad key (or "No pad") and, optionally, a length for the set timer. BPM counts the bottom number of the time signature, so 6/8 at 72 means 72 eighth notes a minute. In Planning Center's review screen, you can also choose **New click & pad song** for a plan song that isn't in your Live set. It takes the plan's key, and the arrangement's BPM and meter when Planning Center has them.

**What happens:**
- **Play:** the app sets Live's tempo and time signature, moves to the Click & Pad locator, and launches the meter's click clip and the key's pad clip together (or turns on Live's metronome if there's no click clip). Launching the clips starts the transport.
- **Stop, or moving on to a Live song:** the click and pad clips stop, the Click and Pads tracks go back to the arrangement, the metronome goes back to how it was, and Live's tempo and time signature are restored. It also asks Live to re-enable tempo automation, so the next song plays at its own tempo.
- **Where it plays:** a click & pad song always plays at the **Click & Pad** locator, where the arrangement is empty, so your arrangement tracks (a full music track, stems) stay silent. To make sure nothing else is heard as it starts, the app mutes every other track for that moment (not tracks you've already muted) and unmutes them once Live is confirmed at Click & Pad, normally within a tenth of a second. If Live starts it somewhere else instead (back at the start of a song), the app moves it to Click & Pad straight away. It keeps the position within the bar so the click stays on the beat, and the status line says where Live had started. You may see the mixer's mute buttons flash at the start.
- **Pad fades:** the pad fades in when it starts and fades out when it stops. The app moves the Pads track's own fader in Live, then puts it back to your level.
  - The fade-in starts when Live reports the pad clip is actually playing. If Live is already running, a launched clip waits for the next bar line, so no fade time is lost waiting for that bar.
  - On Stop, the click stops at once while the pad fades out. Live keeps running until the fade ends, then stops.
  - After that, the Pads fader stays down for 8 seconds before going back to your level, so a reverb, delay or long release on the Pads track can't ring out loud. It goes back sooner if you press Play, start another click & pad song (its fade-in rises to your level) or move the Pads fader yourself. It's also put back if the app quits.
  - Moving to a Live song fades the pad out first, then sets the song up.
  - Changing from one click & pad song to another while playing goes straight through: the new key's pad takes over on the next bar with no dip, and the volume isn't touched. Going on to a click & pad song with no key fades the pad out; going from one with no key to one with a key fades the new pad in.
  - Set the times in the gear menu under **Pad fade in / out**, in seconds. The default is 4 and 4, and 0 means no fade.
  - **Crossfade:** while a pad is fading out after Stop, choose another click & pad song (tap it, or Next) and the fade stops where it is. The new song's tempo and click start, its pad takes over at that level, and the volume rises back to your normal level over the fade-in time. It never drops to silence, and Live keeps running. Press Play instead and the same pad comes back up from where it was.
  - Any other transport button during a fade-out (Stop again, or a Live song) finishes it at once.
  - Your Pads level is whatever you last set on the Pads fader (in the app's mixer or in Live while nothing is fading).
- **From one click & pad song to another while playing:** the tempo changes straight away. The new click and pad clips come in on Live's next launch step.
- **Queued after a Live song:** it starts where that Live song (or section) ends.

### Mixer

The **Mixer** tab, next to Setlist and Performance, shows a channel strip for every track in your Live set:
- **Pan** at the top, shown the way Live shows it: `C`, `25L`, `50R`
- **M** (mute) and **S** (solo). When anything is soloed, the other strips dim and a **Clear solo** button appears.
- A tall **volume fader** with a mark at 0 dB, and a **level meter** beside it. The meter is sage in the normal range, amber near the top and red at the very top. A peak line holds for a second, then falls.
- The **track name** at the bottom, in the track's colour from Live

Faders and pan move relative to where you touch, so a tap never makes them jump. **Double-tap** a fader to return it to 0 dB, or the pan to centre. On a laptop, click a fader or pan and use the arrow keys (Shift for bigger steps, Home to reset).

**Master:** the master strip sits at the right edge, with pan, a fader and a meter but no mute or solo, like Live's. AbletonOSC can't reach Live's master track on its own, so the strip needs a small add-on to your installed AbletonOSC. Run `npm run patch-abletonosc` once on the Mac, then restart Live.
- The add-on changes three lines in AbletonOSC's `track.py`, keeps `track.py.orig` as a backup, and does nothing if it's already installed or your AbletonOSC version looks different.
- `npm run patch-abletonosc -- --undo` puts the original back.
- If AbletonOSC isn't in the usual Remote Scripts folder, pass its path: `npm run patch-abletonosc -- "/path/to/AbletonOSC"`.
- Re-run it after updating AbletonOSC. `npm run probe` tells you whether the master is reachable.
- Without the add-on, the master strip shows how to turn it on and everything else works as normal. The app always asks for the master by name, never as track −1, which older AbletonOSC would treat as your last track.

**Only this song's tracks:** the app reads where each track has clips in the arrangement and works out which tracks each song uses.
- **Mixer:** shows just the selected song's tracks, with "6 of 12 tracks · Song name" at the top. **All tracks** (top right) shows every track again.
- **In Live:** tracks that neither the current song nor the next one (or a queued song, or one you're jumping to) uses are muted, and unmuted again before a song that needs them starts. A click & pad song keeps only Click, Pads and Cues. Turn this off in the gear menu with **Only this song's tracks**; the mixer still filters.
- **Counts as used:** a track with an arrangement clip anywhere inside the song (count-in included), a group holding one, the Click, Pads and Cues tracks, and any track with no arrangement clips at all, such as a live input or an instrument you play. Those are never muted.
- **Never touched:** a track you muted yourself stays muted, and one you unmute (in the app or in Live) stays unmuted until the song changes. Quitting the app (Ctrl-C) unmutes everything it muted.
- **Edits:** it rereads the arrangement every 10 seconds, so clips you add or move are picked up.
- It needs an AbletonOSC that can report arrangement clips. If yours can't, nothing is muted and the mixer shows every track. `npm run probe` tells you which.

**Lock** (top right of the Mixer) stops the mixer responding to touches, so a stray hand on stage can't move anything.

Changes go to Live straight away. Changes made in Live show up in the Mixer within about a second: Live reports them as they happen, and the app also checks every track once a second while the Mixer is open (every 10 seconds otherwise). Faders show position, not dB, because AbletonOSC reports the fader position rather than Live's dB reading. Meters use Live's own meter scale (0 to 1), read about 10 times a second, and only while someone has the Mixer open. Levels are sent separately from everything else, so phones on Wi-Fi aren't sent the whole app state ten times a second.

### On stage

There are two views. Switch between them at the top left:
- **Performance:** the song title and current section in large type, plus the time left in the song. Below them is the song bar: tap a section on it to go there. A thin bar shows progress through the current section, and the next song is shown at the bottom.
- **Setlist:** the songs in play order with their lengths. The current song expands to show its sections. Use the arrow on any song to open it. Tap a song or section to go there.

The bar along the bottom has the gear menu, then **Back**, which queues a return to the start of the current song (Quantized mode jumps straight away). Press it again while that's queued, or when stopped at a song's start, to go to the previous song), **Restart** (↺: jumps to the song's first beat immediately, playing or stopped, and releases any loop or queued jump, **Play/Stop**, **Next song** and **Loop** (loops the current section). It also shows what's queued (tap to cancel) and the bar/beat. A queued song or section blinks until it starts, and tapping it again cancels it.

The top bar shows:
- **Beat flash:** dots that light up on each beat, with the first beat of the bar in green. A larger version sits above the song title in the Performance view. You can turn it off in the gear menu.
- **Must end by:** when a setlist has a must-end-by time (set in the setlist menu), the Setlist view shows, under the setlist name, how far over or under the set is projected to finish. The top bar has no clock or time-left display, to keep the screen clear.
- **Jump to song** (🔍, or `⌘K` / `Ctrl+K` / `/`): type part of a title, then press Enter or tap. It follows the jump mode: while playing, the song is queued, and when stopped it's set up ready to play.

Everything else is in the **gear menu**:
- **Jump mode:**
  - *Dynamic* (default): songs change at the end of the song, sections at the end of the section.
  - *End of section:* songs and sections both change at the end of the current section.
  - *Quantized:* changes on the next step of Live's global quantization.
- **Auto-expand current song**, **Show both views** (setlist beside performance on wide screens), and **Lock**, which ignores taps on songs and sections.
- **Edit setlist:** reorder songs, skip a song, write notes, and choose what happens at the end of each song.

**Laptop keys:** `Space` play/stop, `→` / `Page Down` next song, `←` / `Page Up` restart, `1`–`9` sections, `L` loop, `R` restart song now, `⌘K` or `/` jump to song, `Esc` cancel the queued jump or close a panel. Most Bluetooth page-turner pedals send arrows or Page Up/Down, so they work as foot switches.

## Look

The app is styled to match the Jake Clover worship-musician site: black with dark grey bands, white type, square corners, and a sage-green accent for the main action. Titles use wide, heavy capitals (Archivo), labels use small spaced capitals, and details use a typewriter face (Courier Prime). Amber, blue and red are kept, muted, for queued, loop and stop, so those states stay easy to tell apart on stage.

The fonts are in `public/fonts` and are served by the Mac, so the app looks the same with no internet at the venue. Both are under the SIL Open Font License.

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
npm run sim     # terminal 1: fake Live with a 3-song set at 120 BPM
npm start       # terminal 2
```

`npm run demo` builds `demo/index.html`, a single page with the bridge and the fake Live running in the browser and no server needed.

## Tests

```
npm test
```

The tests run the real bridge against the simulator over UDP. They check that queued jumps land exactly on section boundaries, that immediate jumps snap to the bar grid, and that a looped section exits on its loop end. They also check song parsing and setlist editing, and that a song either stops at its END or plays straight into the next setlist song on the downbeat.

## Settings (environment variables)

| Variable      | Default     | Meaning                                       |
|---------------|-------------|-----------------------------------------------|
| `HTTP_PORT`   | `3080`      | Port for the web UI                           |
| `LIVE_HOST`   | `127.0.0.1` | Computer running Live + AbletonOSC            |
| `LIVE_PORT`   | `11000`     | Port AbletonOSC listens on                    |
| `LISTEN_PORT` | `11001`     | Port AbletonOSC replies to                    |
| `SETLIST_FILE`| `./setlist.json` | Where song order, notes and options are saved |

## API

- `GET /events` streams the full state as Server-Sent Events.
- `GET /api/state` returns the current state as JSON.
- `POST /api/command` takes JSON, one of:
  - `{"type":"play"}`, `{"type":"continue"}`, `{"type":"stop"}`
  - `{"type":"jump","index":2}`
  - `{"type":"restartNow"}` puts the playhead on the current song's first beat immediately
  - `{"type":"queue","index":0}` (`"at":"song"` waits for the end of the song), `{"type":"cancelQueue"}`
  - `{"type":"loop","index":1}`, `{"type":"unloop"}`
  - `{"type":"playSong","id":"Glass Harbor","at":"song"}`, `{"type":"nextSong","at":"section"}`, `{"type":"restartSong"}`. `at` is `song` (end of current song, default), `section` or `now`.
  - `{"type":"updateSong","id":"…","notes":"…","skip":false,"after":"stop"|"next"}`
  - `{"type":"moveSong","id":"…","to":0}`
  - `{"type":"selectSetlist","name":"…"}`, `{"type":"newSetlist","name":"…","copy":false}` (a fresh setlist; without `copy:false` it copies the current one), `{"type":"renameSetlist","to":"…"}`, `{"type":"deleteSetlist"}`
  - `{"type":"setTarget","time":"21:30"}` (or `null`), `{"type":"resetSetTimer"}`
  - `{"type":"addPadSong","title":"…","bpm":72,"sigNum":6,"sigDen":8,"key":"D","length":210}`, `{"type":"updatePadSong","id":"pad:…",…}`, `{"type":"deletePadSong","id":"pad:…"}`
  - `{"type":"setTrack","track":3,"volume":0.85}` (also `pan` −1 to 1, `mute`, `solo`). `track` is Live's track number, counting from 0, or `"master"` (volume and pan only).
  - `{"type":"refresh"}` re-reads the locators. They are also re-read every 2 seconds.

`index` is the section's position in `state.sections`, which is sorted by time.

## Troubleshooting

- **Planning Center:** if a load fails, the panel shows why: no internet, the token was rejected (run `npm run pco-setup` again), or no access to that service type.

- **Play starts from Live's insert marker**, like the spacebar in Live, not from wherever you last stopped. Restart, Back, picking a song while stopped, and the automatic setup of the next song all move the insert marker, so Play starts where the page shows.

- **After `git pull`, always restart the server** (Ctrl+C, then `npm start`). The page picks up changes straight away, but the server keeps running its old code until restarted. When the two don't match, the page shows a red line saying so.
- Problems talking to Live appear in the red line above the transport bar, and every button press is logged in the Terminal window running `npm start`.
- **`npm run probe`** checks what your Live set accepts, without the page. Stop `npm start` first, because they share a port. It confirms AbletonOSC is answering, then tries moving the playhead and jumping to the first locator, and prints ✓ or ✗ for each.

## Limits to know before a show

- It works with Arrangement View only. Session View clips aren't supported yet.
- If Global Quantization is longer than a section (say `4 Bars` on a 2-bar section), queued jumps land late. The page shows a warning when that happens.
- Locators should sit on bar lines. Quantized jumps snap to the bar grid counted from the start of the song, and tempo or time-signature changes inside the set aren't handled.
- **Stop at the end** stops about 80 ms before the next locator, so leave a little silence before each `END`. A song that plays into the next one is handled on the beat by Live, so it has no such gap.
- AbletonOSC is a community project, not an official Ableton product. Do a full run-through with your Live version before playing live.
