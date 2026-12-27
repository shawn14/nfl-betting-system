#!/usr/bin/env node
// Offline proof for forecast v2: npm run test:forecast
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { FORECAST_VERSION, PUBLISHED_VERSIONS, Ratings, forecastV2, marketWinProb, pricedTotalShift } from '../../src/lib/forecast-v2.ts';
import { publishV2 } from '../../src/lib/forecast-v2-blob.ts';
import { lockState } from '../../src/lib/odds-lock.ts';
import { evInput } from '../../src/lib/ev-input.ts';
import { fairAmerican } from '../../src/lib/fair-value.ts';
import { evaluateGame } from '../../src/lib/ev-model.ts';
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
// 7. A forecast saved before any line exists must not lock the game: the line can still arrive in the last hour.
const lateGame = game('scheduled'); lateGame.prediction.vegasSpread = lateGame.prediction.vegasTotal = undefined;
const late7 = {};
publishV2('nfl', { games: [lateGame], results: [], odds: late7, now: start - 5 * 36e5 });
assert(late7.g1.forecast); assert.equal(lockState(late7.g1, 0.5), 'open');
assert.equal(lockState({ ...late7.g1, lockedAt: 'x' }, 0.5), 'open');                 // empty records locked before this fix recover
Object.assign(late7.g1, { vegasSpread: 6.5, vegasTotal: 35.5 });
assert.equal(lockState(late7.g1, 2), 'open'); assert.equal(lockState(late7.g1, 0.5), 'lock-now'); assert.equal(lockState(late7.g1, -1), 'lock-now');
assert.equal(lockState({ ...late7.g1, lockedAt: 'x' }, 0.5), 'locked'); assert.equal(lockState(undefined, 0.5), 'open');

// 8. The EV rule compares the OLD total with the market, before the start, during the game and in graded rows.
assert.equal(pre.predictedTotal, 35.5); assert.equal(pre.previousTotal, 41.3);
const px = { totalLine: 35.5, overPrice: -110, underPrice: -110 };
const total = (sport, p) => evaluateGame(sport, 'PHI', 'HOU', evInput(sport, p), px).markets.find(m => m.market === 'total');
assert.equal(total('nfl', pre).best?.label, 'Over 35.5');
assert.deepEqual(total('nfl', pre), evaluateGame('nfl', 'PHI', 'HOU', { predictedTotal: 41.3 }, px).markets[0]);
assert.equal(total('nfl', { ...pre, previousTotal: undefined }), undefined);           // missing is absent, not a fake 50%
assert.equal(evInput('nba', pre), pre);
assert.equal(during.previousTotal, 41.3); assert.equal(final.results[0].previousTotal, 41.3); assert.equal(final.results[0].previousSpread, 9);

