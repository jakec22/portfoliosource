// Songs come from locator names in Live's arrangement:
//   "Title: Section"       a section of song "Title". The song's name always comes
//                          from the first locator that has a "Title:" prefix.
//   "Count In", "Click"…   a lead-in. Belongs to the next titled song and is where
//                          that song starts, so a count-in never names the song.
//   "Section"              any other plain name: a section of the song above it.
//                          After an END (or at the very start) plain locators wait
//                          for the next titled locator and join that song.
//   "END" or "Title: END"  where the song stops; not a section.
// A run of plain locators that never reaches a titled one is its own song, named
// after its first locator that isn't a lead-in.
// The setlist document ({ songs: [{ id, notes, skip, after }] }) sets the play
// order and per-song options. Songs Live has but the document doesn't are appended.

const DEFAULTS = { notes: '', skip: false, after: 'stop' }; // after: 'stop' | 'next'
const LEAD_IN = /^(count[\s-]*(in|off)?|click|pre[\s-]*roll|lead[\s-]*in|cue|metronome|intro click)$/i;

// Annotates each section with { label, songId } and returns songs in arrangement order.
function parseSongs(sections) {
  const songs = [];
  const seen = {};
  let cur = null; // the titled song locators currently belong to
  let pending = []; // plain locators waiting for the next titled one

  const add = (i) => {
    cur.sections.push(i);
    cur.end = sections[i].end;
    sections[i].songId = cur.id;
  };
  const open = (title, idxs) => {
    seen[title] = (seen[title] || 0) + 1;
    cur = { id: seen[title] > 1 ? `${title} (${seen[title]})` : title, title, start: sections[idxs[0]].start, end: 0, sections: [] };
    songs.push(cur);
    idxs.forEach(add);
  };
  // Plain locators that never met a title become a song of their own.
  // Leftovers before an END stay with the open song.
  const flush = () => {
    if (!pending.length) return;
    if (cur) { pending.forEach(add); pending = []; return; }
    const named = pending.find((i) => !LEAD_IN.test(sections[i].label));
    open(sections[named === undefined ? pending[0] : named].label, pending);
    pending = [];
  };

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const m = sec.name.match(/^(.+?)\s*:\s*(.*)$/);
    const title = m ? m[1].trim() : null;
    const label = (m ? m[2] : sec.name).trim();
    sec.songId = null;
    if (/^end$/i.test(label)) {
      sec.label = 'End';
      flush();
      cur = null;
      continue;
    }
    sec.label = label || title;
    if (title) {
      if (cur && cur.title === title) { pending.forEach(add); add(i); }
      else open(title, [...pending, i]);
      pending = [];
    } else if (cur && !pending.length && !LEAD_IN.test(label)) {
      add(i);
    } else {
      pending.push(i);
    }
  }
  flush();
  return songs;
}

function orderSongs(songs, doc) {
  const byId = new Map(songs.map((s) => [s.id, s]));
  const used = new Set();
  const out = [];
  for (const e of (doc && doc.songs) || []) {
    const s = byId.get(e.id);
    if (!s || used.has(e.id)) continue;
    used.add(e.id);
    out.push({ ...s, notes: e.notes || '', skip: !!e.skip, after: e.after === 'next' ? 'next' : 'stop' });
  }
  for (const s of songs) if (!used.has(s.id)) out.push({ ...s, ...DEFAULTS });
  return out;
}

// Applies fn to the setlist entries (in play order) and returns a new document.
// Entries for songs that are currently missing from Live are kept, so their
// notes survive a renamed or deleted locator.
function editSetlist(doc, ordered, fn) {
  const ids = new Set(ordered.map((s) => s.id));
  const missing = ((doc && doc.songs) || []).filter((e) => !ids.has(e.id));
  const entries = ordered.map((s) => ({ id: s.id, notes: s.notes, skip: s.skip, after: s.after }));
  fn(entries);
  return { ...(doc || {}), songs: [...entries, ...missing] };
}

module.exports = { parseSongs, orderSongs, editSetlist };
