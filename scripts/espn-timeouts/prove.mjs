#!/usr/bin/env node
/**
 * Runs the real NFL, NBA, WNBA and NHL sync routes while ESPN hangs: at the start, halfway through the
 * schedule, and only on lines. In-memory store, no network, no writes. Time limits run 200x faster.
 *
 *   npm run test:espn
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';

const root = new URL('../../', import.meta.url), DAY = 86400_000, SPEED = 200;
const realTimeout = AbortSignal.timeout.bind(AbortSignal), realSetTimeout = globalThis.setTimeout;
let waited = 0;                                      // unscaled milliseconds spent waiting on ESPN
setInterval(() => {}, 1000);                         // AbortSignal timers alone do not keep Node running
AbortSignal.timeout = ms => Object.assign(realTimeout(Math.max(1, ms / SPEED)), { limit: ms });
globalThis.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, (ms ?? 0) / SPEED, ...rest);

// ---- ESPN stand-in: 8 teams, 4 games a day around today, some of them final
const now = Date.now(), ids = ['1', '2', '3', '4', '5', '6', '7', '8'];
let hang = () => false, calls = [];
const event = (day, i, sport) => {
  const at = new Date(Math.floor(now / DAY) * DAY + day * DAY + 3600_000 * (i + 1)), final = at.getTime() < now - 4 * 3600_000;
  const side = (homeAway, id, score) => ({ id, homeAway, score: String(final ? score : 0), team: { id, abbreviation: `T${id}`, displayName: `Team ${id}` } });
  return { id: `${sport}${at.toISOString().slice(0, 10)}-${i}`, date: at.toISOString(), season: { type: 2, year: 2027 }, week: { number: 5 },
    status: { type: { state: final ? 'post' : 'pre', name: final ? 'STATUS_FINAL' : 'STATUS_SCHEDULED' } },
    competitions: [{ id: 'c', competitors: [side('home', ids[i * 2], 30 + i), side('away', ids[i * 2 + 1], 20)] }] };
};
globalThis.fetch = async (url, init) => {
  const u = new URL(url); calls.push(u);
  if (hang(u)) {
    waited += init?.signal?.limit ?? Infinity;       // no limit would mean the sync waits until it is killed
    if (!init?.signal) throw new Error(`No time limit on ${url}`);
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  }
  const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const path = u.pathname;
  if (path.endsWith('/scoreboard')) {
    const d = u.searchParams.get('dates');
    const day = d ? Math.round((Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`) - Math.floor(now / DAY) * DAY) / DAY) : 0;
    const days = path.includes('/nfl/') ? [-1, 0, 1, 2] : [day];
    return json({ events: days.flatMap(x => [0, 1, 2, 3].map(i => event(x, i, path.split('/')[6]))) });
  }
  if (path.endsWith('/teams')) return json({ sports: [{ leagues: [{ teams: ids.map(id => ({ team: { id, displayName: `Team ${id}`, abbreviation: `T${id}` } })) }] }] });
  if (path.endsWith('/schedule')) return json({ events: [] });
  if (path.endsWith('/odds')) return json({ items: [{ spread: -3.5, overUnder: 44.5, homeTeamOdds: { moneyLine: -170 }, awayTeamOdds: { moneyLine: 150 } }] });
  return json({ children: [], injuries: [] });
};

// ---- in-memory Firestore and Blob, everything else is the production source
const store = globalThis.__store = {};
const stubs = {
  'next/server': 'export const NextResponse = { json: (body, init) => ({ body, status: init?.status ?? 200 }) };',
  '@vercel/blob': 'export const put = async (name, body) => { if (name.includes("prediction")) __store.blob = JSON.parse(body); return { url: "memory://" + name }; };',
  '@/services/firestore-admin-store': `const c = x => structuredClone(x), s = __store;
    export const getSportState = async () => c(s.state);
    export const setSportState = async (_, v) => { s.state = { ...s.state, ...c(v) }; };
    export const getDocsMap = async (_, n) => c(s.docs[n] ?? {});
    export const getDocsList = async (_, n) => Object.entries(c(s.docs[n] ?? {})).map(([id, d]) => ({ id, ...d }));
    export const deleteDoc = async () => {}; export const deleteDocsBatch = async () => {}; export const deleteFieldFromDocs = async () => {};
    export const saveDocsBatch = async (_, n, docs) => { for (const d of docs) (s.docs[n] ??= {})[d.id] = { ...s.docs[n]?.[d.id], ...JSON.parse(JSON.stringify(d.data)) }; };`,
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
const { resetEspnPause, espnFetch, EspnPausedError, MAX_TIMEOUTS_IN_A_ROW } = await import(new URL('src/lib/espn-fetch.ts', root));
const { clearScheduleCache } = await import(new URL('src/services/nba-rest-days.ts', root));

const quiet = { log: console.log, error: console.error, warn: console.warn };
async function run(GET, path) {
  resetEspnPause(); clearScheduleCache(); calls = []; waited = 0;
  console.log = console.error = console.warn = () => {};
  try { return await GET(new Request(`https://local/api/cron/${path}`)); } finally { Object.assign(console, quiet); }
}
const report = {};
for (const [sport, path] of [['nfl', 'blob-sync-simple'], ['nba', 'nba-sync'], ['wnba', 'wnba-sync'], ['nhl', 'nhl-sync']]) {
  const { GET } = await import(new URL(`src/app/api/cron/${path}/route.ts`, root));
  Object.assign(store, { state: { season: 2027, currentWeek: 5, processedGameIds: ['old'] }, docs: { teams: Object.fromEntries(ids.map(id => [id, { id, name: `Team ${id}`, abbreviation: `T${id}`, sport, eloRating: 1500, ppg: 24, ppgAllowed: 22 }])) }, blob: null });

  hang = () => false;
  let res = await run(GET, path);
  assert.equal(res.status, 200, `${sport} healthy: ${JSON.stringify(res.body).slice(0, 400)}`);
  assert(store.blob.games.length > 0 && store.state.lastBlobWriteAt, `${sport} publishes and records the time`);
  const good = store.blob, state = JSON.stringify(store.state), games = good.games.length;

  // ESPN hangs from the first call: give up well before Vercel's 300 seconds and leave the last board alone.
  hang = () => true;
  res = await run(GET, path);
  const start = waited / 1000;
  assert.equal(res.status, 500, sport); assert.equal(store.blob, good); assert.equal(JSON.stringify(store.state), state);
  assert(start <= 60, `${sport} waited ${start}s`);

  // Hangs partway through the days: a board with days missing must not replace the full one.
  if (sport !== 'nfl') {
    hang = u => u.pathname.endsWith('/scoreboard') && calls.filter(c => c.pathname.endsWith('/scoreboard')).length > 4;
    res = await run(GET, path);
    assert.equal(res.status, 500, sport); assert.equal(store.blob, good); assert(waited <= 60_000);
  }

  // Only the lines hang: every game stays on the board, with the line saved earlier.
  hang = u => u.hostname === 'sports.core.api.espn.com';
  res = await run(GET, path);
  assert.equal(res.status, 200, sport); assert.equal(store.blob.games.length, games);
  assert(waited <= 60_000, `${sport} waited ${waited / 1000}s on lines`);
  report[sport] = { games, secondsBeforeGivingUp: start, secondsWhenOnlyLinesHang: waited / 1000 };

  // A new season reads every past day. One it cannot read stops the run instead of leaving a hole in the ratings.
  if (sport !== 'nfl' && sport !== 'wnba') {
    store.state = { season: 2027, processedGameIds: [] }; store.blob = good;
    const dates = () => calls.filter(c => c.searchParams.get('dates')).length;
    hang = u => { if (u.searchParams.get('dates') && dates() > 20 && dates() <= 30) throw new Error('reset by peer'); return false; };
    res = await run(GET, path);
    assert.equal(res.status, 500, sport); assert.equal(store.blob, good); assert.deepEqual(store.state.processedGameIds, []);
  }
}

// The pause ends: after it, one good answer clears the count.
resetEspnPause(); hang = () => true;
const read = r => r.json();
for (let i = 0; i < MAX_TIMEOUTS_IN_A_ROW; i++) await assert.rejects(espnFetch('https://site.api.espn.com/x', read), { name: 'TimeoutError' });
await assert.rejects(espnFetch('https://site.api.espn.com/x', read), EspnPausedError);
hang = () => false;
const realNow = Date.now; Date.now = () => realNow() + 61_000;
assert(await espnFetch('https://site.api.espn.com/x', read)); Date.now = realNow;

console.log(JSON.stringify(report, null, 2));
console.log('PASS ESPN time limits');
process.exit(0);
