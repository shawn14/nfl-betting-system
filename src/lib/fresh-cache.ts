import { unstable_cache } from 'next/cache';

/**
 * A shared cached copy that is never older than `seconds`, even for the first visitor after hours of quiet.
 *
 * `revalidate` alone does not promise that. Next hands out an expired copy once more and refreshes behind
 * it, for pages and for fetches alike, so after a quiet night the first visitor sees last night's prices.
 * Here the time window is part of the key: a new window cannot find the old copy, so that visitor waits
 * for a fresh one.
 *
 * The page must be `force-dynamic` (a prerendered page has the same problem one level up), and `load` must
 * read changing files with `cache: 'no-store'`. Return something small: Next will not store over 2 MB.
 */
export function freshCache<T>(name: string, seconds: number, load: () => Promise<T>): Promise<T> {
  const window = Math.floor(Date.now() / (seconds * 1000));
  // Kept for two windows, so a copy never expires while its own window is still open.
  return unstable_cache(load, [name, String(window)], { revalidate: seconds * 2 })();
}
