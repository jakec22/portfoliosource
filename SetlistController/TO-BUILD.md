# To build

Status key: **[you]** = set up or check on the Mac / in Live / in Planning Center · **[code]** = code to write · **[check]** = confirm against the real thing and report back.

Anything marked ✗ by `npm run probe`, or any message in the red line above the transport bar, is worth sending over.

---

## 1. Pad tracks in Ableton

The app already launches pads. This is the Live-side build.

- [ ] **[you]** Add a MIDI or audio track named exactly **`Pads`**. Keep it empty in the arrangement.
- [ ] **[you]** Add 12 Session clips, one per key, named by the key: `C`, `C#` (or `Db`), `D`, `D#` (or `Eb`), `E`, `F`, `F#` (or `Gb`), `G`, `G#` (or `Ab`), `A`, `A#` (or `Bb`), `B`. Names like `Eb Pad` also work.
  - Loop on.
  - Audio pads: **warp off**, so tempo changes don't stretch them.
  - Launch quantization 1 bar, so key changes land on a bar line.
  - Optional: clip fade or envelope for a smooth key change.
- [ ] **[you]** Route the Pads track to front of house, and to in-ears if wanted.
- [ ] **[check]** `npm run probe` shows `Pads clips: C, C#, …` with all 12 keys. The gear menu shows **✓ Pads track** with the keys.
- [ ] **[check]** Starting, stopping, and moving from one pad song to another all sound clean. Send any clicks or pops at the start or end; they may need clip fades or a different launch setting.

## 2. Click track and the click & pad flow

- [ ] **[you]** Add a locator named **`Click & Pad`** in empty arrangement space after your last song.
- [x] **[you]** Click track: a track named **`Click`**, routed to in-ears. It can be the Click track your stems already use.
  - One-bar looped Session clips named by meter: `4/4`, `3/4`, `6/8`, `12/8` … Add every meter you play.
  - MIDI clips with your click sounds (accent on beat 1, plus the 6/8 or 12/8 accents you like) follow tempo automatically.
  - Audio click clips need warp on.
- [ ] **[check]** `npm run probe`:
  - Click track found, with its meter clips
  - "Click & Pad" locator found
  - metronome on/off works
- [ ] **[check]** Play a click & pad song from stopped:
  - [ ] tempo and time signature change in Live
  - [ ] click and pad start **together**. If the click or pad comes in a bar late, report it and I'll change how the clips are launched.
  - [ ] Live's metronome stays off (unless there's no click clip for that meter)
- [ ] **[check]** After a Live song has played and stopped, start a click & pad song: no blip of the song, only click and pad. The app mutes the other tracks while it moves Live to Click & Pad. Afterwards, check that every track you hadn't muted is unmuted.
- [ ] **[check]** Next to another click & pad song while playing: the tempo changes, and the new click and pad come in on the next bar.
- [ ] **[check]** Stop, and Next into a Live song:
  - [ ] the click and pad clips stop
  - [ ] the Click track plays its arrangement stems again in the next Live song. This uses `back_to_arranger`, which isn't confirmed yet.
  - [ ] Live's tempo and time signature return to how they were
  - [ ] a song with **tempo automation** follows its own tempo again. This uses `re_enable_automation`, which isn't confirmed. If the song stays at the click & pad tempo, report it.
- [ ] **[check]** A Live song set to "Play into next song", followed by a click & pad song: Live stops at the song's END and the click & pad song starts.
- [ ] **[check]** Pressing Stop in Live itself during a click & pad song puts everything back.
- [ ] **[code]** If anything above fails, the fix goes here.

**AbletonOSC commands this relies on that couldn't be tested here:**
- `/live/track/get/clips/name` (reply format)
- `/live/clip_slot/fire` (and whether it starts the transport when stopped)
- `/live/track/stop_all_clips`
- `/live/song/set/back_to_arranger`
- `/live/song/re_enable_automation`
- `/live/song/set/metronome`

## 3. Confirm the Planning Center import

- [ ] **[you]** `npm run pco-setup` with a Personal Access Token. It should list your service types and save `pco.json`.
- [ ] **[check]** Load from Planning Center:
  - [ ] all service types listed
  - [ ] upcoming plans and the last few past ones, for each service type
  - [ ] plan items in the right order, including headers and non-song items
  - [ ] keys and item notes come through
  - [ ] arrangement **BPM and meter** come through (shown when choosing "New click & pad song")
- [ ] **[check]** Song matching:
  - [ ] titles match your Live songs
  - [ ] a hand-picked match is remembered for next week's plan
  - [ ] "New click & pad song" creates one with the plan's key, BPM and meter
- [ ] **[check]** The setlist that's created:
  - [ ] songs in plan order, other Live songs skipped
  - [ ] missing songs listed in the orange line under the setlist name
  - [ ] key and notes on stage
- [ ] **[check]** Change the plan in Planning Center → **Update from Planning Center** rebuilds the setlist and keeps its must-end-by time.
- [ ] **[code]** Fixes for anything your account returns differently from the sample data.

## 4. PCO Live → web app (read-only, display only)

Decided: PCO Live **only displays**. It never advances, queues or stops anything. Transitions between songs come from each song's end setting (section 5).

