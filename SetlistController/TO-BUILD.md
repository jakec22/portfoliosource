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
- [ ] **[you]** Click track: a track named **`Click`**, routed to in-ears. It can be the Click track your stems already use.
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
  - [ ] dividers in the right places
  - [ ] missing songs shown in orange
  - [ ] key and notes on stage
- [ ] **[check]** Change the plan in Planning Center → **Update from Planning Center** rebuilds the setlist and keeps its must-end-by time.
- [ ] **[code]** Fixes for anything your account returns differently from the sample data.

## 4. PCO Live → web app (read-only). Not built yet.

The goal: when someone advances **Services LIVE** in Planning Center, the web app follows. It only ever **reads** from Planning Center and never writes to Services or Services LIVE.

- [ ] **[code]** Read the plan's LIVE position (current item) with GET requests only, about every 2–3 seconds. Planning Center allows about 100 requests per 20 seconds.
- [ ] **[code]** Show the current PCO Live item in the app, for example "PCO Live: Announcements", with the matching row highlighted in the setlist.
- [ ] **[code]** When PCO Live moves to a **song** item, act on the matching song according to a setting in the gear menu:
  - **Off**
  - **Show only:** highlight, no transport change
  - **Get ready when stopped** (suggested default)
  - **Queue (follows jump mode):** also while playing
- [ ] **[code]** Guard rails:
  - never interrupt a song that's playing unless "Queue" is chosen
  - ignore PCO Live stepping backwards
  - show clearly when following is on
  - keep working normally if Planning Center can't be reached
- [ ] **[code]** Tests against a fake PCO Live (sample data that changes over time), plus a read-only check that every request is a GET.
- [ ] **[check]** On your account: the LIVE endpoint and its response match what the community projects describe. They disagree on the exact path, so this needs a real check.
- [ ] **[you]** Decide which behaviour you want while a song is playing: show only, or queue.

---

## Already built (for reference)

- Setlist and Performance views, transport, jump modes, queue, loop, restart
- Songs from locator names (count-in aware), drag to reorder, multiple setlists, notes
- Beat flash, jump to song search, set timer and must-end-by
- Planning Center import (read-only), dividers, keys and notes
- Click & pad songs through Live (Click track or metronome, Pads track, Click & Pad locator)
- `npm run probe` and `npm test`
