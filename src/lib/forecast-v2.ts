/**
 * Forecast v2 — start from the sharp price, model only what the price does not already say.
 *
 * Why (docs/forecast-v2/README.md): replayed with pregame information only, the old Elo + PPG formula
 * picked fewer winners than the betting market in all five sports, and no rating we could build improved
 * on the market's winner or spread number. So:
 *   winner  de-vigged moneyline -> else the spread -> else our own attack/defence ratings
 *   spread  the market line (no lean: nothing we tested beats it)
 *   total   the market line. NHL only: first read the over/under PRICE (6.5 with the under at -135 means fewer
 *           than 6.5 goals), then move halfway to our ratings. No price -> 60% of the way from the line.
 * No line yet -> ratings only, which also beat the old formula on log loss outside the NFL.
 *
 * Pure: no network, clock or storage. The crons and scripts/forecast-v2/*.mjs share this file.
 */
import { devigTwoWay, invNormCdf, normCdf, overround } from './fair-value.ts';

export const FORECAST_VERSION = '2026-12-27-market-anchored-v2.1';
/** Forecasts saved before the start under these versions are still live forecasts; each is graded as it was published. */
export const PUBLISHED_VERSIONS: readonly string[] = ['2026-12-24-market-anchored-v2', FORECAST_VERSION];
export type V2Sport = 'nfl' | 'nba' | 'nhl' | 'cbb' | 'wnba';

/** Fit once on games through 2026-09-25 (scripts/forecast-v2/README in docs). Do not re-tune on graded rows. */
export const V2_PARAMS: Record<V2Sport, {
  k: number; carry: number; km: number;       // ratings step, season carry-over, league-mean step
  mean: number; homeEdge: number;             // cold-start league scoring and home edge (per team)
  zMarket: number | null; zRatings: number;   // points -> win probability
  totalWeight: number;                        // share of (ratings - line) added to the market total (NHL: when the total has no price)
}> = {
  nfl:  { k: 0.10, carry: 0.50, km: 0.005, mean: 22,  homeEdge: 1.5,   zMarket: 10.12, zRatings: 12.29, totalWeight: 0 },
  nba:  { k: 0.04, carry: 0.50, km: 0.002, mean: 112, homeEdge: 1.25,  zMarket: 12.25, zRatings: 12.60, totalWeight: 0 },
  nhl:  { k: 0.02, carry: 0.50, km: 0.002, mean: 3.1, homeEdge: 0.125, zMarket: null,  zRatings: 2.45,  totalWeight: 0.6 },
  cbb:  { k: 0.18, carry: 0.85, km: 0.002, mean: 72,  homeEdge: 2.25,  zMarket: 10.65, zRatings: 17.35, totalWeight: 0 },
  wnba: { k: 0.06, carry: 0.50, km: 0.002, mean: 84,  homeEdge: 1.25,  zMarket: 12.46, zRatings: 11.13, totalWeight: 0 },
};
/**
 * NHL books hang only a few totals (5.5, 6.5) and move the price instead, so the price carries information the
 * line does not. sd = goals per normal quantile (RESULT_SIGMA.nhl.total); weight fit on the archive through
 * 2026-06 only. Other sports: over/under prices barely move and adding them did not help.
 */
const NHL_PRICED_TOTAL = { sd: 2.3, weight: 0.5 };
/** NHL "spreads" are always the ±1.5 puck line: only its side is informative. Archive win rates. */
const PUCK_LINE_HOME_WIN = { favourite: 0.603, underdog: 0.430 };
const RESULT_LAG_MS = 4 * 3600 * 1000;        // a game cannot inform another that started < 4h later

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const time = (x: unknown): number => x instanceof Date ? x.getTime() : typeof x === 'string' || typeof x === 'number' ? new Date(x).getTime() : NaN;
const r1 = (x: number) => Math.round(x * 10) / 10;

// ------------------------------------------------------------------------------------ ratings

