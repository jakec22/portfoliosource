// Sample Planning Center data in the API's JSON:API shape, served by a fake
// fetch. Used by the tests, the demo and `PCO_FAKE=1 npm start`.
// Song names are made up and match the demo Live set, except "Morning Tide",
// which is deliberately missing from Live, and "Low Orbit (Acoustic)", which
// only matches after ignoring the bracket.

const BASE = 'https://api.planningcenteronline.com/services/v2';

const serviceTypes = [
  { type: 'ServiceType', id: '101', attributes: { name: 'Sunday Morning' } },
  { type: 'ServiceType', id: '102', attributes: { name: 'Youth Night' } },
];

const plans = {
  101: {
    future: [
      { type: 'Plan', id: '9001', attributes: { title: 'Light in the Harbor', dates: 'December 6, 2026', sort_date: '2026-12-06T10:00:00Z' } },
      { type: 'Plan', id: '9002', attributes: { title: '', dates: 'December 13, 2026', sort_date: '2026-12-13T10:00:00Z' } },
    ],
    past: [{ type: 'Plan', id: '8999', attributes: { title: 'Thanksgiving', dates: 'November 29, 2026', sort_date: '2026-11-29T10:00:00Z' } }],
  },
  102: { future: [{ type: 'Plan', id: '9101', attributes: { title: 'Youth Kickoff', dates: 'December 4, 2026', sort_date: '2026-12-04T19:00:00Z' } }], past: [] },
};

const song = (id, title) => ({ type: 'Song', id, attributes: { title } });
const key = (id, k) => ({ type: 'Key', id, attributes: { name: 'Default', starting_key: k } });
const arrangement = (id, bpm, meter) => ({ type: 'Arrangement', id, attributes: { name: 'Default', bpm, meter } });
const item = (id, sequence, item_type, title, extra = {}, rel = {}) => ({
  type: 'Item', id,
  attributes: { title, item_type, sequence, length: extra.length || 0, key_name: extra.key_name || null, description: extra.description || null },
  relationships: {
    song: { data: rel.song ? { type: 'Song', id: rel.song } : null },
    key: { data: rel.key ? { type: 'Key', id: rel.key } : null },
    arrangement: { data: rel.arrangement ? { type: 'Arrangement', id: rel.arrangement } : null },
  },
});

const items = {
  9001: {
    data: [
      item('1', 1, 'header', 'Pre-Service'),
      item('2', 2, 'item', 'Welcome', { length: 120 }),
      item('3', 3, 'song', 'Glass Harbor', { length: 300, key_name: 'G', description: 'Acoustic start, full band at verse 2' }, { song: '5001', key: '8001' }),
      item('4', 4, 'song', 'Paper Lanterns', { length: 270 }, { song: '5003', key: '8003' }),
      item('5', 5, 'item', 'Announcements', { length: 240 }),
      item('6', 6, 'song', 'Morning Tide', { length: 280, key_name: 'D' }, { song: '5009', arrangement: '7009' }),
      item('7', 7, 'song', 'Low Orbit (Acoustic)', { length: 330, key_name: 'Bb' }, { song: '5002' }),
      item('8', 8, 'header', 'Message'),
      item('9', 9, 'item', 'Sermon', { length: 1800 }),
    ],
    included: [song('5001', 'Glass Harbor'), song('5003', 'Paper Lanterns'), song('5009', 'Morning Tide'), song('5002', 'Low Orbit (Acoustic)'), key('8001', 'G'), key('8003', 'E'), arrangement('7009', 68, '6/8')],
  },
  9002: { data: [item('20', 1, 'song', 'Low Orbit', { key_name: 'A' }, { song: '5002' })], included: [song('5002', 'Low Orbit')] },
  8999: { data: [item('30', 1, 'song', 'Glass Harbor', {}, { song: '5001' })], included: [song('5001', 'Glass Harbor')] },
  9101: { data: [item('40', 1, 'song', 'Paper Lanterns', {}, { song: '5003' })], included: [song('5003', 'Paper Lanterns')] },
};

// A fetch that answers like Planning Center. `calls` records requests for tests.
// liveIndex(): position of Services LIVE in plan 9001's items (-1 = not live).
// By default it steps through the plan every 15 seconds, for the demo.
function createSampleFetch({ calls = [], liveIndex } = {}) {
  const t0 = Date.now();
  const where = liveIndex || (() => Math.floor((Date.now() - t0) / 15000) % items[9001].data.length);
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  return async function fetch(url, opts = {}) {
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers || {} });
    const auth = (opts.headers || {}).Authorization || '';
    if (!auth.startsWith('Basic ')) return json(401, { errors: [{ title: 'Unauthorized' }] });
    const u = new URL(url);
    const path = u.pathname.replace('/services/v2', '');
    let m;
    if (path === '/service_types') return json(200, { data: serviceTypes, links: {} });
    if ((m = path.match(/^\/service_types\/(\d+)\/plans$/))) {
      const set = plans[m[1]];
      if (!set) return json(404, {});
      return json(200, { data: u.searchParams.get('filter') === 'past' ? set.past : set.future, links: {} });
    }
    if ((m = path.match(/^\/service_types\/(\d+)\/plans\/(\d+)$/))) {
      const all = Object.values(plans).flatMap((x) => [...x.future, ...x.past]);
      const p = all.find((x) => x.id === m[2]);
      return p ? json(200, { data: p }) : json(404, {});
    }
    if ((m = path.match(/^\/service_types\/(\d+)\/plans\/(\d+)\/live$/))) {
      const list = (items[m[2]] || { data: [] }).data;
      const i = m[2] === '9001' ? where() : -1;
      const time = (id, item) => item ? { type: 'ItemTime', id, attributes: {}, relationships: { item: { data: { type: 'Item', id: item.id } } } } : null;
      const cur = time('t1', i >= 0 ? list[i] : null);
      const nxt = time('t2', i >= 0 ? list[i + 1] : null);
      return json(200, {
        data: { type: 'Live', id: m[2], attributes: { title: '' }, relationships: { current_item_time: { data: cur ? { type: 'ItemTime', id: 't1' } : null }, next_item_time: { data: nxt ? { type: 'ItemTime', id: 't2' } : null } } },
        included: [cur, nxt].filter(Boolean),
      });
    }
    if ((m = path.match(/^\/service_types\/(\d+)\/plans\/(\d+)\/items$/))) {
      const doc = items[m[2]];
      if (!doc) return json(404, {});
      // Split into two pages to exercise links.next.
      const page = Number(u.searchParams.get('page') || 1);
      const half = Math.ceil(doc.data.length / 2);
      const data = page === 1 ? doc.data.slice(0, half) : doc.data.slice(half);
      const links = page === 1 && doc.data.length > half ? { next: `${BASE}${path}?include=song,key,arrangement&per_page=100&page=2` } : {};
      return json(200, { data, included: doc.included, links });
    }
    return json(404, {});
  };
}

module.exports = { createSampleFetch };
