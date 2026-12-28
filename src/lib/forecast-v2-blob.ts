/**
 * Applies forecast v2 to what a sport sync publishes, and grades it on forecasts saved BEFORE the start.
 *
 * Each run writes the current forecast (new and old formula) onto the game's odds record until the start.
 * After the final score, that saved forecast is graded: basis "live". Finished games from before v2 went
 * out are rebuilt from the locked pregame line and earlier results only: basis "replay", counted apart.
 */
import seeds from '../data/ratings-seed.json' with { type: 'json' };
import { FORECAST_VERSION, PUBLISHED_VERSIONS, Ratings, forecastV2, winnerLevel, seasonOf, type ForecastV2, type MarketLine, type RatingsSeed, type V2Sport } from './forecast-v2.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- the syncs publish loosely typed JSON */
type Json = Record<string, any>;
const SEEDS = seeds as unknown as Record<V2Sport, RatingsSeed>;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const ms = (x: unknown): number => {
  if (x instanceof Date) return x.getTime();
  if (x && typeof x === 'object' && finite((x as Json)._seconds)) return (x as Json)._seconds * 1000;
  return new Date(x as string).getTime();
};
const BY_ABBR = new Set<V2Sport>(['nfl', 'nhl']);

export interface SavedForecast {
  version: string; at: string; basis: ForecastV2['basis'];
  homeWinProb: number; homeScore: number; awayScore: number; spread: number; total: number;
  vegasSpread: number | null; vegasTotal: number | null;
  old: { homeWinProb: number; spread: number; total: number } | null;
}
/** The old formula's numbers for the same game. */
type PreviousForecast = { homeWinProb: number | null; spread?: number; total?: number };
interface Tally { wins: number; losses: number; winPct: number; logLoss: number | null }
export interface HeadToHead { games: number; since: string | null; current: Tally; previous: Tally }
export interface V2Record { version: string; live: HeadToHead; replay: HeadToHead }

const prob = (x: unknown): number | null => !finite(x) || x < 0 ? null : x <= 1 ? x : x <= 100 ? x / 100 : null;
const lineOf = (o: Json | undefined, r?: Json): MarketLine => ({
  spread: o?.vegasSpread ?? r?.vegasSpread, total: o?.vegasTotal ?? r?.vegasTotal, mlHome: o?.mlHome, mlAway: o?.mlAway,
  overPrice: o?.overPrice, underPrice: o?.underPrice });
const pct = (w: number, l: number) => w + l ? Math.round(w / (w + l) * 1000) / 10 : 0;

function tally(rows: { p: number; won: boolean }[]): Tally {
  let wins = 0, losses = 0, loss = 0;
  for (const { p, won } of rows) {
    if (p !== 0.5) { if ((p > 0.5) === won) wins++; else losses++; }
    loss -= Math.log(Math.min(0.99, Math.max(0.01, won ? p : 1 - p)));
  }
  return { wins, losses, winPct: pct(wins, losses), logLoss: rows.length ? Math.round(loss / rows.length * 1e4) / 1e4 : null };
}
function headToHead(rows: Json[]): HeadToHead {
  const paired = rows.filter(r => r.previousHomeWinProb !== null && r.actualHomeScore !== r.actualAwayScore);
  const of = (f: (r: Json) => number) => tally(paired.map(r => ({ p: f(r), won: r.actualHomeScore > r.actualAwayScore })));
  return { games: paired.length, since: paired.map(r => r.gameTime).sort()[0] ?? null,
    current: of(r => r.homeWinProb), previous: of(r => r.previousHomeWinProb) };
}

