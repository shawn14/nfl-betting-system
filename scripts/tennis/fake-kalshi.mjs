/**
 * Stands in for Kalshi, with the field names and values of real responses (captured October and November 2026).
 * `world` is what the exchange holds; the proof changes it between syncs.
 */
export const player = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export function match(event, [a, b], { start, status = 'not_started', gender = 'men', quotes = [], result = null, settled = null, ids = [1, 2], tournament = 'Test Open', type = 'singles', state = 'open' }) {
  const market = (name, i) => ({
    ticker: `${event}-${'AB'[i]}`, event_ticker: event, yes_sub_title: name, status: state === 'open' ? 'active' : 'finalized',
    yes_bid_dollars: (quotes[i]?.[0] ?? 0).toFixed(4), yes_ask_dollars: (quotes[i]?.[1] ?? 1).toFixed(4),
    result: result?.[i] ?? '', settlement_ts: settled, custom_strike: { tennis_competitor: player(ids[i]) },
  });
  return { event, state, markets: [market(a, 0), market(b, 1)], milestone: start && {
    type: `tennis_tournament_${type}`, title: `${a} vs ${b}`, start_date: start, primary_event_tickers: [event],
    details: { main_game_event_ticker: event, status, gender, round: 'Round Of 32', tournament_name: tournament },
  } };
}
export function answer(world, url) {
  const q = url.searchParams, path = url.pathname.replace('/trade-api/v2', '');
  const page = (key, rows) => { const at = Number(q.get('cursor') || 0), size = Math.min(world.pageSize ?? 1000, Number(q.get('limit'))); return { [key]: rows.slice(at, at + size), cursor: at + size < rows.length ? String(at + size) : '' }; };
  if (path === '/milestones') {
    if (world.failMilestones) return null;
    return page('milestones', world.matches.map(m => m.milestone).filter(m => m && m.type === q.get('type')));
  }
  const series = q.get('series_ticker');
  if (path !== '/markets' || world.failSeries?.includes(series)) return null;
  const rows = world.matches.filter(m => m.event.startsWith(series + '-') && m.state === q.get('status')).flatMap(m => m.markets);
  return page('markets', q.get('status') === 'settled' ? rows.filter(m => Date.parse(m.settlement_ts) >= Number(q.get('min_settled_ts')) * 1000) : rows);
}
