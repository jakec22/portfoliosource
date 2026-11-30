// Adds master-track support to your installed AbletonOSC (a small, reversible edit).
//
// AbletonOSC addresses tracks by number only, and the master track isn't one of
// them. This lets "master" stand for Live's master track in every
// /live/track/... address, so the Mixer can show the master strip.
//
//   npm run patch-abletonosc                 uses the usual Remote Scripts folder
//   npm run patch-abletonosc -- /path/to/AbletonOSC
//   npm run patch-abletonosc -- --undo       puts the original file back
//
// It keeps track.py.orig as a backup, does nothing if already patched, and
// changes nothing if your AbletonOSC version looks different. Restart Live
// afterwards. Re-run it after updating AbletonOSC. (AbletonOSC is MIT licensed.)

const fs = require('fs');
const os = require('os');
const path = require('path');

const MARK = '# SetlistController: "master" = the master track';

const BEFORE = `                if params[0] == "*":
                    track_indices = list(range(len(self.song.tracks)))
                else:
                    track_indices = [int(params[0])]

                for track_index in track_indices:
                    track = self.song.tracks[track_index]`;

const AFTER = `                if params[0] == "*":
                    track_indices = list(range(len(self.song.tracks)))
                elif params[0] == "master":  ${MARK}
                    track_indices = ["master"]
                else:
                    track_indices = [int(params[0])]

                for track_index in track_indices:
                    track = self.song.master_track if track_index == "master" else self.song.tracks[track_index]`;

function findFolder(arg) {
  if (arg) return path.resolve(arg);
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Music', 'Ableton', 'User Library', 'Remote Scripts', 'AbletonOSC'),
    path.join(home, 'Documents', 'Ableton', 'User Library', 'Remote Scripts', 'AbletonOSC'),
  ];
  return candidates.find((c) => fs.existsSync(c)) || candidates[0];
}

function patch(folder, { undo = false, log = console.log } = {}) {
  const file = path.join(folder, 'abletonosc', 'track.py');
  const backup = `${file}.orig`;
  if (!fs.existsSync(file)) {
    log(`✗ Couldn't find ${file}\n  Pass the AbletonOSC folder: npm run patch-abletonosc -- "/path/to/AbletonOSC"`);
    return 'missing';
  }
  const src = fs.readFileSync(file, 'utf8');
  if (undo) {
    if (fs.existsSync(backup)) { fs.copyFileSync(backup, file); log('✓ Original track.py restored. Restart Live.'); return 'undone'; }
    if (src.includes(MARK)) { fs.writeFileSync(file, src.replace(AFTER, BEFORE)); log('✓ Patch removed. Restart Live.'); return 'undone'; }
    log('Nothing to undo: track.py isn\'t patched.');
    return 'clean';
  }
  if (src.includes(MARK)) { log('✓ Already patched: the master track is available. (Restart Live if you just installed it.)'); return 'already'; }
  if (!src.includes(BEFORE)) {
    log('✗ This AbletonOSC version looks different from the one this patch was written for, so nothing was changed.\n  The Mixer still works; only the master strip is unavailable. Send this message and your AbletonOSC version.');
    return 'unknown';
  }
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  fs.writeFileSync(file, src.replace(BEFORE, AFTER));
  log(`✓ Patched ${file}\n  Backup: ${backup}\n  Restart Live (or switch the AbletonOSC control surface off and on) to load it.`);
  return 'patched';
}

module.exports = { patch, BEFORE, AFTER, MARK };

if (require.main === module) {
  const args = process.argv.slice(2);
  const undo = args.includes('--undo');
  const folder = findFolder(args.find((a) => !a.startsWith('--')));
  console.log(`AbletonOSC folder: ${folder}`);
  const r = patch(folder, { undo });
  process.exit(['missing', 'unknown'].includes(r) ? 1 : 0);
}