export function publishV2(sport: V2Sport, input: { games: Json[]; results: Json[]; odds: Record<string, any>; now?: number }) {
  const now = input.now ?? Date.now();
  const seed = SEEDS[sport], ratings = new Ratings(sport, seed), seedAt = ms(seed.asOf);

  // Finished games, oldest first, once each.
  const seen = new Set<string>();
  const finals = input.results
    .filter(r => r.gameId && finite(r.actualHomeScore) && finite(r.actualAwayScore) && Number.isFinite(ms(r.gameTime)))
    .filter(r => !seen.has(String(r.gameId)) && !!seen.add(String(r.gameId)))
    .sort((a, b) => ms(a.gameTime) - ms(b.gameTime));
  const key = (r: Json, side: 'home' | 'away') => BY_ABBR.has(sport) ? String(r[`${side}Team`]) : String(r[`${side}TeamId`] ?? r[`${side}Team`]);

  const results: Json[] = [];
  for (const r of finals) {
    const at = ms(r.gameTime);
    if (at <= seedAt) continue;                       // already inside the seed; never graded as v2
    const own = ratings.record({ id: String(r.gameId), at, home: key(r, 'home'), away: key(r, 'away'), homeScore: r.actualHomeScore, awayScore: r.actualAwayScore });
    const odds = input.odds[r.gameId], saved = odds?.forecast as SavedForecast | undefined;
    const live = !!saved && PUBLISHED_VERSIONS.includes(saved.version) && ms(saved.at) < at;
    const f = live
      ? { homeWinProb: saved.homeWinProb, homeScore: saved.homeScore, awayScore: saved.awayScore, spread: saved.spread, total: saved.total, basis: saved.basis }
      : forecastV2(sport, own, lineOf(odds, r));
    const line = live ? { spread: saved.vegasSpread, total: saved.vegasTotal } : lineOf(odds, r);
    results.push(gradeRow(r, f, line, live, live ? saved.old : { homeWinProb: prob(r.homeWinProb), spread: r.predictedSpread, total: r.predictedTotal }, new Date(at).toISOString(), live ? saved.version : FORECAST_VERSION));
  }

  const games = input.games.map(entry => {
    const g = entry.game, p = entry.prediction, at = ms(g.gameTime), id = String(g.id);
    if (!Number.isFinite(at)) return entry;
    const abbr = (s: 'home' | 'away') => String(g[`${s}Team`]?.abbreviation ?? g[`${s}Abbr`]);
    const team = (s: 'home' | 'away') => BY_ABBR.has(sport) ? abbr(s) : String(g[`${s}TeamId`]);
    const odds = input.odds[id];
    const started = at <= now || !['scheduled', 'pre'].includes(String(g.status ?? 'scheduled'));
    const saved = odds?.forecast as SavedForecast | undefined;
    let f: Pick<ForecastV2, 'homeWinProb' | 'homeScore' | 'awayScore' | 'spread' | 'total' | 'basis'>;
    if (started && saved && PUBLISHED_VERSIONS.includes(saved.version) && ms(saved.at) < at) f = saved;
    else {
      const graded = started ? results.find(r => r.gameId === g.id) : undefined;
      f = graded ? { homeWinProb: graded.homeWinProb, homeScore: graded.predictedHomeScore, awayScore: graded.predictedAwayScore, spread: graded.predictedSpread, total: graded.predictedTotal, basis: graded.forecastBasis }
        : forecastV2(sport, ratings.predict(team('home'), team('away'), Math.max(at, now)), lineOf(odds, p));
    }
    const oldP = prob(p.homeWinProbability);
    const old = oldP === null ? null : { homeWinProb: oldP, spread: p.predictedSpread, total: p.predictedTotal };
    if (!started) {
      const record: SavedForecast = { version: FORECAST_VERSION, at: new Date(now).toISOString(), basis: f.basis,
        homeWinProb: f.homeWinProb, homeScore: f.homeScore, awayScore: f.awayScore, spread: f.spread, total: f.total,
        vegasSpread: p.vegasSpread ?? null, vegasTotal: p.vegasTotal ?? null, old };
      input.odds[id] = { ...(odds ?? {}), forecast: record };
    }
    // The EV rule and ledger still need the old formula's numbers; after the start, only the saved ones.
    const previous = started && f === saved ? saved.old : old;
    return { ...entry, prediction: { ...p, gameId: id, ...display(sport, f, p), previousSpread: previous?.spread, previousTotal: previous?.total } };
  });

  // The headline record is this season's, live and replay together; `record` keeps them apart.
  const season = seasonOf(sport, now), current = results.filter(r => seasonOf(sport, ms(r.gameTime)) === season);
  const strong = current.filter(r => winnerLevel(r.homeWinProb) === 'high');
  return {
    games, results: current.reverse(), summary: summarise(current), highConvictionSummary: summarise(strong),
    record: { version: FORECAST_VERSION, live: headToHead(current.filter(r => r.gradedFrom === 'live')),
      replay: headToHead(current.filter(r => r.gradedFrom === 'replay')) } satisfies V2Record,
  };
}

