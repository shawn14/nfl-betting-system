#!/usr/bin/env node
/** Proves the tennis sync's rules against a stand-in for Kalshi. No network. `npm run test:tennis` */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newState, fairPrice } from '../../src/lib/tennis/board.ts';
import { syncTennis } from '../../src/lib/tennis/sync.ts';
import { MIN_MATCHES, winChance } from '../../src/lib/tennis/ratings.ts';
import { answer, match, player } from './fake-kalshi.mjs';

const world = { matches: [], pageSize: 3 };
globalThis.fetch = async input => { const body = answer(world, new URL(input)); return body ? Response.json(body) : new Response('unavailable', { status: 503 }); };
const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn, _ms, ...rest) => realTimeout(fn, 0, ...rest);
console.error = () => {};

const seed = JSON.parse(fs.readFileSync(new URL('../../src/data/tennis-ratings.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-29T12:00:00Z'), H = 3600_000, at = h => new Date(NOW + h * H).toISOString().replace('.000', '');
// Two real rated players and one with a middle name Kalshi spells out, so names are matched the way they will be.
const rated = Object.keys(seed.ratings).filter(k => k.startsWith('men|') && seed.ratings[k][1] > 100 && k.split(' ').length === 2);
const [n1, n2] = [rated[10], rated[20]].map(k => k.slice(4)), middle = n1.replace(' ', ' Carlos ');
const near = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const state = newState(seed); let board = null;
const sync = async hours => { const r = await syncTennis(state, board, seed.through, NOW + hours * H); board = r.board; return r; };
const find = event => board.matches.find(m => m.event === event);
const set = (...matches) => { world.matches = matches; };
const E = { price: 'KXATPMATCH-26DEC29AAABBB', rate: 'KXITFMATCH-26DEC29CCCDDD', dbl: 'KXWTADOUBLES-26DEC29EEEFFF', none: 'KXITFWMATCH-26DEC29GGGHHH', fresh: 'KXNEWCUPMATCH-26DEC29IIIJJJ', walk: 'KXATPMATCH-26DEC29KKKLLL', late: 'KXATPMATCH-26DEC29MMMNNN' };
const open = {
  price: { start: at(2), quotes: [[0.6, 0.62], [0.37, 0.41]] },
  rate: { start: at(3), quotes: [[0.2, 0.9]], ids: [11, 12] },
  dbl: { start: at(4), quotes: [[0.3, 0.34]], ids: [21, 22], type: 'doubles', gender: 'women' },
  none: { start: at(4), ids: [31, 32], gender: 'women' },
  fresh: { start: at(5), quotes: [[0.5, 0.52]], ids: [41, 42] },
  walk: { start: at(6), quotes: [[0.7, 0.72]], ids: [51, 52] },
  late: { start: null, quotes: [[0.7, 0.72]], ids: [61, 62] },
};
const names = { price: ['Alpha One', 'Beta Two'], rate: [middle, n2], dbl: ['Ann / Bea', 'Cat / Dee'], none: ['Nobody Known', 'Someone New'], fresh: ['Gal A', 'Gal B'], walk: ['Walk Over', 'Hurt Early'], late: ['Un Timed', 'No Clock'] };
const all = (change = {}) => set(...Object.keys(E).map(k => match(E[k], names[k], { ...open[k], ...change[k] })));

// 1. Every listed match appears, across pages, with the right source.
all(); await sync(0);
assert.equal(board.matches.length, 7);
near(find(E.price).forecast.a, (0.6 + 0.62) / 2); assert.equal(find(E.price).forecast.source, 'price');
assert.equal(find(E.rate).forecast.source, 'ratings', 'A 70-cent-wide quote is not a price');
near(find(E.rate).forecast.a, winChance(seed.ratings[`men|${n1}`][0], seed.ratings[`men|${n2}`][0]));
assert(seed.ratings[`men|${n1}`][1] >= MIN_MATCHES);
assert.deepEqual((await sync(0)).notListed, []); assert.equal(find(E.dbl).group, 'Doubles'); assert.equal(find(E.none).forecast, null);
assert.equal(find(E.fresh).group, 'Team and exhibition', 'A series Kalshi adds later is shown');
assert(find(E.late).forecast && !state.saved[E.late], 'Without a start time the forecast is shown but never graded');
console.log('✓ every match listed; close price, else ratings, else no forecast');

// 2. A bid on one player is an offer on the other.
const quote = (bid, ask) => ({ yes_bid_dollars: String(bid), yes_ask_dollars: String(ask) });
near(fairPrice(quote(0.55, 0.65), quote(0.38, 0.42)), 0.6); assert.equal(fairPrice(quote(0, 1), quote(0, 1)), null);
assert.equal(fairPrice(quote(0.1, 0.9), quote(0, 1)), null); near(fairPrice(quote(0, 1), quote(0.3, 0.32)), 0.69);
console.log('✓ the two books are read together, and an empty book is not a 50% price');

// 3. The forecast freezes at the start, or as soon as Kalshi says the match is on.
all({ price: { quotes: [[0.65, 0.67]] } }); await sync(1); near(find(E.price).forecast.a, 0.66);
all({ price: { quotes: [[0.9, 0.92]], status: 'live' } }); await sync(1.5);
near(find(E.price).forecast.a, 0.66); near(find(E.price).priceNow, 0.91);
all({ price: { quotes: [[0.05, 0.07]] } }); await sync(2.5); near(find(E.price).forecast.a, 0.66); assert(find(E.price).started);
all({ price: { quotes: [[0.05, 0.07]], start: at(0.5) } }); await sync(2.6);
assert.equal(find(E.price).forecast, null, 'Kalshi moved the start to before the save: it was not made before play');
console.log('✓ prices during play never change the saved forecast');

// 4. Results are graded once, move the ratings once, and a match that never started counts for neither.
const before = [...state.ratings[`men|${n1}`]];
all({
  price: { state: 'settled', result: ['no', 'yes'], settled: at(4) }, rate: { state: 'settled', result: ['yes', 'no'], settled: at(5) },
  walk: { state: 'settled', result: ['scalar', 'scalar'], settled: at(5) },
});
let r = await sync(5.5);
assert.deepEqual(r.graded.map(g => [g.event, g.aWon]), [[E.price, false], [E.rate, true]]);
const rateWon = state.recent.find(x => x.event === E.rate).forecast.a > 0.5;
assert.deepEqual([state.record.all.matches, state.record.all.wins, state.record.all.losses], [2, rateWon ? 1 : 0, rateWon ? 1 : 2]);
assert.equal(state.record.price.losses, 1); near(state.record.price.logLoss, -Math.log(0.34));
const after = [...state.ratings[`men|${n1}`]];
assert(after[0] > before[0] && after[1] === before[1] + 1); assert.equal(state.ids[player(11)], `men|${n1}`);
r = await sync(6); assert.equal(r.graded.length, 0); assert.deepEqual(state.ratings[`men|${n1}`], after); assert.equal(state.record.all.matches, 2);
console.log('✓ graded once, ratings moved once, walkover left out');

// 5. A start moved earlier than the saved forecast disqualifies it.
const early = 'KXATPMATCH-26DEC30OOOPPP', pairNames = ['Early Bird', 'Late Riser'];
set(match(early, pairNames, { start: at(12), quotes: [[0.6, 0.62]], ids: [71, 72] })); await sync(9); assert(state.saved[early]);
set(match(early, pairNames, { start: at(8), ids: [71, 72], state: 'settled', result: ['yes', 'no'], settled: at(10) }));
assert.equal((await sync(10.5)).graded.length, 0); assert.equal(state.record.all.matches, 2);
console.log('✓ a forecast saved after the real start is not graded');

// 6. Kalshi failing never loses matches, results or the record.
all(); world.failSeries = ['KXITFMATCH']; world.matches = world.matches.filter(m => m.event !== E.rate);
board.matches.push({ ...structuredClone(find(E.rate) ?? board.matches[0] ?? {}), event: E.rate, start: at(20), started: false, group: 'ITF', sides: [{ name: 'x', ask: 0.5 }, { name: 'y', ask: 0.5 }] });
const read = state.settledTo.KXITFMATCH; await sync(11);
assert(find(E.rate)); assert.equal(find(E.rate).sides[0].ask, null, 'A price that could not be refreshed is not shown');
assert(board.failed.includes('KXITFMATCH')); assert.equal(state.settledTo.KXITFMATCH, read, 'Missed results are read next time');
world.failSeries = null; world.failMilestones = true; const kept = JSON.stringify(state);
await assert.rejects(() => sync(12)); assert.equal(JSON.stringify(state), kept);
console.log('✓ a failed read keeps the board, and results are picked up later');
console.log('PASS');
