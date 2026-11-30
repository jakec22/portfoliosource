// Follows Planning Center Services LIVE for the active setlist's plan and puts
// what it finds into the bridge state, for display only. It never changes the
// transport or the queue, and it only ever reads from Planning Center (GET).
//
//   state.pcoLive = {
//     status: 'off' | 'waiting' | 'live' | 'not-live' | 'error',
//     current: { title, type, liveId } | null,   type: song | header | item | media
//     next:    { title, type, liveId } | null,   liveId: the matching app song, if any
//     error, checkedAt
//   }

const { suggestMatches } = require('./songs');

function createPcoLiveFollower({ client, bridge, every = 3000, itemsEvery = 60000 }) {
  let timer = null;
  let busy = false;
  let plan = null; // { key, items, fetchedAt }

  const set = (v) => bridge.setPcoLive({ ...v, checkedAt: Date.now() });

  // Plan items, refreshed now and then so edits in Planning Center show up.
  async function itemsFor(st, pl) {
    const key = `${st}/${pl}`;
    if (!plan || plan.key !== key || Date.now() - plan.fetchedAt > itemsEvery) {
      const { items } = await client.plan(st, pl);
      plan = { key, items, fetchedAt: Date.now() };
    }
    return plan.items;
  }

  function describe(items, id) {
    const it = id && items.find((x) => String(x.id) === String(id));
    if (!it) return null;
    let liveId = null;
    if (it.type === 'song') {
      const songs = bridge.state.songs.map((s) => ({ id: s.id, title: s.title }));
      const m = suggestMatches([it], songs, bridge.setlist.pcoLinks)[it.id];
      liveId = m ? m.liveId : null;
    }
    return { title: it.type === 'song' ? it.songTitle || it.title : it.title, type: it.type, liveId };
  }

  async function tick() {
    const s = bridge.state;
    if (!client || !s.pcoFollow || !s.plan) {
      if (s.pcoLive && s.pcoLive.status !== 'off') set({ status: 'off', current: null, next: null });
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const { serviceTypeId: st, planId: pl } = s.plan;
      const items = await itemsFor(st, pl);
      const { currentItemId, nextItemId } = await client.live(st, pl);
      if (!currentItemId) set({ status: 'not-live', current: null, next: null });
      else set({ status: 'live', current: describe(items, currentItemId), next: describe(items, nextItemId) });
    } catch (err) {
      // Keep the last position on screen; just say it couldn't be checked.
      set({ ...(s.pcoLive || {}), status: 'error', error: err.message });
    } finally {
      busy = false;
    }
  }

  return {
    start() { if (!timer) { timer = setInterval(tick, every); tick(); } },
    stop() { clearInterval(timer); timer = null; },
    tick,
  };
}

module.exports = { createPcoLiveFollower };
