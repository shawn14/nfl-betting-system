#!/usr/bin/env node
/** Builds src/data/tennis-ratings.json, the starting ratings. `node scripts/tennis/seed.mjs <last day to include>` */
import fs from 'node:fs';
import { loadHistory } from './history.mjs';
import { START, applyResult, normalizeName } from '../../src/lib/tennis/ratings.ts';

const through = process.argv[2];
if (!/^\d{4}-\d\d-\d\d$/.test(through ?? '')) throw new Error('Give the last day to include, YYYY-MM-DD');
const history = (await loadHistory()).filter(m => m.day <= through);
if (history.at(-1).day < through) throw new Error(`History ends ${history.at(-1).day}`);
const players = new Map();
for (const m of history) {
  const get = id => players.get(id) ?? players.set(id, { rating: [START[m.level], 0] }).get(id);
  const a = get(m.a), b = get(m.b);
  [a.rating, b.rating] = applyResult(a.rating, b.rating, m.aWon);
  Object.assign(a, { name: m.aName, gender: m.gender, last: m.day }); Object.assign(b, { name: m.bName, gender: m.gender, last: m.day });
}
// Players seen in the last two years. A name two of them share is left out: we could not tell which one Kalshi means.
const since = `${Number(through.slice(0, 4)) - 2}${through.slice(4)}`, byKey = new Map();
for (const p of players.values()) if (p.last >= since) { const key = `${p.gender}|${normalizeName(p.name)}`; byKey.set(key, [...(byKey.get(key) ?? []), p]); }
const ratings = {};
for (const [key, list] of [...byKey].sort()) if (list.length === 1 && key.split('|')[1]) ratings[key] = [Math.round(list[0].rating[0] * 10) / 10, list[0].rating[1]];
fs.writeFileSync(new URL('../../src/data/tennis-ratings.json', import.meta.url), JSON.stringify({ through, matches: history.length, source: 'Valuebetennis, CC BY 4.0', ratings }) + '\n');
console.log({ through, matches: history.length, players: Object.keys(ratings).length, sharedNames: [...byKey.values()].filter(l => l.length > 1).length });
