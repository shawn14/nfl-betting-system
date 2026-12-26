// Loaded into the real `next start` process: a clock the test can move, and price sources it can change.
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

const read = () => { try { return JSON.parse(fs.readFileSync(process.env.EV_PROOF_STATE, 'utf8')); } catch { return { offset: 0, price: 101, hang: false }; } };
const realNow = Date.now.bind(Date), realPerf = performance.now.bind(performance), RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(realNow() + read().offset); }
  static now() { return realNow() + read().offset; }
  static parse = RealDate.parse;        // own copies: Next rebuilds Date from its own properties only
  static UTC = RealDate.UTC;
};
performance.now = () => realPerf() + read().offset;

const realFetch = globalThis.fetch;
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const EVENT = 'a'.repeat(32), STARTED = 'b'.repeat(32), FINISHED = 'c'.repeat(32);
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return realFetch(input, init);
  const { price, hang } = read(), at = Math.floor(Date.now() / 60_000) * 60_000,   // files change once a minute, not on every read
    iso = new Date(at).toISOString(), start = new Date(at + 86400_000).toISOString();
  fs.appendFileSync(process.env.EV_PROOF_STATE + '.calls', `${url.hostname}${url.pathname}\n`);
  if (url.pathname.endsWith('/odds-board/latest.json')) return json({ version: 'proof', updated: iso, sports: { nfl: { fetchedAt: iso, events: [{ id: 'g', sport: 'nfl', commence: start, home: 'Home', away: 'Away', markets: [{ id: 'm', flags: [{ label: 'Away ML', book: 'BoardBook', price, fairProb: 0.5, ev: 0.02 }] }] }] } } });
  if (url.pathname.endsWith('/odds-board/ledger.json')) return json({ updated: iso, entries: [] });
  if (url.pathname.endsWith('/odds-props/index.json')) return json({ snapshots: [
    { path: `odds-props/snap/${iso.slice(0, 10)}/${price}-${EVENT}.json.gz` },
    { path: `odds-props/snap/${iso.slice(0, 10)}/${price}-${STARTED}.json.gz` },
    { path: `odds-props/snap/2026-09-13/1700-${FINISHED}.json.gz` },
  ] });
  if (url.pathname.includes('/odds-props/snap/')) {
    const id = url.pathname.match(/([abc]{32})/)[1], upcoming = id === EVENT, player = { [EVENT]: 'Proof Player', [STARTED]: 'Started Player', [FINISHED]: 'Finished Player' }[id];
    const commence = upcoming ? start : new Date(at - (id === STARTED ? 3600_000 : 90 * 86400_000)).toISOString();
    const book = (key, over, under) => ({ key, title: key, markets: [{ key: 'player_pass_yds', outcomes: [{ name: 'Over', description: player, price: over, point: 200.5 }, { name: 'Under', description: player, price: under, point: 200.5 }] }] });
    const data = { id, commence_time: commence, home_team: 'Home', away_team: 'Away', bookmakers: [...['a', 'b', 'c', 'd', 'e'].map(k => book(k, -110, -110)), book('propbook', price + 30, -200)] };
    return new Response(gzipSync(JSON.stringify({ ts: iso, event: { id, commence_time: commence, home_team: 'Home', away_team: 'Away' }, data })));
  }
  if (url.pathname.endsWith('/kalshi-props/latest.json.gz')) {
    const row = (player, bid) => ['T-' + player, 'E', 'KXNFLPASSYDS', `${player}: 201+`, 200.5, bid, bid + 0.01];
    // The live price of the started and finished games is far from their old lines: a false edge if they are compared.
    return new Response(gzipSync(JSON.stringify({ ts: iso, cols: ['ticker', 'event', 'series', 'subtitle', 'strike', 'yes_bid', 'yes_ask'], rows: [row('Proof Player', price / 250), row('Started Player', 0.95), row('Finished Player', 0.95)] })));
  }
  if (url.pathname.endsWith('-prediction-data.json') || url.pathname.endsWith('/prediction-matrix-data.json')) {
    const tally = { wins: price, losses: 1, winPct: 99, logLoss: 0.5 }, h = { games: price + 1, since: null, current: tally, previous: tally };
    const team = (name, abbreviation) => ({ id: name, name, abbreviation, eloRating: price * 10 });
    return json({ generated: iso, teams: [team('Home', 'HOM'), team('Away', 'AWY')], backtest: { record: { version: 'v2', live: h, replay: h } },
      games: [{ game: { id: '1', gameTime: start, status: 'scheduled', homeTeam: team('Home', 'HOM'), awayTeam: team('Away', 'AWY') },
        prediction: { gameId: '1', homeWinProbability: 0.5, predictedHomeScore: 22, predictedAwayScore: 22, predictedSpread: 0, predictedTotal: price, previousTotal: 44, vegasSpread: -3, vegasTotal: price } }] });
  }
  if (url.hostname === 'sports.core.api.espn.com') {
    if (hang) return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason)));
    const side = american => ({ current: { moneyLine: { american } } });
    return json({ items: [{ provider: { name: 'EspnBook' }, homeTeamOdds: side(String(-price - 40)), awayTeamOdds: side(String(price + 60)) }] });
  }
  return new Response('not found', { status: 404 });
};