export interface RatingsSeed { asOf: string; season: number; mean: number; homeEdge: number; teams: Record<string, [number, number]> }
export interface RatedGame { id: string; at: number; home: string; away: string; homeScore: number; awayScore: number; neutral?: boolean }

export function seasonOf(sport: V2Sport, at: number): number {
  const d = new Date(at);
  return sport === 'wnba' || d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
}

/** Attack/defence ratings, one gradient step per final score. Rebuilt from seed + results every run: no state to corrupt. */
export class Ratings {
  private att = new Map<string, number>();
  private def = new Map<string, number>();
  private pending: { g: RatedGame; h: number; a: number }[] = [];
  private p: typeof V2_PARAMS[V2Sport];
  private sport: V2Sport;
  private season: number | null = null;
  mean: number;
  homeEdge: number;

  constructor(sport: V2Sport, seed?: RatingsSeed) {
    this.sport = sport;
    this.p = V2_PARAMS[sport];
    this.mean = seed?.mean ?? this.p.mean;
    this.homeEdge = seed?.homeEdge ?? this.p.homeEdge;
    if (seed) {
      this.season = seed.season;
      for (const [t, [a, d]] of Object.entries(seed.teams)) { this.att.set(t, a); this.def.set(t, d); }
    }
  }

  private advance(at: number) {
    const s = seasonOf(this.sport, at);
    if (this.season !== null && s > this.season) {
      for (const m of [this.att, this.def]) for (const [t, v] of m) m.set(t, v * this.p.carry);
    }
    if (this.season === null || s > this.season) this.season = s;
    const keep: typeof this.pending = [];
    for (const x of this.pending) {
      if (x.g.at + RESULT_LAG_MS > at) { keep.push(x); continue; }
      const eh = x.g.homeScore - x.h, ea = x.g.awayScore - x.a, { k, km } = this.p;
      const add = (m: Map<string, number>, t: string, v: number) => m.set(t, (m.get(t) ?? 0) + v);
      add(this.att, x.g.home, k * eh); add(this.def, x.g.away, k * eh);
      add(this.att, x.g.away, k * ea); add(this.def, x.g.home, k * ea);
      this.mean += km * (eh + ea) / 2;
      if (!x.g.neutral) this.homeEdge += km * (eh - ea) / 2;
    }
    this.pending = keep;
  }

  /** Forecast using only results at least 4h older than `at`. Call in time order. */
  predict(home: string, away: string, at: number, neutral = false): { home: number; away: number } {
    this.advance(at);
    const e = neutral ? 0 : this.homeEdge;
    return {
      home: this.mean + (this.att.get(home) ?? 0) + (this.def.get(away) ?? 0) + e,
      away: this.mean + (this.att.get(away) ?? 0) + (this.def.get(home) ?? 0) - e,
    };
  }

  /** Forecast a finished game, then queue its result. */
  record(g: RatedGame): { home: number; away: number } {
    const f = this.predict(g.home, g.away, g.at, g.neutral);
    this.pending.push({ g, h: f.home, a: f.away });
    return f;
  }

  toSeed(asOf: string): RatingsSeed {
    this.advance(time(asOf) + RESULT_LAG_MS + 1);
    const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
    const teams: RatingsSeed['teams'] = {};
    for (const t of [...new Set([...this.att.keys(), ...this.def.keys()])].sort()) teams[t] = [r4(this.att.get(t) ?? 0), r4(this.def.get(t) ?? 0)];
    return { asOf, season: this.season!, mean: r4(this.mean), homeEdge: r4(this.homeEdge), teams };
  }
}

// ------------------------------------------------------------------------------------ forecast

export interface MarketLine {
  spread?: number | null; total?: number | null; mlHome?: number | null; mlAway?: number | null;
  overPrice?: number | null; underPrice?: number | null;   // American, quoted at `total`
}
export interface ForecastV2 {
  homeScore: number; awayScore: number; spread: number; total: number; homeWinProb: number;
  basis: 'moneyline' | 'spread' | 'ratings';
  ratings: { homeScore: number; awayScore: number };
}

