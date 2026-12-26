// Offline proof of scripts/cross-market/calc.mjs on hand-worked cases. No network, no files.
import assert from 'node:assert/strict';
import { fee, bestGap, GapTracker, leadLag } from './calc.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
near(fee('K', 0.5, 100, false), 1.75);
near(fee('P', 0.5, 100, false), 1.74);
near(fee('N', 0.5, 100, false), 0.75);
near(fee('N', 0.5, 100, true), 1.5);
near(fee('K', 0.5, 1, false), 0.02);                       // one contract rounds up to a cent

const k = { h: 0.48, hs: 100, a: 0.54, as: 50 }, n = { h: 0.53, hs: 50, a: 0.49, as: 200 };
const g = bestGap('K', k, 'N', n, false);
assert.equal(g.home, 'K'); assert.equal(g.away, 'N'); assert.equal(g.n, 100); near(g.gross, 0.03);
assert.ok(g.net > 0 && g.net < g.gross);
assert.equal(bestGap('K', { h: null, hs: 0, a: null, as: 0 }, 'N', n, false), null);

const flat = { h: 0.52, hs: 100, a: 0.50, as: 100 };
{ // Kalshi drops while Novig's stored price is old: no gap until Novig is read again and still disagrees.
  const t = new GapTracker('K', 'N');
  t.read('N', 0, 50, n, false); t.read('K', 0, 60, flat, false);
  t.read('K', 1000, 1050, k, false);
  assert.equal(t.open, null, 'unconfirmed gap must not open');
  t.read('N', 2000, 2050, { h: 0.49, hs: 50, a: 0.54, as: 200 }, false);  // Novig had already moved
  assert.equal(t.finish().length, 0);
}
{ // Both read again, still there: opens on confirmation, closes on the last confirmed read.
  const t = new GapTracker('K', 'N');
  t.read('N', 0, 50, n, false); t.read('K', 0, 60, k, false);
  for (let s = 1; s <= 5; s++) { t.read('N', s * 1000, s * 1000 + 50, n, false); t.read('K', s * 1000, s * 1000 + 60, k, false); }
  t.read('K', 6000, 6060, flat, false);
  const [e] = t.finish();
  assert.equal(e.openedAt, 1060); assert.ok(e.ms >= 3900 && e.ms <= 5000);
}
{ // A failed read closes the gap; silence longer than maxAge is not counted as time the gap lasted.
  const t = new GapTracker('K', 'N', { maxAgeMs: 5000 });
  for (const s of [0, 1, 2]) { t.read('N', s * 1000, s * 1000 + 10, n, false); t.read('K', s * 1000, s * 1000 + 20, k, false); }
  t.read('N', 100000, 100010, n, false);
  const [e] = t.finish(); assert.ok(e.ms <= 1100);
}
{ // B copies A three seconds later.
  const a = [], b = [], price = s => 0.5 + 0.06 * Math.floor(s / 100);
  for (let s = 0; s < 400; s++) { a.push([s * 1000, price(s)]); b.push([s * 1000 + 100, price(s - 3)]); }
  const r = leadLag(a, b);
  assert.equal(r.moves, 3); assert.equal(r.first, 3); assert.equal(r.medianLagMs, 3100);
  const back = leadLag(b, a); assert.equal(back.second, 3); assert.equal(back.medianLagMs, -3100);
}
console.log('cross-market calculations: all checks passed');