/** Everything the pages and the app read. No spread or total pick is published unless the forecast differs from the line. */
function display(sport: V2Sport, f: { homeWinProb: number; homeScore: number; awayScore: number; spread: number; total: number; basis: string }, p: Json) {
  const level = winnerLevel(f.homeWinProb), q = Math.max(f.homeWinProb, 1 - f.homeWinProb);
  const half = (x: number) => Math.round(x * 2) / 2;
  return {
    predictedHomeScore: f.homeScore, predictedAwayScore: f.awayScore, predictedSpread: f.spread, predictedTotal: f.total,
    homeWinProbability: f.homeWinProb, confidence: q, forecastBasis: f.basis,
    spreadEdge: finite(p.vegasSpread) ? half(f.spread - p.vegasSpread) : undefined,
    totalEdge: finite(p.vegasTotal) ? (sport === 'nhl' ? Math.round((f.total - p.vegasTotal) * 10) / 10 : half(f.total - p.vegasTotal)) : undefined,
    mlEdge: Math.round((q - 0.5) * 1000) / 10,
    atsConfidence: 'low', ouConfidence: 'low', mlConfidence: level,
    isAtsBestBet: false, isOuBestBet: false, isMlBestBet: level === 'high', isHighConviction: level === 'high', sixtyPlusFactors: 0,
    conviction: { level: q >= 0.75 ? 'elite' : level === 'medium' ? 'moderate' : level, isHighConviction: level === 'high', expectedWinPct: Math.round(q * 100) },
  };
}

const OLD_PICK_FIELDS = new Set(['spreadPick', 'spreadResult', 'atsResult', 'ouPick', 'ouResult', 'ouVegasResult', 'conviction', 'atsConfidence',
  'ouConfidence', 'mlConfidence', 'isHighConviction', 'spreadEdge', 'sixtyPlusFactors', 'restDays']);

function gradeRow(r: Json, f: { homeWinProb: number; homeScore: number; awayScore: number; spread: number; total: number; basis: string },
  line: MarketLine, live: boolean, previous: PreviousForecast | null, gameTime: string, version: string): Json {
  const h = r.actualHomeScore, a = r.actualAwayScore, total = h + a;
  const pickHome = f.homeWinProb > 0.5;
  const lean = finite(line.total) && line.total > 0 && Math.abs(f.total - line.total) >= 0.05 ? (f.total > line.total ? 'over' : 'under') : undefined;
  const ou = lean === undefined ? undefined : total === line.total ? 'push' : (total > line.total!) === (lean === 'over') ? 'win' : 'loss';
  // Old-formula picks and flags must not ride along on a v2 row.
  const base = Object.fromEntries(Object.entries(r).filter(([k]) => !OLD_PICK_FIELDS.has(k)));
  return { ...base, id: String(r.gameId), gameId: r.gameId, gameTime, modelVersion: version, gradedFrom: live ? 'live' : 'replay', forecastBasis: f.basis,
    predictedHomeScore: f.homeScore, predictedAwayScore: f.awayScore, predictedSpread: f.spread, predictedTotal: f.total,
    homeWinProb: Math.round(f.homeWinProb * 1000) / 1000, previousHomeWinProb: previous?.homeWinProb ?? null,
    previousSpread: previous?.spread, previousTotal: previous?.total,
    vegasSpread: line.spread ?? undefined, vegasTotal: line.total ?? undefined,
    mlPick: pickHome ? 'home' : 'away', mlResult: h === a ? undefined : pickHome === (h > a) ? 'win' : 'loss',
    ...(lean ? { ouPick: lean, ouResult: ou, ouVegasResult: ou } : {}) };
}

function summarise(rows: Json[]) {
  const n = (k: string, v: string) => rows.filter(r => r[k] === v).length;
  const mw = n('mlResult', 'win'), ml = n('mlResult', 'loss'), ow = n('ouVegasResult', 'win'), ol = n('ouVegasResult', 'loss');
  return { totalGames: rows.length,
    spread: { wins: 0, losses: 0, pushes: 0, winPct: 0 },             // no spread picks are made
    moneyline: { wins: mw, losses: ml, winPct: pct(mw, ml) },
    overUnder: { wins: ow, losses: ol, pushes: n('ouVegasResult', 'push'), winPct: pct(ow, ol) } };
}
