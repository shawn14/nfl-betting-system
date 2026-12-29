/**
 * The tennis board: a forecast for every match Kalshi lists, and the record of the forecasts saved before play.
 *
 * Winner forecast: Kalshi's own price when both players are quoted closely, otherwise our ratings. On past
 * Kalshi matches the price beat the ratings at every level and mixing the two did not help enough to matter,
 * so nothing here claims to beat the price. Evidence: docs/tennis/README.md.
 */
import { MIN_MATCHES, START, applyResult, playerFinder, winChance, type Gender, type RatingBook } from './ratings.ts';
import { SERIES, seriesInfo, seriesOf, type Group, type KalshiMarket, type Milestone } from './kalshi.ts';

export const TENNIS_VERSION = '2026-12-28-t1';
/** Wider than this and the middle of the quote is a guess, not a price. */
export const MAX_SPREAD = 0.1;
const DAY = 86400_000;

export interface Side { name: string; ticker: string; id: string; ask: number | null }
export interface Forecast { a: number; source: 'price' | 'ratings'; savedAt: string; version: string }
export interface Match {
  event: string; group: Group; tournament: string; round: string; start: string | null; started: boolean;
  sides: [Side, Side];
  /** Chance that sides[0] wins, frozen at the start. Null: no usable price and no ratings. */
  forecast: Forecast | null;
  /** What Kalshi says now, also during play. */
  priceNow: number | null;
}
export interface Graded { event: string; group: Group; start: string; names: [string, string]; forecast: Forecast; aWon: boolean; settledAt: string }
export interface Tally { matches: number; wins: number; losses: number; logLoss: number }
interface Saved { group: Group; start: string; names: [string, string]; first: string; forecast: Forecast }
export interface TennisState extends RatingBook {
  updated: string;
  /** Settled markets have been read up to here, per series. */
  settledTo: Record<string, number>;
  /** Results already used, so a repeated read cannot count twice. Event -> settled at. */
  applied: Record<string, number>;
  saved: Record<string, Saved>;
  record: Record<string, Tally>;
  recent: Graded[];
}
export interface TennisBoard {
  generated: string; version: string; since: string | null; matches: Match[]; recent: Graded[];
  record: Record<string, Tally>; failed: string[];
}

export const newState = (book: { through: string; ratings: RatingBook['ratings'] }): TennisState => ({
  updated: '', ratings: { ...book.ratings }, ids: {}, applied: {}, saved: {}, record: {}, recent: [],
  // The seed holds every result through this day; Kalshi's results take over the day after.
  settledTo: Object.fromEntries(Object.keys(SERIES).map(s => [s, Date.parse(book.through) + DAY])),
});

const dollars = (value: string | undefined) => { const n = Number(value); return value && n > 0 && n < 1 ? n : null; };
/** Two markets, two different players. Anything else is not a match we can read. */
function pair(markets: KalshiMarket[]): [KalshiMarket, KalshiMarket] | null {
  const [a, b] = [...markets].sort((x, y) => x.ticker < y.ticker ? -1 : 1);
  return markets.length === 2 && a.yes_sub_title && b.yes_sub_title && a.yes_sub_title !== b.yes_sub_title ? [a, b] : null;
}
export function byEvent(markets: KalshiMarket[]) {
  const events = new Map<string, KalshiMarket[]>();
  for (const m of markets) events.set(m.event_ticker, [...(events.get(m.event_ticker) ?? []), m]);
  return events;
}

/** Fair chance of A from both books: a bid on B is also an offer on A. */
export function fairPrice(a: KalshiMarket, b: KalshiMarket): number | null {
  const bids = [dollars(a.yes_bid_dollars), flip(dollars(b.yes_ask_dollars))].filter(n => n !== null);
  const asks = [dollars(a.yes_ask_dollars), flip(dollars(b.yes_bid_dollars))].filter(n => n !== null);
  if (!bids.length || !asks.length) return null;
  const bid = Math.max(...bids), ask = Math.min(...asks);
  return ask - bid > MAX_SPREAD + 1e-9 || ask < bid - 0.02 ? null : (bid + ask) / 2;
}
const flip = (p: number | null) => p === null ? null : 1 - p;

/** Kalshi's taker fee per $1 contract, before rounding up to the cent on the whole order. */
export const takerFee = (price: number) => 0.07 * price * (1 - price);

const PLAYING = /^(live|in_?progress|started|interrupted|suspended|paused|ended|finished|closed|complete|completed)$/i;
/** `KXITFMATCH-26DEC28ABCXYZ` -> the day in its name, UTC midnight. */
export function tickerDay(event: string): number | null {
  const m = event.match(/-(\d\d)([A-Z]{3})(\d\d)/);
  const day = m ? Date.parse(`${m[3]} ${m[2]} 20${m[1]} UTC`) : NaN;
  return Number.isNaN(day) ? null : day;
}

export function milestoneIndex(milestones: Milestone[]) {
  const index = new Map<string, Milestone>();
  for (const m of milestones) for (const event of [m.details?.main_game_event_ticker, ...(m.primary_event_tickers ?? [])]) if (event) index.set(event, m);
  return index;
}

