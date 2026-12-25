/**
 * Did past price flags beat the market's last word? Grades the ledger the odds-board recorder writes.
 *
 * A flag counts only when the sharp price of the same side at the same line was seen again AFTER the flag
 * and close to the start. The recorder fills `closeFair` on the very run that makes the flag, so without
 * this rule a flag whose line then moved away would be graded against the price that created it, and pass
 * every time. Flags that cannot be graded are counted, not dropped quietly.
 */
import { expectedValue, impliedProb } from './fair-value.ts';
import { clustered } from './measurement/core.ts';

export const CLOSE_WINDOW_MS = 90 * 60_000;

export interface GradableFlag {
  sport: string; eventId: string; commence: string; market: string; price: number; ev: number;
  flaggedAt: string; closeFair?: number; closeAt?: string;
}
export interface FlagRecord {
  flagged: number;               // flags on games that have started
  graded: number; games: number;
  claimed: number | null;        // average return promised when flagged
  atClose: number | null;        // average return at the same price, by the last sharp price before the start
  lo: number | null; hi: number | null;   // 95% range, clustered by game
  beatClose: number | null;      // share of flags whose price was better than the last sharp probability
}

export function hasRealClose(e: GradableFlag): boolean {
  if (e.closeFair == null || !e.closeAt) return false;
  const close = Date.parse(e.closeAt), start = Date.parse(e.commence);
  return close > Date.parse(e.flaggedAt) && close < start && start - close <= CLOSE_WINDOW_MS;
}

export function gradeFlags(entries: GradableFlag[], now = Date.now()): FlagRecord {
  const started = entries.filter(e => Date.parse(e.commence) <= now), graded = started.filter(hasRealClose);
  const c = clustered(graded.map(e => ({ game: `${e.sport}:${e.eventId}`, value: expectedValue(e.closeFair!, e.price) })));
  return {
    flagged: started.length, graded: graded.length, games: c.games,
    claimed: graded.length ? graded.reduce((s, e) => s + e.ev, 0) / graded.length : null,
    atClose: c.mean, lo: c.lo, hi: c.hi,
    beatClose: graded.length ? graded.filter(e => e.closeFair! > impliedProb(e.price)).length / graded.length : null,
  };
}
