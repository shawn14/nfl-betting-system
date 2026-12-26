// Pure calculations for the cross-market recorder: fees, two-sided gaps, how long they last, who moves
// first. No network, no files. Contract: docs/cross-market/README.md
//
// A quote is what a taker can BUY right now, for contracts that pay $1:
//   { h, hs, a, as }   h/a = price of the home/away side in dollars, hs/as = contracts at that price
// A missing side is null. "Buy away" at 0.40 is the same trade as "sell home" at 0.60.

export const VENUES = { K: 'Kalshi', P: 'Polymarket US', N: 'Novig' };
export const PAIRS = [['K', 'N'], ['P', 'N'], ['K', 'P']];

// Taker fee = rate x p x (1 - p) per $1 contract. Checked 2026-12-26; they change often, so recheck
// before trusting a new run: kalshi.com/docs/kalshi-fee-schedule.pdf, docs.polymarket.us/fees,
// docs.novig.com/api/concepts/fees.
export const FEES = {
  K: { pre: 0.07, live: 0.07 },
  P: { pre: 0.0695, live: 0.0695 },   // orders by API; the app charges small accounts 0.11
  N: { pre: 0.03, live: 0.06 },
};

export function fee(venue, price, contracts, live, fees = FEES) {
  const raw = fees[venue][live ? 'live' : 'pre'] * price * (1 - price) * contracts;
  // Kalshi rounds the order's balance change up to a cent, Polymarket US to the nearest cent.
  if (venue === 'K') return Math.ceil(raw * 100 - 1e-9) / 100;
  if (venue === 'P') return Math.round(raw * 100) / 100;
  return raw;
}

const usable = (p, s) => Number.isFinite(p) && Number.isFinite(s) && p > 0 && p < 1 && s >= 1;

/** Best way to hold both sides across two markets, at the size on offer at the best price. */
export function bestGap(v1, q1, v2, q2, live, fees = FEES) {
  let best = null;
  const tryLegs = (vh, qh, va, qa) => {
    if (!qh || !qa || !usable(qh.h, qh.hs) || !usable(qa.a, qa.as)) return;
    const n = Math.floor(Math.min(qh.hs, qa.as));
    const gross = 1 - qh.h - qa.a;
    const net = gross - (fee(vh, qh.h, n, live, fees) + fee(va, qa.a, n, live, fees)) / n;
    if (!best || net > best.net) best = { home: vh, away: va, ph: qh.h, pa: qa.a, n, gross, net };
  };
  tryLegs(v1, q1, v2, q2);
  tryLegs(v2, q2, v1, q1);
  return best;
}

export const homeMid = q => (q && Number.isFinite(q.h) && Number.isFinite(q.a) ? (q.h + 1 - q.a) / 2 : null);

const median = xs => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
export { median };

/**
 * Tracks one pair on one game. Two prices read at different moments can show a gap that never existed,
 * so a gap counts only once BOTH markets have been read again after the later of the two prices first
 * appeared, and both reads are fresh. `openedAt` is that confirmation, so durations are never overstated.
 */
export class GapTracker {
  constructor(v1, v2, { maxAgeMs = 20000, fees = FEES } = {}) { this.v = [v1, v2]; this.maxAge = maxAgeMs; this.fees = fees; this.s = {}; this.open = null; this.done = []; this.observedMs = 0; this.lastT = null; }

  /** One successful read of one market (`q` may be unchanged), or q = null when the read failed or the market closed. */
  read(venue, sentAt, t, q, live) {
    if (this.lastT !== null && this.fresh(this.lastT) && this.fresh(t)) this.observedMs += t - this.lastT;
    const prev = this.s[venue];
    const same = prev?.q && q && prev.q.h === q.h && prev.q.a === q.a && prev.q.hs === q.hs && prev.q.as === q.as;
    this.s[venue] = { q, sentAt, seenAt: t, since: same ? prev.since : t };
    this.expire(t);
    this.lastT = t;
    const [x, y] = this.v.map(v => this.s[v]);
    if (!x?.q || !y?.q || !this.fresh(t)) return this.close(t);
    const g = bestGap(this.v[0], x.q, this.v[1], y.q, live, this.fees);
    if (!g || g.net <= 0) return this.close(t);
    const confirmed = Math.min(x.sentAt, y.sentAt) >= Math.max(x.since, y.since);
    if (!this.open) { if (!confirmed) return; this.open = { openedAt: t, live, best: g, last: t }; }
    // A changed price is only believed after the other market is read again; until then the gap is held, not improved.
    if (confirmed) { this.open.last = t; if (g.net * g.n > this.open.best.net * this.open.best.n) this.open.best = g; }
  }
  fresh(t) { return this.v.every(v => this.s[v]?.q && t - this.s[v].seenAt <= this.maxAge); }
  expire(t) { if (this.open && !this.fresh(t)) this.close(t); }
  close() { if (this.open) { this.done.push({ ...this.open, ms: this.open.last - this.open.openedAt }); this.open = null; } }
  finish() { this.close(); return this.done; }
}

/**
 * Who moves first. A move is a change of at least `minMove` in one market's home price within `windowMs`,
 * that the other market matches (at least half of it) within `horizonMs` before or after.
 * Lag > 0 means the first-named market moved first. Lags below the polling interval are reported as ties.
 * Input: time-ordered [t, mid] for each market, one row per read.
 */
export function leadLag(a, b, { minMove = 0.03, windowMs = 5000, horizonMs = 30000, tieMs = 1500 } = {}) {
  const lags = []; let missed = 0;
  let quietUntil = -Infinity, w = 0;
  for (let i = 1; i < a.length; i++) {
    const [t, mid] = a[i];
    while (a[w][0] < t - windowMs) w++;
    if (t < quietUntil) continue;
    const from = a[w][1], move = mid - from;
    if (Math.abs(move) < minMove) continue;
    const half = from + move / 2, dir = Math.sign(move);
    let ta = null;
    for (let k = w; k <= i; k++) if (dir * (a[k][1] - half) >= 0) { ta = a[k][0]; break; }
    const base = at(b, t - horizonMs);
    quietUntil = t + horizonMs;
    if (base === null) continue;
    let tb = null;
    for (let k = lower(b, t - horizonMs); k < b.length && b[k][0] <= t + horizonMs; k++) {
      if (dir * (b[k][1] - base) >= Math.abs(move) / 2) { tb = b[k][0]; break; }
    }
    if (tb === null) missed++; else lags.push(tb - ta);
  }
  return { moves: lags.length + missed, missed, first: lags.filter(x => x > tieMs).length, second: lags.filter(x => x < -tieMs).length,
    ties: lags.filter(x => Math.abs(x) <= tieMs).length, medianLagMs: median(lags) };
}
function lower(rows, t) { let lo = 0, hi = rows.length; while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m][0] < t) lo = m + 1; else hi = m; } return lo; }
function at(rows, t) { const i = lower(rows, t + 1) - 1; return i >= 0 ? rows[i][1] : null; }
