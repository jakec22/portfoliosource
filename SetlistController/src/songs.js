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

// ---- setlist document -------------------------------------------------------
// {
//   version: 2,
//   active: 'Main',                       name of the setlist in use
//   notes: { [songId]: 'Capo 2' },        stage notes, shared by every setlist
//   setlists: [{ name, targetEnd: '21:30' | null, songs: [{ id, skip, after }],
//                plan? }]                 set when imported from Planning Center
//   pcoLinks: { [pcoSongId]: liveSongId }  song matches you made by hand, reused
// }
// plan: { serviceTypeId, planId, title, dates,
//         dividers: [{ title, type, length, before }]   non-song items, shown above
//                                                       song `before` (null = at the end)
//         missing:  [{ title, before }]                 plan songs not in the Live set
//         info:     { [liveSongId]: { key, notes } } }  from the plan item
// Version 1 files ({ songs: [{ id, notes, skip, after }] }) are converted on load.

function normalizeDoc(doc) {
  if (doc && doc.version === 2 && Array.isArray(doc.setlists) && doc.setlists.length) {
    const out = { version: 2, active: doc.active, notes: { ...(doc.notes || {}) }, pcoLinks: { ...(doc.pcoLinks || {}) }, setlists: doc.setlists.map(cleanSetlist) };
    if (!out.setlists.some((x) => x.name === out.active)) out.active = out.setlists[0].name;
    return out;
  }
  const v1 = (doc && Array.isArray(doc.songs) && doc.songs) || [];
  const notes = {};
  for (const e of v1) if (e.notes) notes[e.id] = e.notes;
  return { version: 2, active: 'Main', notes, pcoLinks: {}, setlists: [cleanSetlist({ name: 'Main', songs: v1 })] };
}

const str = (v, max = 200) => (v === null || v === undefined ? '' : String(v)).slice(0, max);

function cleanSetlist(x) {
  const out = {
    name: String(x.name || 'Setlist').slice(0, 60),
    targetEnd: /^\d{2}:\d{2}$/.test(x.targetEnd || '') ? x.targetEnd : null,
    songs: (x.songs || []).filter((e) => e && typeof e.id === 'string').map((e) => ({ id: e.id, skip: !!e.skip, after: e.after === 'next' ? 'next' : 'stop' })),
  };
  const p = x.plan;
  if (p && typeof p === 'object') {
    const info = {};
    for (const [id, v] of Object.entries(p.info || {})) info[id] = { key: str(v && v.key, 20), notes: str(v && v.notes, 2000) };
    out.plan = {
      serviceTypeId: str(p.serviceTypeId, 40), planId: str(p.planId, 40), title: str(p.title), dates: str(p.dates),
      dividers: (p.dividers || []).map((d) => ({ title: str(d.title), type: str(d.type, 20), length: Number(d.length) || 0, before: typeof d.before === 'string' ? d.before : null })),
      missing: (p.missing || []).map((d) => ({ title: str(d.title), before: typeof d.before === 'string' ? d.before : null })),
      info,
    };
  }
  return out;
}

const activeSetlist = (doc) => doc.setlists.find((x) => x.name === doc.active) || doc.setlists[0];

// Songs from Live, in the active setlist's order, with their options and notes.
function orderSongs(songs, doc) {
  doc = normalizeDoc(doc);
  const list = activeSetlist(doc);
  const byId = new Map(songs.map((s) => [s.id, s]));
  const used = new Set();
  const out = [];
  const info = (list.plan && list.plan.info) || {};
  const withNotes = (s, e) => ({ ...s, ...DEFAULTS, ...e, id: s.id, notes: doc.notes[s.id] || '', key: (info[s.id] && info[s.id].key) || '', planNotes: (info[s.id] && info[s.id].notes) || '' });
  for (const e of list.songs) {
    const s = byId.get(e.id);
    if (!s || used.has(e.id)) continue;
    used.add(e.id);
    out.push(withNotes(s, { skip: e.skip, after: e.after }));
  }
  for (const s of songs) if (!used.has(s.id)) out.push(withNotes(s, {}));
  return out;
}

// Applies fn to the active setlist's entries (in play order) and returns a new
// document. Entries for songs currently missing from Live are kept, so they come
// back in place if a locator is renamed back.
function editSetlist(doc, ordered, fn) {
  doc = normalizeDoc(doc);
  const list = activeSetlist(doc);
  const ids = new Set(ordered.map((s) => s.id));
  const missing = list.songs.filter((e) => !ids.has(e.id));
  const entries = ordered.map((s) => ({ id: s.id, skip: s.skip, after: s.after }));
  fn(entries);
  return { ...doc, setlists: doc.setlists.map((x) => (x === list ? { ...x, songs: [...entries, ...missing] } : x)) };
}

// ---- Planning Center ---------------------------------------------------------

// "Way Maker", "waymaker" and "Way Maker (Live)" all compare equal.
const normTitle = (t) => String(t || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/^\s*the\s+/, '').replace(/[^a-z0-9]+/g, '');

// Best Live song for each plan song item: a link you made before, then the title.
function suggestMatches(items, liveSongs, links = {}) {
  const ids = new Set(liveSongs.map((s) => s.id));
  const byTitle = new Map();
  for (const s of liveSongs) if (!byTitle.has(normTitle(s.title))) byTitle.set(normTitle(s.title), s.id);
  const out = {};
  for (const it of items) {
    if (it.type !== 'song') continue;
    const linked = it.songId && links[it.songId];
    if (linked && ids.has(linked)) out[it.id] = { liveId: linked, how: 'linked' };
    else if (byTitle.has(normTitle(it.songTitle || it.title))) out[it.id] = { liveId: byTitle.get(normTitle(it.songTitle || it.title)), how: 'title' };
    else out[it.id] = { liveId: null, how: 'none' };
  }
  return out;
}

// Builds a setlist from a plan. picks: { [itemId]: liveSongId | null }.
// Plan songs come first in plan order; Live songs that aren't in the plan follow, skipped.
function setlistFromPlan(name, plan, items, picks, liveSongs) {
  const ids = new Set(liveSongs.map((s) => s.id));
  const songs = [];
  const used = new Set();
  const info = {};
  const pendingDividers = [];
  const pendingMissing = [];
  const dividers = [];
  const missing = [];
  const place = (before) => {
    for (const d of pendingDividers.splice(0)) dividers.push({ ...d, before });
    for (const m of pendingMissing.splice(0)) missing.push({ ...m, before });
  };
  for (const it of items) {
    if (it.type !== 'song') {
      pendingDividers.push({ title: it.title, type: it.type, length: it.length || 0 });
      continue;
    }
    const liveId = picks[it.id];
    if (!liveId || !ids.has(liveId) || used.has(liveId)) {
      pendingMissing.push({ title: (it.songTitle || it.title) + (liveId && used.has(liveId) ? ' (repeat)' : '') });
      continue;
    }
    place(liveId);
    used.add(liveId);
    songs.push({ id: liveId, skip: false, after: 'stop' });
    info[liveId] = { key: it.key || '', notes: it.notes || '' };
  }
  place(null);
  for (const s of liveSongs) if (!used.has(s.id)) songs.push({ id: s.id, skip: true, after: 'stop' });
  return cleanSetlist({ name, songs, plan: { serviceTypeId: plan.serviceTypeId, planId: plan.id, title: plan.title, dates: plan.dates, dividers, missing, info } });
}

module.exports = { parseSongs, orderSongs, editSetlist, normalizeDoc, activeSetlist, normTitle, suggestMatches, setlistFromPlan };
