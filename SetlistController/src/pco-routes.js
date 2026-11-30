// Planning Center endpoints for the page, shared by the server and the demo.
//   GET  pco/status                    { configured }
//   GET  pco/service-types             [{ id, name }]
//   GET  pco/plans?st=ID               [{ id, title, dates, when }]
//   GET  pco/plan?st=ID&plan=ID        { plan, items, suggestions, liveSongs }
//   POST pco/import { st, plan, picks, name }   creates or replaces a setlist

const { suggestMatches } = require('./songs');

function createPcoRoutes({ client, bridge }) {
  const need = () => { if (!client) throw new Error('Planning Center isn’t set up yet. On the Mac, run: npm run pco-setup'); };
  // All Live songs in arrangement order, for the match pickers.
  // Click & pad songs come after them, so plan songs can match those too.
  const liveSongs = () => bridge.state.songs.slice()
    .sort((a, b) => (a.start === null ? Infinity : a.start) - (b.start === null ? Infinity : b.start))
    .map((s) => ({ id: s.id, title: s.title, kind: s.kind === 'pad' ? 'pad' : 'live' }));

  return async function handle(method, route, query = {}, body = {}) {
    if (method === 'GET' && route === 'status') return { configured: !!client };
    need();
    if (method === 'GET' && route === 'service-types') return client.serviceTypes();
    if (method === 'GET' && route === 'plans') return client.plans(query.st);
    if (method === 'GET' && route === 'plan') {
      const { plan, items } = await client.plan(query.st, query.plan);
      return { plan, items, suggestions: suggestMatches(items, liveSongs(), bridge.setlist.pcoLinks), liveSongs: liveSongs() };
    }
    if (method === 'POST' && route === 'import') {
      // Fetch the plan again so the setlist matches Planning Center right now.
      const { plan, items } = await client.plan(body.st, body.plan);
      bridge.importPlan({ plan, items, picks: body.picks || {}, name: body.name, liveSongs: liveSongs() });
      return { name: bridge.state.activeSetlist };
    }
    throw new Error(`Unknown Planning Center request: ${method} ${route}`);
  };
}

module.exports = { createPcoRoutes };
