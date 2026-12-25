#!/usr/bin/env node
/**
 * Runs the real college sync route against an in-memory store and an ESPN stand-in that replays real
 * finished games (data/market-history/cbb.json, 2025-26 season moved forward 364 days). No network, no writes.
 *
 *   npm run test:cbb
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { mock } from 'node:test';
import ts from 'typescript';

const NOW = Date.parse('2026-12-25T15:00:00Z'), SHIFT = 364 * 86400_000, DAY = 86400_000;
const root = new URL('../../', import.meta.url);
mock.timers.enable({ apis: ['Date'], now: NOW });

// ---- real games
const history = JSON.parse(fs.readFileSync(new URL('data/market-history/cbb.json', root), 'utf8'));
const games = Object.entries(history.games).flatMap(([id, [date, type, , homeId, awayId, , , hs, as]]) => {
  const d = String(date), at = Date.parse(d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T17:00:00Z` : d) + SHIFT;
  const close = history.prices[id]?.[2];
  return at >= Date.parse('2026-11-01') && at < NOW + 7 * DAY && type !== 1
    ? [{ id, at, homeId: String(homeId), awayId: String(awayId), hs, as, final: at < NOW - 3 * 3600_000, spread: close?.[2] ?? null, total: close?.[5] ?? null }] : [];
}).sort((a, b) => a.at - b.at);
const finals = games.filter(g => g.final), upcoming = games.filter(g => !g.final);
const count = new Map();
for (const g of finals) for (const t of [g.homeId, g.awayId]) count.set(t, (count.get(t) ?? 0) + 1);
const teams = [...count].filter(([, n]) => n >= 5).map(([id]) => id), isD1 = new Set(teams);
const rated = finals.filter(g => isD1.has(g.homeId) && isD1.has(g.awayId));
assert(rated.length > 1000 && teams.length > 340, `fixture: ${rated.length} games, ${teams.length} teams`);
// "Featured" stand-in for the old coverage: games between the 40 best-scoring-margin teams and anyone.
const margin = new Map();
for (const g of rated) { margin.set(g.homeId, (margin.get(g.homeId) ?? 0) + g.hs - g.as); margin.set(g.awayId, (margin.get(g.awayId) ?? 0) + g.as - g.hs); }
const top = new Set([...margin].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([id]) => id));
const featured = rated.filter(g => (top.has(g.homeId) || top.has(g.awayId)) && g.spread !== null && g.total !== null);

// ---- ESPN stand-in
let failDay = null, oddsDown = false; const calls = { odds: [], days: [], bare: 0 };
globalThis.fetch = async url => {
  const u = new URL(url), json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  if (u.pathname.endsWith('/scoreboard')) {
    if (u.searchParams.get('groups') !== '50' || u.searchParams.get('limit') !== '500') calls.bare++;
    const day = u.searchParams.get('dates') ?? '20261225'; calls.days.push(day);
    if (day === failDay) return new Response('<html>blocked</html>', { status: 403, headers: { 'content-type': 'text/html' } });
    return json({ events: games.filter(g => new Date(g.at).toISOString().slice(0, 10).replace(/-/g, '') === day).map(g => ({
      id: g.id, date: new Date(g.at).toISOString(), season: { type: 2, year: 2027 }, status: { type: { name: g.final ? 'STATUS_FINAL' : 'STATUS_SCHEDULED' } },
      competitions: [{ competitors: [{ homeAway: 'home', score: String(g.final ? g.hs : 0), team: { id: g.homeId } }, { homeAway: 'away', score: String(g.final ? g.as : 0), team: { id: g.awayId } }] }] })) });
  }
  if (u.pathname.endsWith('/teams')) return json({ sports: [{ leagues: [{ teams: teams.map(id => ({ team: { id, displayName: `Team ${id}`, abbreviation: `T${id}` } })) }] }] });
  if (u.pathname.endsWith('/standings')) return json({ children: [] });
  if (u.pathname.endsWith('/odds')) {
    const g = games.find(x => x.id === u.pathname.split('/').at(-2)); calls.odds.push(g);
    return oddsDown ? new Response('', { status: 503 }) : json({ items: g.spread === null ? [] : [{ spread: g.spread, overUnder: g.total }] });
  }
  throw new Error(`Unexpected request: ${url}`);
};

// ---- in-memory Firestore and Blob, everything else is the production source
const store = globalThis.__store = { state: null, docs: {}, blob: null, writes: {}, failTeams: false };
const stubs = {
  'next/server': 'export const NextResponse = { json: (body, init) => ({ body, status: init?.status ?? 200 }) };',
  '@vercel/blob': 'export const put = async (name, body) => { __store.blob = JSON.parse(body); return { url: "memory://" + name }; };',
  '@/services/firestore-admin-store': `const c = x => structuredClone(x), s = __store;
    export const getSportState = async () => c(s.state);
    export const setSportState = async (_, v) => { s.state = { ...s.state, ...c(v) }; };
    export const getDocsMap = async (_, n) => c(s.docs[n] ?? {});
    export const getDocsList = async (_, n) => Object.entries(c(s.docs[n] ?? {})).map(([id, d]) => ({ id, ...d }));
    export const saveDocsBatch = async (_, n, docs) => { if (n === 'teams' && s.failTeams) throw new Error('store down');
      s.writes[n] = docs.length; for (const d of docs) (s.docs[n] ??= {})[d.id] = { ...s.docs[n]?.[d.id], ...JSON.parse(JSON.stringify(d.data)) }; };`,
};
registerHooks({
  resolve(spec, ctx, next) {
    if (stubs[spec]) return { url: `stub:${spec}`, shortCircuit: true };
    const base = spec.startsWith('@/') ? new URL(`src/${spec.slice(2)}`, root) : spec.startsWith('.') && ctx.parentURL?.includes('/src/') ? new URL(spec, ctx.parentURL) : null;
    if (base) for (const ext of ['', '.ts', '/index.ts']) {
      const url = new URL(base.href + ext);
      if (fs.statSync(url, { throwIfNoEntry: false })?.isFile()) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith('stub:')) return { format: 'module', source: stubs[url.slice(5)], shortCircuit: true };
    if (!url.endsWith('.ts')) return next(url, ctx);
    const { outputText } = ts.transpileModule(fs.readFileSync(new URL(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: 'module', source: outputText, shortCircuit: true };
  },
});
const { GET } = await import(new URL('src/app/api/cron/cbb-sync/route.ts', root));
const { updateEloAfterGame } = await import(new URL('src/services/elo.ts', root));
const quiet = { log: console.log, error: console.error };
const sync = async () => {
  console.log = console.error = () => {}; calls.odds = []; calls.days = []; store.writes = {};
  try { return await GET(new Request('https://local/api/cron/cbb-sync')); } finally { Object.assign(console, quiet); }
};
const elo = list => { // independent replay, oldest first
  const r = new Map(teams.map(id => [id, 1500]));
  for (const g of list) {
    const { homeNewElo, awayNewElo } = updateEloAfterGame({ eloRating: r.get(g.homeId) }, { eloRating: r.get(g.awayId) }, g.hs, g.as);
    r.set(g.homeId, homeNewElo); r.set(g.awayId, awayNewElo);
  }
  return r;
};
const averages = list => {
  const t = new Map();
  const add = (id, f, a) => { const x = t.get(id) ?? [0, 0, 0]; t.set(id, [x[0] + 1, x[1] + f, x[2] + a]); };
  for (const g of list) { add(g.homeId, g.hs, g.as); add(g.awayId, g.as, g.hs); }
  return t;
};
const checkAverages = list => {
  const want = averages(list);
  for (const t of store.blob.teams) {
    const [n, f, a] = want.get(t.id);
    assert(Math.abs(t.ppg - f / n) < 1e-9 && Math.abs(t.ppgAllowed - a / n) < 1e-9, `averages of ${t.id}`);
    assert.equal(store.docs.teams[t.id].gamesCounted, n);
  }
};
const ratings = () => new Map(Object.values(store.docs.teams).map(t => [t.id, t.eloRating]));
const seed = () => {
  const old = elo(featured);
  store.state = { season: 2027, processedGameIds: featured.map(g => g.id) };
  store.docs = {
    teams: Object.fromEntries(teams.map(id => [id, { id, name: `Team ${id}`, abbreviation: `T${id}`, eloRating: old.get(id), ppg: 72, ppgAllowed: 72 }])),
    oddsLocks: Object.fromEntries(featured.map(g => [g.id, { vegasSpread: g.spread, vegasTotal: g.total, lockedAt: new Date(g.at).toISOString() }])),
    results: Object.fromEntries(featured.map(g => [g.id, { gameId: g.id, gameTime: new Date(g.at).toISOString(), homeTeamId: g.homeId, awayTeamId: g.awayId, homeTeam: `T${g.homeId}`, awayTeam: `T${g.awayId}`,
      actualHomeScore: g.hs, actualAwayScore: g.as, homeWinProb: 0.6, mlResult: 'win', atsResult: 'win', ouVegasResult: 'win', vegasSpread: g.spread, vegasTotal: g.total }])),
  };
  return old;
};
const corr = r => { // rating against season scoring margin per game
  const xs = teams.map(id => [r.get(id), (margin.get(id) ?? 0) / count.get(id)]), m = i => xs.reduce((s, x) => s + x[i], 0) / xs.length, [a, b] = [m(0), m(1)];
  return xs.reduce((s, x) => s + (x[0] - a) * (x[1] - b), 0) / Math.sqrt(xs.reduce((s, x) => s + (x[0] - a) ** 2, 0) * xs.reduce((s, x) => s + (x[1] - b) ** 2, 0));
};

// 1. A day that cannot be read postpones the rebuild; the normal sync still publishes.
const before = seed(); failDay = '20261118';
let res = await sync();
assert.equal(res.status, 200); assert.equal(store.state.ratingsCoverage, undefined);
assert(res.body.logs.some(l => l.includes('postponed') && l.includes('20261118')));
// 2. A save that dies halfway does not mark the rebuild as done.
seed(); failDay = null; store.failTeams = true;
res = await sync(); assert.equal(res.status, 500); assert.equal(store.state.ratingsCoverage, undefined); store.failTeams = false;
// 3. The rebuild: every Division I result, in order, from 1500. The graded record and stored lines do not move.
const oddsBefore = structuredClone(store.docs.oddsLocks);
res = await sync();
assert.equal(res.status, 200, JSON.stringify(res.body)); assert.equal(calls.bare, 0); assert.equal(store.state.ratingsCoverage, 'division-1+points');
checkAverages(rated);
const full = ratings(), expected = elo(rated);
assert.deepEqual([...full].sort(), [...expected].sort());
assert.equal(new Set(store.state.processedGameIds).size, rated.length);
assert.equal(Object.keys(store.docs.results).length, featured.length, 'games never published are not graded');
for (const [id, o] of Object.entries(oddsBefore)) assert.equal(store.docs.oddsLocks[id].vegasSpread, o.vegasSpread);
assert(calls.odds.length > 0 && calls.odds.every(g => !g.final), 'no line is requested after the start');
const priced = upcoming.filter(g => isD1.has(g.homeId) && isD1.has(g.awayId) && g.spread !== null && g.total !== null && g.at < NOW + 6 * DAY + 9 * 3600_000);
assert(store.blob.games.filter(g => g.game.status !== 'final').length >= priced.length * 0.95);
assert(store.blob.backtest.results.length === featured.length);
// 4. The next run repeats nothing, keeps every rating, and keeps games when the odds feed is down.
const shown = store.blob.games.length; oddsDown = true;
res = await sync();
assert.equal(res.status, 200); assert.deepEqual([...ratings()].sort(), [...expected].sort());
checkAverages(rated);
assert(calls.days.length < 20, 'no second full-season fetch'); assert.equal(store.blob.games.length, shown);
assert.equal(store.writes.results, 0, 'unchanged results are not rewritten');
oddsDown = false;
// 5. A published game that finishes is graded once and moves the ratings; a finished game without a line only moves them.
const [done] = upcoming.filter(g => isD1.has(g.homeId) && isD1.has(g.awayId) && g.spread !== null && g.total !== null);
done.final = true; mock.timers.setTime(done.at + 3 * 3600_000);
await sync(); await sync();
assert.equal(Object.keys(store.docs.results).length, featured.length + 1); assert.equal(store.blob.backtest.record.live.games, 1);
assert.deepEqual([...ratings()].sort(), [...elo([...rated, done])].sort()); checkAverages([...rated, done]);

const atStart = r => [...r.values()].filter(x => x === 1500).length;
console.log(JSON.stringify({ games: { featured: featured.length, all: rated.length }, teams: teams.length, teamsStillAt1500: { before: atStart(before), after: atStart(full) },
  correlationWithScoringMargin: { before: +corr(before).toFixed(3), after: +corr(full).toFixed(3) }, upcomingPublished: shown, blobKb: Math.round(JSON.stringify(store.blob).length / 1024) }, null, 2));
console.log('PASS college ratings');
