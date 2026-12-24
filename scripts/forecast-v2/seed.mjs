#!/usr/bin/env node
// Rebuild src/data/ratings-seed.json from the archived final scores. Offline.
import fs from 'node:fs';
import { Ratings } from '../../src/lib/forecast-v2.ts';
const out = {};
for (const sport of ['nfl', 'nba', 'nhl', 'cbb', 'wnba']) {
  const { games } = JSON.parse(fs.readFileSync(`data/market-history/${sport}.json`, 'utf8'));
  const rows = Object.entries(games).filter(([, g]) => g[1] !== 1 && g[7] !== null)
    .map(([id, g]) => ({ id, at: Date.parse(g[0]), neutral: !!g[2], home: g[3], away: g[4], ha: g[5], aa: g[6], homeScore: g[7], awayScore: g[8] }))
    .sort((a, b) => a.at - b.at);
  const byAbbr = sport === 'nfl' || sport === 'nhl', r = new Ratings(sport);
  for (const g of rows) r.record({ ...g, home: byAbbr ? g.ha : g.home, away: byAbbr ? g.aa : g.away });
  out[sport] = r.toSeed(new Date(rows.at(-1).at).toISOString());
  console.log(sport, rows.length, 'games ->', Object.keys(out[sport].teams).length, 'teams, as of', out[sport].asOf, 'mean', out[sport].mean, 'home edge', out[sport].homeEdge);
}
fs.writeFileSync('src/data/ratings-seed.json', JSON.stringify(out) + '\n');