// 9. NHL totals read the over/under price. Archive (used to choose the weight) and this season (opened once, afterwards).
const nhlTotals = (label, rows, r = new Ratings('nhl')) => {
  const t = { n: 0, line: 0, before: 0, now: 0, bw: 0, bl: 0, nw: 0, nl: 0 };
  for (const g of rows) {
    const f = r.record(g);
    if (!g.grade) continue;
    const actual = g.homeScore + g.awayScore, before = forecastV2('nhl', f, { total: g.total }).total, now = forecastV2('nhl', f, g).total;
    const side = (x, w, l) => { const s = Math.sign(x - g.total) * Math.sign(actual - g.total); if (s > 0) t[w]++; else if (s < 0) t[l]++; };
    t.n++; t.line += (actual - g.total) ** 2; t.before += (actual - before) ** 2; t.now += (actual - now) ** 2;
    side(before, 'bw', 'bl'); side(now, 'nw', 'nl');
  }
  const m = k => (t[k] / t.n).toFixed(4);
  console.log(`NHL totals ${label}: ${t.n} games | squared error line ${m('line')}, before ${m('before')}, now ${m('now')} | right side ${t.bw}-${t.bl} -> ${t.nw}-${t.nl}`);
  return t;
};
const nhl = JSON.parse(fs.readFileSync('data/market-history/nhl.json', 'utf8'));
const archive = Object.entries(nhl.games).filter(([, g]) => g[1] !== 1 && g[7] !== null).map(([id, g]) => {
  const c = nhl.prices[id]?.[2] ?? [], line = { total: c[5], overPrice: c[6], underPrice: c[7] };
  return { id, at: Date.parse(g[0]), neutral: !!g[2], home: g[5], away: g[6], homeScore: g[7], awayScore: g[8], ...line, grade: c[5] > 3 && c[5] < 9 && pricedTotalShift(line) !== null };
}).sort((a, b) => a.at - b.at);
const old9 = nhlTotals('archive 2023-26', archive);
const prices = JSON.parse(fs.readFileSync('docs/forecast-v2/nhl-total-prices-2026-12-24.json', 'utf8')).games;
const season = sports.nhl.map(x => {
  const [total, p] = prices[x.gameId] ?? [];
  return { id: x.gameId, at: Date.parse(x.gameTime), home: x.homeTeam, away: x.awayTeam, homeScore: x.actualHomeScore, awayScore: x.actualAwayScore,
    total, grade: total !== undefined, ...(p ? { overPrice: fairAmerican(p), underPrice: fairAmerican(1 - p) } : {}) };
}).sort((a, b) => a.at - b.at);
const new9 = nhlTotals('2026-27 season', season, new Ratings('nhl', seeds.nhl));
assert(old9.n > 4000 && old9.now < old9.before && old9.before < old9.line);
assert.equal(new9.n, 590); assert(new9.now < new9.before && new9.before < new9.line);
// The price moves the total the right way, only in hockey, and a missing or broken quote falls back to the old rule.
const own = { home: 3.2, away: 3.0 }, nhlTotal = line => forecastV2('nhl', own, { total: 6.5, ...line }).total;
assert(nhlTotal({ overPrice: 114, underPrice: -135 }) < nhlTotal({ overPrice: -110, underPrice: -110 }));
assert(nhlTotal({ overPrice: -135, underPrice: 114 }) > nhlTotal({ overPrice: -110, underPrice: -110 }));
for (const bad of [{}, { overPrice: null, underPrice: null }, { overPrice: 114 }, { overPrice: 400, underPrice: -600 }, { overPrice: 150, underPrice: 150 }]) assert.equal(nhlTotal(bad), 6.32);
assert.equal(forecastV2('nba', { home: 110, away: 110 }, { total: 225.5, overPrice: 114, underPrice: -135 }).total, 225.5);
// End to end: the stored price reaches the published total, and winners do not change.
const nhlGame = { game: { id: 'h1', gameTime: '2026-12-30T00:00Z', status: 'scheduled', homeTeam: { abbreviation: 'BOS' }, awayTeam: { abbreviation: 'NYI' } }, prediction: { homeWinProbability: 0.5, vegasSpread: -1.5, vegasTotal: 6.5 } };
const publish = extra => publishV2('nhl', { games: [copy(nhlGame)], results: [], odds: { h1: { vegasSpread: -1.5, vegasTotal: 6.5, mlHome: -130, mlAway: 110, ...extra } }, now: NOW }).games[0].prediction;
const plain = publish({}), priced = publish({ overPrice: 120, underPrice: -142 });
assert(priced.predictedTotal < plain.predictedTotal); assert.equal(priced.homeWinProbability, plain.homeWinProbability);

// 10. A forecast saved under an earlier published version is still graded as live, exactly as it was shown.
const earlier = { h2: { vegasSpread: -1.5, vegasTotal: 6.5, overPrice: 120, underPrice: -142, forecast: { version: PUBLISHED_VERSIONS[0], at: '2026-12-26T22:30:00Z', basis: 'moneyline', homeWinProb: 0.61, homeScore: 3.4, awayScore: 2.9, spread: -1.5, total: 6.3, vegasSpread: -1.5, vegasTotal: 6.5, old: { homeWinProb: 0.55, spread: 0.5, total: 6.1 } } } };
const kept = publishV2('nhl', { games: [], odds: earlier, now: Date.parse('2026-12-28T00:00Z'), results: [{ gameId: 'h2', gameTime: '2026-12-26T23:00:00Z', homeTeam: 'BOS', awayTeam: 'NYI', actualHomeScore: 5, actualAwayScore: 2 }] });
assert.notEqual(PUBLISHED_VERSIONS[0], FORECAST_VERSION); assert.equal(PUBLISHED_VERSIONS.at(-1), FORECAST_VERSION);
assert.equal(kept.record.live.games, 1); assert.equal(kept.results[0].homeWinProb, 0.61); assert.equal(kept.results[0].predictedTotal, 6.3); assert.equal(kept.results[0].modelVersion, PUBLISHED_VERSIONS[0]);
console.log('PASS holdout, no-lookahead, saved-forecast, bad-quote, college, late-line, EV-input, NHL price and version checks');