export function buildMatches(state: TennisState, markets: KalshiMarket[], milestones: Map<string, Milestone>, now: number): { matches: Match[]; unreadable: string[] } {
  const find = playerFinder(state), matches: Match[] = [], unreadable: string[] = [];
  for (const [event, list] of byEvent(markets)) {
    const two = pair(list);
    if (!two) { unreadable.push(event); continue; }
    const [a, b] = two, info = seriesInfo(seriesOf(event)), milestone = milestones.get(event), details = milestone?.details;
    const start = milestone?.start_date && !Number.isNaN(Date.parse(milestone.start_date)) ? new Date(milestone.start_date).toISOString() : null;
    const started = PLAYING.test(details?.status ?? '') || (start !== null && Date.parse(start) <= now);
    const id = (m: KalshiMarket) => m.custom_strike?.tennis_competitor || m.ticker;
    const priceNow = fairPrice(a, b), names: [string, string] = [a.yes_sub_title!, b.yes_sub_title!];
    let forecast: Forecast | null = state.saved[event]?.forecast ?? null;
    if (!started) {
      forecast = priceNow === null ? null : { a: priceNow, source: 'price', savedAt: new Date(now).toISOString(), version: TENNIS_VERSION };
      const gender = info.gender ?? (/^(men|women)$/.test(details?.gender ?? '') ? details!.gender as Gender : null);
      if (!forecast && gender && info.group !== 'Doubles' && a.custom_strike?.tennis_competitor && b.custom_strike?.tennis_competitor) {
        const [ra, rb] = [state.ratings[find(id(a), names[0], gender)], state.ratings[find(id(b), names[1], gender)]];
        if (ra && rb && Math.min(ra[1], rb[1]) >= MIN_MATCHES) forecast = { a: winChance(ra[0], rb[0]), source: 'ratings', savedAt: new Date(now).toISOString(), version: TENNIS_VERSION };
      }
      // Saved only while the start is known and ahead: this copy is what gets graded.
      if (forecast && start) state.saved[event] = { group: info.group, start, names, first: a.ticker, forecast };
      else delete state.saved[event];
    }
    // The start can move earlier after we saved: then the page must not show it as made before play, as in grading.
    else if (forecast && start && Date.parse(forecast.savedAt) >= Date.parse(start)) forecast = null;
    const side = (m: KalshiMarket, i: 0 | 1): Side => ({ name: names[i], ticker: m.ticker, id: id(m), ask: dollars(m.yes_ask_dollars) });
    matches.push({ event, group: info.group, tournament: details?.tournament_name ?? '', round: details?.round ?? '', start, started, sides: [side(a, 0), side(b, 1)], forecast, priceNow });
  }
  const order = (m: Match) => m.start ? Date.parse(m.start) : Infinity;
  return { matches: matches.sort((x, y) => order(x) - order(y) || (x.event < y.event ? -1 : 1)), unreadable };
}

/** Grades saved forecasts and moves the ratings. A match that never started settles at a fair price and counts for neither. */
export function applySettled(state: TennisState, markets: KalshiMarket[], seedThrough: string, milestones: Map<string, Milestone> = new Map()): Graded[] {
  const find = playerFinder(state), graded: Graded[] = [];
  const settledAt = (m: KalshiMarket) => Date.parse(m.settlement_ts ?? '') || 0;
  const events = [...byEvent(markets)].sort((x, y) => settledAt(x[1][0]) - settledAt(y[1][0]) || (x[0] < y[0] ? -1 : 1));
  for (const [event, list] of events) {
    const two = pair(list);
    if (!two || state.applied[event] || !settledAt(two[0])) continue;
    const [a, b] = two, results = `${a.result}/${b.result}`, saved = state.saved[event];
    if (!a.result || !b.result) continue;                     // one side not posted yet: read again next time
    state.applied[event] = settledAt(a);
    delete state.saved[event];
    if (results !== 'yes/no' && results !== 'no/yes') continue;
    const aWon = a.result === 'yes', info = seriesInfo(seriesOf(event)), day = tickerDay(event);
    // The start can move earlier after we saved. A forecast made after the real start is not a forecast.
    const start = milestones.get(event)?.start_date ?? saved?.start;
    if (saved && saved.first === a.ticker && Date.parse(saved.forecast.savedAt) < Date.parse(start!)) {
      const row: Graded = { event, group: saved.group, start: new Date(start!).toISOString(), names: saved.names, forecast: saved.forecast, aWon, settledAt: a.settlement_ts! };
      graded.push(row);
      for (const key of ['all', saved.forecast.source, saved.group]) addToTally(state.record[key] ??= { matches: 0, wins: 0, losses: 0, logLoss: 0 }, row);
    }
    const ids = [a, b].map(m => m.custom_strike?.tennis_competitor);
    if (info.rated && info.gender && ids[0] && ids[1] && day !== null && day > Date.parse(seedThrough)) {
      const [ka, kb] = [find(ids[0], a.yes_sub_title!, info.gender), find(ids[1], b.yes_sub_title!, info.gender)];
      const fresh = (): [number, number] => [START[info.level], 0];
      const [ra, rb] = applyResult(state.ratings[ka] ?? fresh(), state.ratings[kb] ?? fresh(), aWon);
      state.ratings[ka] = [Math.round(ra[0] * 10) / 10, ra[1]]; state.ratings[kb] = [Math.round(rb[0] * 10) / 10, rb[1]];
    }
  }
  state.recent = [...graded].reverse().concat(state.recent).slice(0, 60);
  return graded;
}

function addToTally(t: Tally, { forecast: { a }, aWon }: Graded) {
  const p = Math.min(0.99, Math.max(0.01, aWon ? a : 1 - a));
  t.logLoss = (t.logLoss * t.matches - Math.log(p)) / (t.matches + 1);
  t.matches++;
  if (a !== 0.5) t[(a > 0.5) === aWon ? 'wins' : 'losses']++;   // an exact coin flip is no pick
}

/** Kalshi keeps a postponed match open up to two weeks. */
export function prune(state: TennisState, now: number) {
  for (const [event, at] of Object.entries(state.applied)) if (at < now - 7 * DAY) delete state.applied[event];
  for (const [event, s] of Object.entries(state.saved)) if (Date.parse(s.start) < now - 21 * DAY) delete state.saved[event];
}
