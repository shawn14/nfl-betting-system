/**
 * Every ESPN request goes through here so a hanging ESPN cannot eat a whole sync.
 *
 * The syncs ask ESPN for days and games one after another. With no time limit, one stuck connection held
 * the WNBA sync until Vercel killed it at 300 seconds (2026-12-21) and nothing was published. A limit per
 * request is not enough on its own: 50 games x 10 seconds is still a killed sync. So after a few timeouts
 * in a row, requests fail at once for a short while, and each caller falls back the way it already does
 * when ESPN answers with an error (skip that game's line, or keep the last published board).
 */
export const ESPN_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUTS_IN_A_ROW = 3;
export const PAUSE_MS = 60_000;

export class EspnPausedError extends Error {
  constructor(url: string) { super(`ESPN is not responding; skipped ${url}`); this.name = 'EspnPausedError'; }
}

// Counted per host: lines and schedules come from different ones, and one can hang while the other answers.
const hosts = new Map<string, { timeouts: number; pausedUntil: number }>();

export const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === 'TimeoutError';

/** ESPN is hanging, not just answering badly. A schedule read must stop here: a board with days missing is worse than the last full one. */
export const espnHanging = (error: unknown): boolean => isTimeout(error) || error instanceof EspnPausedError;

/** Runs `read` on the response inside the time limit, because a body can hang after the headers arrive. */
export async function espnFetch<T>(url: string, read: (response: Response) => Promise<T>, options: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<T> {
  const name = new URL(url).hostname, host = hosts.get(name) ?? { timeouts: 0, pausedUntil: 0 };
  hosts.set(name, host);
  if (Date.now() < host.pausedUntil) throw new EspnPausedError(url);
  try {
    const response = await fetch(url, { headers: options.headers, signal: AbortSignal.timeout(options.timeoutMs ?? ESPN_TIMEOUT_MS) });
    const value = await read(response);
    host.timeouts = 0;
    return value;
  } catch (error) {
    if (isTimeout(error)) {
      // After a pause the count is still at the limit, so one more timeout pauses again.
      if (++host.timeouts >= MAX_TIMEOUTS_IN_A_ROW) host.pausedUntil = Date.now() + PAUSE_MS;
    } else host.timeouts = 0;             // an answer, even a bad one, means ESPN is not hanging
    throw error;
  }
}

/** Tests only. */
export function resetEspnPause(): void { hosts.clear(); }