export function marketWinProb(sport: V2Sport, line: MarketLine): { p: number; basis: 'moneyline' | 'spread' } | null {
  const z = V2_PARAMS[sport].zMarket;
  const fromSpread = !finite(line.spread) ? null
    : z !== null ? normCdf(-line.spread / z)
    : line.spread < 0 ? PUCK_LINE_HOME_WIN.favourite : line.spread > 0 ? PUCK_LINE_HOME_WIN.underdog : null;
  if (finite(line.mlHome) && finite(line.mlAway) && Math.abs(line.mlHome) >= 100 && Math.abs(line.mlAway) >= 100) {
    const margin = overround(line.mlHome, line.mlAway);
    const p = devigTwoWay(line.mlHome, line.mlAway, 'power');
    // Reject broken quotes: impossible margin, or a moneyline that contradicts the point spread.
    if (margin > -0.005 && margin < 0.15 && (z === null || fromSpread === null || Math.abs(p - fromSpread) <= 0.15)) return { p, basis: 'moneyline' };
  }
  return fromSpread === null ? null : { p: fromSpread, basis: 'spread' };
}

/** Goals the over/under price adds to (or takes from) the posted NHL total; null when the quote is unusable. */
export function pricedTotalShift(line: MarketLine): number | null {
  const { overPrice: o, underPrice: u } = line;
  if (!finite(o) || !finite(u) || Math.abs(o) < 100 || Math.abs(u) < 100) return null;
  const margin = overround(o, u), p = devigTwoWay(o, u, 'power');
  // A main total is priced near even; anything further out is an alternate line or a broken quote.
  if (margin <= -0.005 || margin >= 0.15 || Math.abs(p - 0.5) > 0.15) return null;
  return NHL_PRICED_TOTAL.sd * invNormCdf(p);
}

function totalForecast(sport: V2Sport, ownTotal: number, line: MarketLine): number {
  if (!finite(line.total) || line.total <= 0) return ownTotal;
  const shift = sport === 'nhl' ? pricedTotalShift(line) : null;
  if (shift === null) return line.total + V2_PARAMS[sport].totalWeight * (ownTotal - line.total);
  const fair = line.total + shift;
  return fair + NHL_PRICED_TOTAL.weight * (ownTotal - fair);
}

export function forecastV2(sport: V2Sport, own: { home: number; away: number }, line: MarketLine): ForecastV2 {
  const { zRatings } = V2_PARAMS[sport];
  const ownSpread = own.away - own.home, ownTotal = own.home + own.away;
  const win = marketWinProb(sport, line);
  const homeWinProb = win?.p ?? normCdf(-ownSpread / zRatings);
  // The puck line is not a margin forecast; keep our own expected margin for NHL scores.
  const margin = finite(line.spread) && sport !== 'nhl' ? line.spread
    : win ? -invert(homeWinProb, zRatings) : ownSpread;
  const total = totalForecast(sport, ownTotal, line);
  return {
    homeScore: r1(Math.max(0, (total - margin) / 2)), awayScore: r1(Math.max(0, (total + margin) / 2)),
    spread: sport === 'nhl' && finite(line.spread) ? line.spread : finite(line.spread) ? line.spread : Math.round(ownSpread * 2) / 2,
    total: Math.round(total * 100) / 100, homeWinProb, basis: win?.basis ?? 'ratings',
    ratings: { homeScore: r1(own.home), awayScore: r1(own.away) },
  };
}
/** Expected home margin that corresponds to a win probability (bisection on the same normal curve). */
function invert(p: number, z: number): number {
  let lo = -5 * z, hi = 5 * z;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (normCdf(m / z) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

export type Level = 'high' | 'medium' | 'low';
/** Strength of the winner pick. A strong favourite is likely to WIN; that alone is not a good price. */
export const winnerLevel = (p: number): Level => { const q = Math.max(p, 1 - p); return q >= 0.65 ? 'high' : q >= 0.57 ? 'medium' : 'low'; };
