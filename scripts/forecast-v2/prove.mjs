#!/usr/bin/env node
// Offline proof for forecast v2: npm run test:forecast
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { FORECAST_VERSION, Ratings, forecastV2, marketWinProb } from '../../src/lib/forecast-v2.ts';
import { publishV2 } from '../../src/lib/forecast-v2-blob.ts';
const seeds = JSON.parse(fs.readFileSync('src/data/ratings-seed.json', 'utf8'));
const { sports } = JSON.parse(fs.readFileSync('docs/forecast-v2/holdout-2026-12-24.json', 'utf8'));
const NOW = Date.parse('2026-12-24T19:00:00Z');
const copy = x => JSON.parse(JSON.stringify(x));

// 1. Holdout: 2026-27 games none of the parameters have seen.
const sum = { n: 0, cw: 0, cl: 0, pw: 0, pl: 0, cL: 0, pL: 0 };
const expected = { nfl: [125, 64], nba: [298, 155], nhl: [364, 228], cbb: [279, 51] };
for (const [sport, results] of Object.entries(sports)) {
  const { record } = publishV2(sport, { games: [], results: copy(results), odds: {}, now: NOW }), h = record.replay;
  assert.deepEqual([h.current.wins, h.current.losses], expected[sport], sport);
  assert.equal(record.live.games, 0);
  console.log(sport.padEnd(4), String(h.games).padStart(4), 'games | current', `${h.current.wins}-${h.current.losses} ${h.current.winPct}% ll ${h.current.logLoss}`, '| previous', `${h.previous.wins}-${h.previous.losses} ${h.previous.winPct}% ll ${h.previous.logLoss}`);
  sum.n += h.games; sum.cw += h.current.wins; sum.cl += h.current.losses; sum.pw += h.previous.wins; sum.pl += h.previous.losses;
  sum.cL += h.current.logLoss * h.games; sum.pL += h.previous.logLoss * h.games;
}
console.log('all ', sum.n, 'games | current', `${(100 * sum.cw / (sum.cw + sum.cl)).toFixed(1)}% ll ${(sum.cL / sum.n).toFixed(4)}`, '| previous', `${(100 * sum.pw / (sum.pw + sum.pl)).toFixed(1)}% ll ${(sum.pL / sum.n).toFixed(4)}`);
assert(sum.cL < sum.pL && sum.cw / (sum.cw + sum.cl) > sum.pw / (sum.pw + sum.pl));

// 2. No result can change an earlier forecast: rewrite every score after a cut, compare everything before it.
for (const [sport, results] of Object.entries(sports)) {
  const cut = results[Math.floor(results.length / 2)].gameTime;
  const mutated = copy(results).map(r => r.gameTime >= cut ? { ...r, actualHomeScore: 99, actualAwayScore: 0 } : r);
  const at = rows => new Map(publishV2(sport, { games: [], results: rows, odds: {}, now: NOW }).results.map(r => [r.gameId, [r.predictedTotal, r.predictedHomeScore, r.homeWinProb]]));
  const a = at(copy(results)), b = at(mutated);
  for (const r of results) if (r.gameTime <= cut) assert.deepEqual(a.get(r.gameId), b.get(r.gameId), `${sport} ${r.gameId} saw the future`);
}

// 3. Same-day results wait: a game that started under 4h earlier must not move the next forecast.
const r = new Ratings('nba', seeds.nba), t0 = Date.parse('2026-12-20T00:00Z'), before = r.predict('1', '2', t0);
r.record({ id: 'x', at: t0, home: '1', away: '2', homeScore: 150, awayScore: 80 });
assert.deepEqual(r.predict('1', '2', t0 + 3 * 36e5), before);
assert.notDeepEqual(r.predict('1', '2', t0 + 5 * 36e5), before);

// 4. Saved forecasts: written before the start, frozen after it, and graded in preference to a replay.
const start = Date.parse('2026-12-25T01:15:00Z');
const game = status => ({ game: { id: 'g1', gameTime: new Date(start).toISOString(), status, homeTeamId: '1', awayTeamId: '2', homeTeam: { abbreviation: 'PHI' }, awayTeam: { abbreviation: 'HOU' } },
  prediction: { homeWinProbability: 0.34, predictedSpread: 9, predictedTotal: 41.3, vegasSpread: 6.5, vegasTotal: 35.5 } });
const odds = { g1: { vegasSpread: 6.5, vegasTotal: 35.5, mlHome: 230, mlAway: -285 } };
const pre = publishV2('nfl', { games: [game('scheduled')], results: [], odds, now: start - 36e5 }).games[0].prediction;
assert.equal(pre.forecastBasis, 'moneyline'); assert.equal(pre.predictedSpread, 6.5); assert.equal(pre.isAtsBestBet, false);
const saved = copy(odds.g1.forecast); assert.equal(saved.version, FORECAST_VERSION); assert.equal(saved.old.homeWinProb, 0.34);
odds.g1.vegasSpread = -14; odds.g1.mlHome = -2000; odds.g1.mlAway = 1000;              // an in-game price arrives
const during = publishV2('nfl', { games: [game('in_progress')], results: [], odds, now: start + 36e5 }).games[0].prediction;
assert.deepEqual(copy(odds.g1.forecast), saved); assert.equal(during.homeWinProbability, pre.homeWinProbability);
const late = publishV2('nfl', { games: [game('scheduled')], results: [], odds, now: start + 36e5 });  // stale status must not reopen it
assert.deepEqual(copy(odds.g1.forecast), saved); assert.equal(late.games[0].prediction.homeWinProbability, pre.homeWinProbability);
const final = publishV2('nfl', { games: [], odds, now: start + 5 * 36e5, results: [{ gameId: 'g1', gameTime: new Date(start).toISOString(), homeTeam: 'PHI', awayTeam: 'HOU', actualHomeScore: 10, actualAwayScore: 24, homeWinProb: 0.99, vegasSpread: -14, atsResult: 'win' }] });
assert.equal(final.results[0].gradedFrom, 'live'); assert.equal(final.results[0].mlResult, 'win'); assert.equal(final.results[0].vegasSpread, 6.5);
assert.equal(final.results[0].previousHomeWinProb, 0.34); assert.equal(final.results[0].atsResult, undefined); assert.equal(final.record.live.games, 1);

// 5. Bad quotes fall back: contradictory moneyline, impossible margin, no line at all.
assert.equal(marketWinProb('nfl', { spread: -7, mlHome: 300, mlAway: -400 }).basis, 'spread');
assert.equal(marketWinProb('nhl', { spread: -1.5, mlHome: 115, mlAway: 175 }).basis, 'spread');
assert.equal(forecastV2('nba', { home: 115, away: 110 }, {}).basis, 'ratings');
// 6. College probabilities are fractions (they used to be 0-100, so every pick was the home team).
const cbb = publishV2('cbb', { games: [{ game: { id: 'c', gameTime: '2026-12-30T00:00Z', status: 'scheduled', homeTeamId: '228', awayTeamId: '258', homeAbbr: 'CLEM', awayAbbr: 'UVA' }, prediction: { homeWinProbability: 41, vegasSpread: 10.5, vegasTotal: 140.5 } }], results: [], odds: {}, now: NOW }).games[0].prediction;
assert(cbb.homeWinProbability > 0 && cbb.homeWinProbability < 0.5);
console.log('PASS holdout, no-lookahead, saved-forecast, bad-quote and college checks');