- [x] **[code]** Read the plan's LIVE position (current and next item) every 3 seconds, GET only.
- [x] **[code]** Strip under the top bar: the current item (song, break or section) and what's next. The matching setlist row is marked "PCO Live".
- [x] **[code]** "Follow PCO Live" on/off switch in the gear menu. When Planning Center can't be reached, the strip keeps the last position and says so.
- [x] **[code]** Tests: breaks and songs, matching, not live yet, errors, no effect on a playing or stopped song, GET-only.
- [ ] **[check]** With a real plan: start Services LIVE in Planning Center and step through it. The strip should follow within about 3 seconds. The LIVE endpoint path comes from community projects, so if the strip says "Can't check Planning Center", send the message.
- [ ] **[check]** When PCO Live is on a song, the right setlist row is marked. On breaks, only the strip at the top changes.

## 5. Transitions between songs

- [x] **[code]** Per-song end setting: **Stop at the end** (full stop, press Play), **Play into next song** (straight in, on the downbeat), or **Break, then next song** (a countdown of N seconds, then the next song starts by itself).
- [x] **[code]** Countdown on stage and in the transport chip. Stop or the chip cancels it; Play starts the next song straight away. Works into click & pad songs too.
- [ ] **[check]** In Live: a break between two songs starts the next song cleanly after the countdown, and Stop during the countdown keeps everything stopped.

## 6. Mixer

- [x] **[code]** Mixer tab: a strip per Live track with pan, mute, solo, a volume fader (0 dB mark, double-tap to reset) and the name in the track's Live colour. Includes Lock and Clear solo.
- [ ] **[check]** `npm run probe` shows the mixer line for track 1 (volume, pan, mute, solo).
- [ ] **[check]** In Live: moving a fader, pan, mute or solo in the app moves it in Live, and moving it in Live shows in the app within about a second.
- [ ] **[check]** With your real track count (stems, groups, returns): the strips are in the right order and labelled correctly. Group tracks appear as their own strip; return tracks and the master aren't included yet.
- [x] **[code]** Level meters beside each fader (sage / amber / red, peak hold), read about 10 times a second while the Mixer is open.
- [ ] **[check]** With Live playing: meters move with the music, drop to zero when a track is muted, and don't make Live sluggish with your full track count. Report it if Live's interface stutters while the Mixer is open.
- [x] **[code]** Master strip (pan, fader, meter), pinned at the right edge. It needs the AbletonOSC add-on.
- [ ] **[you]** Run `npm run patch-abletonosc` on the Mac, restart Live, then `npm run probe`. It should say "Master track: volume …".
- [ ] **[check]** The master fader and pan move Live's master, and its meter follows the output.
- [x] **[code]** Only this song's tracks: the mixer shows the selected song's tracks (All tracks to see every one), and Live mutes tracks that neither this song nor the next one uses.
- [ ] **[check]** `npm run probe` shows "Arrangement clips: …" for track 1. If it says your AbletonOSC can't report them, update AbletonOSC.
- [ ] **[check]** For each song, the mixer shows the right tracks. Any track missing that the song needs (a group, a live input, a track whose clip starts before the song's count-in) is a bug to report.
- [ ] **[check]** Play a song into the next one ("Play into next song"): the next song's tracks are unmuted before it starts, and nothing is cut at the change.
- [ ] **[check]** Quit the app with Ctrl-C: every track it muted is unmuted in Live. Check this before saving the set.
- [ ] **[code]** Next, if wanted: stereo (left/right) meters, return tracks, hiding tracks you don't mix (Click, Pads), and per-device mixes.

## 7. A Live set per service

- [x] **[code]** Master Live set path; "Create a Live set for this setlist" copies it into the master's project folder, named after the setlist; Open in Live, Show in Finder; each setlist remembers its set.
- [ ] **[you]** Build the master Live set: Pads track (12 key clips), Click track (meter clips), a `Click & Pad` locator after the last song, every channel named. Save it in its own Live project folder.
- [ ] **[you]** Paste its path in the setlist menu (Live set for this setlist).
- [ ] **[check]** Create a set for a setlist, Open in Live, and confirm the pads and click play: the samples are found from the copy.
- [ ] **[check]** After Live switches sets, the app reconnects and shows the new set's songs within a few seconds.

## 8. Voice cues

- [x] **[code]** One bar before each change: the section name, then the count for the rest of the bar, written as a MIDI clip on the Cues track and launched on Live's bar grid. Follows queues, loops and segues; silent into a count-in and when a song stops; on/off in the gear menu; `cues.json` note overrides.
- [ ] **[you]** In the master Live set, slice the static cue track into a Drum Rack on a MIDI track named `Cues` (right-click the clip → Slice to New MIDI Track). Put the words and counts on the notes in the README table, or write `cues.json`.
- [ ] **[check]** `npm run probe` shows "Cues track found".
- [ ] **[check]** In Live, after connecting: the Cues track has new clips **Setlist cue A/B** in empty slots, and no pad, click or other clip has changed length or loop.
- [ ] **[check]** In Live: cues land exactly one bar before each section. Queue a different section during the bar before a change and the cue changes to it. A loop repeats its own name.
- [ ] **[check]** AbletonOSC clip commands (`create_clip`, `add/notes`, `set/launch_quantization`) behave on your Live version. Report anything in the red line or Live's log.

---

## Already built (for reference)

- Setlist and Performance views, transport, jump modes, queue, loop, restart
- Songs from locator names (count-in aware), drag to reorder, multiple setlists, notes
- Beat flash, jump to song search, set timer and must-end-by
- Planning Center import (read-only), keys and notes
- Click & pad songs through Live (Click track or metronome, Pads track, Click & Pad locator)
- `npm run probe` and `npm test`
