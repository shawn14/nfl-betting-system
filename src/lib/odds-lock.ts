/**
 * When a game's pregame line freezes. Shared by the NFL, NBA, WNBA and NHL syncs.
 *
 * An odds record can exist with no line in it: forecast v2 saves its pregame forecast there before any
 * book has posted a price. Such a record must never lock, or the sync stops looking for the real line.
 */
export interface LockableOdds { vegasSpread?: number | null; vegasTotal?: number | null; lockedAt?: string }

export const hasLine = (odds: LockableOdds | undefined): boolean => odds?.vegasSpread != null || odds?.vegasTotal != null;

/** 'locked': use the stored line. 'lock-now': stamp it, then use it. 'open': no frozen line yet. */
export function lockState(odds: LockableOdds | undefined, hoursUntilGame: number): 'locked' | 'lock-now' | 'open' {
  if (!hasLine(odds)) return 'open';
  if (odds!.lockedAt) return 'locked';
  return hoursUntilGame <= 1 ? 'lock-now' : 'open';
}
