import { SERIES, matchMilestones, openMarkets, seriesOf, settledMarkets, type KalshiMarket } from './kalshi.ts';
import { TENNIS_VERSION, applySettled, buildMatches, milestoneIndex, prune, type Graded, type TennisBoard, type TennisState } from './board.ts';

const HOUR = 3600_000;

/** One full read of Kalshi's tennis. Changes `state` in place; the caller stores it only if this returns. */
export async function syncTennis(state: TennisState, previous: TennisBoard | null, seedThrough: string, now = Date.now()): Promise<{ board: TennisBoard; graded: Graded[]; unreadable: string[]; notListed: string[] }> {
  // No start times means no way to know what is still a forecast, so a failed read here stops the sync.
  const list = await matchMilestones(now - 48 * HOUR), milestones = milestoneIndex(list);
  const extra = list.map(m => m.details?.main_game_event_ticker).filter(e => !!e).map(e => seriesOf(e!)).filter(s => /MATCH$|DOUBLES$/.test(s));
  const series = [...new Set([...Object.keys(SERIES), ...extra])];

  const settled: KalshiMarket[] = [], open: KalshiMarket[] = [], failed: string[] = [], settledTo = { ...state.settledTo };
  for (const s of series) {
    try {
      // An hour of overlap, because a result can be posted a little after its own time stamp.
      settled.push(...await settledMarkets(s, (state.settledTo[s] ?? now - 24 * HOUR) - HOUR));
      settledTo[s] = now;
    } catch (error) { console.error(`tennis: results of ${s}`, error); failed.push(`${s} results`); }
    try { open.push(...await openMarkets(s)); }
    catch (error) { console.error(`tennis: prices of ${s}`, error); failed.push(s); }
  }
  if (series.every(s => failed.includes(s))) throw new Error('Kalshi prices could not be read');

  const graded = applySettled(state, settled, seedThrough, milestones);
  state.settledTo = settledTo;
  const { matches, unreadable } = buildMatches(state, open, milestones, now);
  // A series that could not be read keeps what the last board showed, without prices that may have moved.
  const kept = (previous?.matches ?? []).filter(m => failed.includes(seriesOf(m.event)))
    .map(m => ({ ...m, started: m.started || (m.start !== null && Date.parse(m.start) <= now), priceNow: null, sides: m.sides.map(s => ({ ...s, ask: null })) as typeof m.sides }));
  prune(state, now);
  const generated = new Date(now).toISOString();
  state.updated = generated;
  const board: TennisBoard = {
    generated, version: TENNIS_VERSION, since: previous?.since ?? generated, record: state.record, recent: state.recent, failed,
    matches: [...matches, ...kept].sort((x, y) => (x.start ?? '9').localeCompare(y.start ?? '9')),
  };
  // Matches on Kalshi's schedule that are still ahead but not on the board, so a gap in coverage is visible.
  const listed = new Set(board.matches.map(m => m.event));
  const notListed = [...new Set(list.filter(m => Date.parse(m.start_date ?? '') > now).map(m => m.details?.main_game_event_ticker).filter(e => !!e && !listed.has(e)))] as string[];
  return { board, graded, unreadable, notListed };
}

