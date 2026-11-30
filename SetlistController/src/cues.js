// Voice cues played by Live from a MIDI track named "Cues" (a Drum Rack of
// spoken words). In the bar before each section change the bridge writes a
// one-bar clip — the section name on beat 1, then the count for the rest of the
// bar ("Chorus, 2, 3, 4") — and launches it with the clip's own 1-bar launch
// quantization, so Live starts it exactly one bar before the change.

// Drum Rack notes (C1 = 36). Override any of them with cues.json next to the code.
const DEFAULT_MAP = {
  Intro: 36, Verse: 37, 'Pre-Chorus': 38, Chorus: 39, Bridge: 40, Instrumental: 41,
  Interlude: 42, Tag: 43, Outro: 44, Turnaround: 45, Ending: 46, Breakdown: 47,
  Refrain: 48, Vamp: 49, Build: 50, Down: 51, 'All In': 52, Repeat: 53,
  'Last Time': 54, 'Key Change': 55, 'Post-Chorus': 56, Solo: 57,
  // Counts: "1" … "12"
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), 60 + i])),
};

const LEAD_IN = /^(count[\s-]*(in|off)?|click|pre[\s-]*roll|lead[\s-]*in|cue|metronome)$/i;
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z]+/g, '');

// "Verse 2" → Verse, "PRE CHORUS" → Pre-Chorus, "Count In" → null (no word),
// "Synth Riff" → null when there's no cue sample for it.
function cueWord(label, map = DEFAULT_MAP) {
  const text = String(label || '').trim();
  if (!text || LEAD_IN.test(text)) return null;
  const words = Object.keys(map).filter((k) => !/^\d+$/.test(k)).sort((a, b) => norm(b).length - norm(a).length);
  const n = norm(text.replace(/\d+/g, ' '));
  return words.find((w) => n === norm(w)) || words.find((w) => n.startsWith(norm(w))) || null;
}

// Notes for one cue bar: [{ pitch, start, duration }] in beats (quarter notes).
// Compound meters (6/8, 9/8, 12/8) count the dotted beats: 6/8 → "Chorus, 2".
function cueNotes(label, sigNum, sigDen, map = DEFAULT_MAP) {
  const compound = sigDen === 8 && sigNum % 3 === 0 && sigNum > 3;
  const unit = compound ? 1.5 : 4 / sigDen;
  const counts = compound ? sigNum / 3 : sigNum;
  const word = cueWord(label, map);
  const notes = [];
  for (let k = 0; k < counts; k++) {
    const pitch = k === 0 && word ? map[word] : map[String(k + 1)];
    if (pitch !== undefined) notes.push({ pitch, start: k * unit, duration: Math.min(unit, 1) * 0.9 });
  }
  return { word, notes, length: (sigNum * 4) / sigDen };
}

function mergeMap(override) {
  const out = { ...DEFAULT_MAP };
  for (const [k, v] of Object.entries(override || {})) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 127) out[k] = n;
  }
  return out;
}

const isLeadIn = (label) => LEAD_IN.test(String(label || '').trim());

module.exports = { DEFAULT_MAP, cueWord, cueNotes, mergeMap, isLeadIn };
