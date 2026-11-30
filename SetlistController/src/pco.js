// Planning Center Services client. Read-only: it only sends GET requests.
// Auth: a Personal Access Token (app id + secret) sent as HTTP Basic.
// Responses are JSON:API; this turns them into small plain objects.
// `fetch` is passed in so tests and the demo can use sample data.

const BASE = 'https://api.planningcenteronline.com/services/v2';

function createPcoClient({ appId, secret, fetch = globalThis.fetch, base = BASE, userAgent = 'SetlistController (local stage controller)' }) {
  const pair = `${appId}:${secret}`;
  const auth = 'Basic ' + (typeof Buffer !== 'undefined' ? Buffer.from(pair).toString('base64') : btoa(pair));

  async function get(pathOrUrl) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : base + pathOrUrl;
    let res;
    try {
      // Read-only by design: only ever GET. Nothing is written to Services or
      // Services LIVE.
      res = await fetch(url, { method: 'GET', headers: { Authorization: auth, Accept: 'application/json', 'User-Agent': userAgent } });
    } catch (err) {
      throw new Error(`Can't reach Planning Center (${err.message}). Check the internet connection.`);
    }
    if (res.status === 401) throw new Error('Planning Center rejected the token. Run npm run pco-setup again.');
    if (res.status === 403) throw new Error("Your Planning Center account doesn't have access to this. Ask an admin for Services access.");
    if (res.status === 404) throw new Error('Planning Center says that plan or service type no longer exists.');
    if (res.status === 429) throw new Error('Planning Center is rate-limiting requests. Wait 20 seconds and try again.');
    if (!res.ok) throw new Error(`Planning Center error ${res.status}`);
    return res.json();
  }

  // Follows links.next so long lists come back whole (capped, to be safe).
  async function getAll(path) {
    const data = [];
    const included = [];
    let next = path;
    for (let page = 0; next && page < 10; page++) {
      const doc = await get(next);
      data.push(...(doc.data || []));
      included.push(...(doc.included || []));
      next = doc.links && doc.links.next;
    }
    return { data, included };
  }

  return {
    async serviceTypes() {
      const { data } = await getAll('/service_types?per_page=100');
      return data.map((d) => ({ id: d.id, name: d.attributes.name }));
    },

    // Upcoming plans first, then the three most recent past ones.
    async plans(serviceTypeId) {
      const st = encodeURIComponent(serviceTypeId);
      const [future, past] = await Promise.all([
        get(`/service_types/${st}/plans?filter=future&order=sort_date&per_page=12`),
        get(`/service_types/${st}/plans?filter=past&order=-sort_date&per_page=3`),
      ]);
      const plan = (d, when) => ({ id: d.id, serviceTypeId: String(serviceTypeId), title: d.attributes.title || '', dates: d.attributes.dates || '', sortDate: d.attributes.sort_date || '', when });
      return [...(future.data || []).map((d) => plan(d, 'upcoming')), ...(past.data || []).map((d) => plan(d, 'past'))];
    },

    // Where Services LIVE is in a plan: the current and next item ids (null when
    // LIVE hasn't started). Read-only: a GET, like everything else here.
    async live(serviceTypeId, planId) {
      const st = encodeURIComponent(serviceTypeId);
      const pl = encodeURIComponent(planId);
      const doc = await get(`/service_types/${st}/plans/${pl}/live?include=current_item_time,next_item_time`);
      const inc = new Map((doc.included || []).map((x) => [`${x.type}:${x.id}`, x]));
      const rel = (d, name) => d && d.relationships && d.relationships[name] && d.relationships[name].data;
      // An ItemTime points at its plan item.
      const itemOf = (name) => {
        const ref = rel(doc.data, name);
        if (!ref) return null;
        const t = inc.get(`${ref.type}:${ref.id}`);
        const item = rel(t, 'item');
        return item ? String(item.id) : t && t.attributes && t.attributes.item_id ? String(t.attributes.item_id) : null;
      };
      return { currentItemId: itemOf('current_item_time'), nextItemId: itemOf('next_item_time') };
    },

    async plan(serviceTypeId, planId) {
      const st = encodeURIComponent(serviceTypeId);
      const pl = encodeURIComponent(planId);
      const [planDoc, items] = await Promise.all([
        get(`/service_types/${st}/plans/${pl}`),
        getAll(`/service_types/${st}/plans/${pl}/items?include=song,key,arrangement&per_page=100`),
      ]);
      const inc = new Map(items.included.map((x) => [`${x.type}:${x.id}`, x]));
      const rel = (d, name) => d.relationships && d.relationships[name] && d.relationships[name].data;
      const p = planDoc.data;
      return {
        plan: { id: p.id, serviceTypeId: String(serviceTypeId), title: p.attributes.title || '', dates: p.attributes.dates || '' },
        items: items.data
          .slice()
          .sort((a, b) => (a.attributes.sequence || 0) - (b.attributes.sequence || 0))
          .map((d) => {
            const a = d.attributes;
            const song = rel(d, 'song') && inc.get(`Song:${rel(d, 'song').id}`);
            const key = rel(d, 'key') && inc.get(`Key:${rel(d, 'key').id}`);
            const arr = rel(d, 'arrangement') && inc.get(`Arrangement:${rel(d, 'arrangement').id}`);
            return {
              id: d.id,
              type: a.item_type === 'song' ? 'song' : a.item_type === 'header' ? 'header' : a.item_type === 'media' ? 'media' : 'item',
              title: a.title || '',
              songId: rel(d, 'song') ? rel(d, 'song').id : null,
              songTitle: song ? song.attributes.title : null,
              key: a.key_name || (key && (key.attributes.starting_key || key.attributes.name)) || '',
              length: a.length || 0,
              notes: a.description || '',
              bpm: (arr && Number(arr.attributes.bpm)) || null,
              meter: (arr && arr.attributes.meter) || null,
            };
          }),
      };
    },
  };
}

module.exports = { createPcoClient, BASE };
