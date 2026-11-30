// Songs come from locator names in Live's arrangement:
//   "Title: Section"       a section of song "Title" (a new title starts a new song)
//   "Section"              a section of the song above it (or its own song if none)
//   "END" or "Title: END"  where the song stops; not a section
// The setlist document ({ songs: [{ id, notes, skip, after }] }) sets the play
// order and per-song options. Songs Live has but the document doesn't are appended.

const DEFAULTS = { notes: '', skip: false, after: 'stop' }; // after: 'stop' | 'next'

// Annotates each section with { label, songId } and returns songs in arrangement order.
function parseSongs(sections) {
  const songs = [];
  const seen = {};
  let cur = null;
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const m = sec.name.match(/^(.+?)\s*:\s*(.*)$/);
    const title = m ? m[1].trim() : null;
    const label = (m ? m[2] : sec.name).trim();
    if (/^end$/i.test(label)) {
      sec.label = 'End';
      sec.songId = null;
      cur = null;
      continue;
    }
    if (!cur || (title && title !== cur.title)) {
      const t = title || label;
      seen[t] = (seen[t] || 0) + 1;
      cur = { id: seen[t] > 1 ? `${t} (${seen[t]})` : t, title: t, start: sec.start, end: sec.end, sections: [] };
      songs.push(cur);
    }
    cur.sections.push(i);
    cur.end = sec.end;
    sec.label = label || cur.title;
    sec.songId = cur.id;
  }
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
