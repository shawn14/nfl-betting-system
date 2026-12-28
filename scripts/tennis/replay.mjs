#!/usr/bin/env node
/**
 * Replays the forecast on past Kalshi matches: only results from earlier days are in the ratings.
 *
 *   node scripts/tennis/replay.mjs <tennis_moves.jsonl> <tennis_opponents.jsonl> [out.json]
 *
 * The two files are the Kalshi research desk's archive of settled Kalshi singles (June 2025 to October 2026)
 * with the last trade before the start. They are not in this repository.
 */
import fs from 'node:fs';
import { loadHistory } from './history.mjs';
import { SERIES } from '../../src/lib/tennis/kalshi.ts';
import { MIN_MATCHES, START, applyResult, normalizeName, playerFinder, winChance } from '../../src/lib/tennis/ratings.ts';

const [moves, opponents] = process.argv.slice(2, 4).map(f => fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)));
const opponent = new Map(opponents.map(r => [r.ticker, r.opponent])), day = iso => iso.slice(0, 10), seen = new Set();
const matches = moves.filter(r => r.start && ['yes', 'no'].includes(r.result) && opponent.has(r.ticker) && !seen.has(r.event) && seen.add(r.event))
  .map(r => ({ ...r, info: SERIES[r.ticker.split('-')[0]], b: opponent.get(r.ticker), aWon: r.result === 'yes',
    // The archive stores the favourite's price; turn it into the chance of the player this market is about.
    price: r.last_pre == null ? null : r.fav_won === (r.result === 'yes') ? r.last_pre : 1 - r.last_pre }))
  .sort((x, y) => x.start < y.start ? -1 : 1);

const history = await loadHistory(), book = { ratings: {}, ids: {} }, keys = new Map(), names = {};
for (const m of history) for (const [id, name] of [[m.a, m.aName], [m.b, m.bName]]) (names[`${m.gender}|${normalizeName(name)}`] ??= new Set()).add(id);
for (const [key, ids] of Object.entries(names)) if (ids.size === 1) { keys.set([...ids][0], key); book.ratings[key] = [0, 0]; }
const find = playerFinder(book), live = new Map(), key = (name, gender) => find(`${gender}|${name}`, name, gender);
// A match dated a day early in the history would leak its own result.
const pairs = new Map(), pairKey = (a, b) => [a, b].sort().join('/');
for (const m of history) { const k = pairKey(keys.get(m.a) ?? m.a, keys.get(m.b) ?? m.b); pairs.set(k, [...(pairs.get(k) ?? []), m.day]); }

const rows = []; let i = 0, unknown = 0, leaky = 0, thin = 0;
for (const m of matches) {
  for (; i < history.length && history[i].day < day(m.start); i++) {
    const h = history[i], a = keys.get(h.a) ?? h.a, b = keys.get(h.b) ?? h.b;
    const [ra, rb] = applyResult(live.get(a) ?? [START[h.level], 0], live.get(b) ?? [START[h.level], 0], h.aWon);
    live.set(a, ra); live.set(b, rb);
  }
  const [a, b] = [key(m.player, m.info.gender), key(m.b, m.info.gender)], ra = live.get(a), rb = live.get(b);
  const near = new Date(Date.parse(day(m.start)) - 5 * 86400_000).toISOString().slice(0, 10);
  if (!ra || !rb) { unknown++; continue; }
  if (pairs.get(pairKey(a, b))?.some(d => d < day(m.start) && d > near)) { leaky++; continue; }
  if (Math.min(ra[1], rb[1]) < MIN_MATCHES) { thin++; continue; }
  rows.push({ group: m.info.group, year: m.start.slice(0, 4), price: m.price, rating: winChance(ra[0], rb[0]), aWon: m.aWon });
}
const score = (list, p) => {
  let loss = 0, won = 0, picks = 0;
  for (const r of list) { const q = Math.min(0.99, Math.max(0.01, p(r))); loss -= Math.log(r.aWon ? q : 1 - q); if (q !== 0.5) { picks++; if (q > 0.5 === r.aWon) won++; } }
  return { winners: +(100 * won / picks).toFixed(1), logLoss: +(loss / list.length).toFixed(4) };
};
const priced = rows.filter(r => r.price !== null), unpriced = rows.filter(r => r.price === null);
const table = list => ({ matches: list.length, price: score(list, r => r.price), ratings: score(list, r => r.rating) });
const out = {
  kalshiMatches: matches.length, playerNotFound: unknown, possibleLeakDropped: leaky, tooFewMatches: thin,
  priced: { all: table(priced), ...Object.fromEntries(['ATP', 'WTA', 'Challenger', 'ITF'].map(g => [g, table(priced.filter(r => r.group === g))])) },
  noPrice: { all: { matches: unpriced.length, ratings: score(unpriced, r => r.rating) }, only2026: { matches: unpriced.filter(r => r.year === '2026').length, ratings: score(unpriced.filter(r => r.year === '2026'), r => r.rating) } },
  noPriceByConfidence: [0.5, 0.6, 0.7, 0.8, 0.9].map(lo => { const l = unpriced.map(r => r.rating >= 0.5 ? [r.rating, r.aWon] : [1 - r.rating, !r.aWon]).filter(([p]) => p >= lo && p < lo + 0.1); return { forecast: +(100 * l.reduce((s, x) => s + x[0], 0) / l.length).toFixed(1), won: +(100 * l.filter(x => x[1]).length / l.length).toFixed(1), matches: l.length }; }),
};
console.log(JSON.stringify(out, null, 1));
if (process.argv[4]) fs.writeFileSync(process.argv[4], JSON.stringify(out, null, 1) + '\n');
