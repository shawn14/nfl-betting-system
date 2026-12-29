import { NextResponse } from 'next/server';
import { BlobNotFoundError, head, put } from '@vercel/blob';
import seed from '@/data/tennis-ratings.json';
import { newState, type TennisBoard, type TennisState } from '@/lib/tennis/board';
import { syncTennis } from '@/lib/tennis/sync';

// Every 10 minutes: read all of Kalshi's tennis matches, save a forecast for each one that has not started,
// and grade the ones that finished. Kalshi's public data only: no key, no paid credits, no trading.
// `?dry=1` does the whole read and stores nothing, which is how a preview is checked against live Kalshi.

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const STATE = 'tennis/state.json', BOARD = 'tennis-prediction-data.json';
const options = { access: 'public' as const, contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 };

/** Null only when the file does not exist. Any other failure stops the sync, or the record would restart from zero. */
async function read<T>(name: string): Promise<T | null> {
  let url: string;
  try { url = (await head(name)).url; }
  catch (error) { if (error instanceof BlobNotFoundError) return null; throw error; }
  const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not read ${name}: ${res.status}`);
  return await res.json() as T;
}

export async function GET(request: Request) {
  const started = Date.now(), dry = new URL(request.url).searchParams.get('dry') === '1';
  try {
    const [stored, previous] = await Promise.all([read<TennisState>(STATE), read<TennisBoard>(BOARD)]);
    if (!dry && stored && started - Date.parse(stored.updated) < 120_000) return NextResponse.json({ ok: true, skipped: 'synced less than 2 minutes ago' });
    const state = stored ?? newState(seed as unknown as Parameters<typeof newState>[0]);
    const { board, graded, unreadable, notListed } = await syncTennis(state, previous, seed.through);
    if (dry) {
      const groups: Record<string, Record<string, number>> = {};
      for (const m of board.matches) {
        const g = groups[m.group] ??= { matches: 0, started: 0, price: 0, ratings: 0, none: 0, noStart: 0 };
        g.matches++; g[m.forecast?.source ?? 'none']++;
        if (m.started) g.started++;
        if (!m.start) g.noStart++;
      }
      const samples = Object.keys(groups).flatMap(g => board.matches.filter(m => m.group === g && !m.started).slice(0, 4));
      return NextResponse.json({ ok: true, dry, groups, ratingMoves: Object.keys(state.applied).length, saved: Object.keys(state.saved).length, graded: graded.length, failed: board.failed, unreadable, notListed, boardBytes: JSON.stringify(board).length, samples, ms: Date.now() - started });
    }
    // The graded rows first: they are the evidence behind the record kept in the state.
    if (graded.length) await put(`tennis/graded/${board.generated.slice(0, 10)}/${board.generated.slice(11, 16).replace(':', '')}.json`, JSON.stringify(graded), options);
    await put(STATE, JSON.stringify(state), options);
    await put(BOARD, JSON.stringify(board), options);
    return NextResponse.json({
      ok: true, matches: board.matches.length, forecasts: board.matches.filter(m => m.forecast).length,
      graded: graded.length, failed: board.failed, unreadable, notListed, ms: Date.now() - started,
    });
  } catch (error) {
    console.error('tennis-sync failed:', error);
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
