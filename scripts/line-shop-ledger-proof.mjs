#!/usr/bin/env node
/** Rules for grading saved price flags. No network. npm run test:ledger */
import assert from 'node:assert/strict';
import { gradeFlags, hasRealClose } from '../src/lib/line-shop-ledger.ts';

const start = Date.parse('2026-12-20T18:00:00Z'), at = min => new Date(start - min * 60_000).toISOString();
const flag = (over = {}) => ({ sport: 'nfl', eventId: 'a', commence: at(0), market: 'ml', price: 100, ev: 0.04, flaggedAt: at(600), closeFair: 0.52, closeAt: at(20), ...over });

assert(hasRealClose(flag()));
assert(!hasRealClose(flag({ closeAt: at(600) })), 'the run that made the flag cannot also grade it');
assert(!hasRealClose(flag({ closeAt: at(300) })), 'a line last seen hours earlier is not the last line');
assert(!hasRealClose(flag({ closeAt: at(-5) })), 'nothing after the start');
assert(!hasRealClose(flag({ closeFair: undefined, closeAt: undefined })));

const rows = [flag(), flag({ eventId: 'b', closeFair: 0.48 }), flag({ eventId: 'b', closeFair: 0.49 }), flag({ eventId: 'c', closeAt: at(600), closeFair: 0.9 }), flag({ eventId: 'd', commence: at(-600) })];
const r = gradeFlags(rows, start + 60_000);
assert.deepEqual([r.flagged, r.graded, r.games], [4, 3, 2]);
assert(Math.abs(r.atClose - (0.04 - 0.04 - 0.02) / 3) < 1e-12); assert(Math.abs(r.claimed - 0.04) < 1e-12);
assert(Math.abs(r.beatClose - 1 / 3) < 1e-12); assert(r.lo < r.atClose && r.hi > r.atClose);
assert.deepEqual(gradeFlags([], start), { flagged: 0, graded: 0, games: 0, claimed: null, atClose: null, lo: null, hi: null, beatClose: null });
console.log('PASS price-flag grading');
