import { gunzipSync } from 'zlib';
import { shop, propMarkets, type OddsApiEvent, type ShopResult, type SideShop } from '@/lib/line-shop';

/**
 * Reader side of the line-shop board. The cron (api/cron/odds-board-record) is the only writer;
 * pages only read these Blob files, so traffic never reaches The Odds API. Reads here are uncached on
 * purpose: the page caches its result for 5 minutes with `freshCache`.
 */
const BLOB = 'https://0luulmjdaimldet9.public.blob.vercel-storage.com/odds-board';

export interface BoardEvent {
  id: string; sport: string; commence: string; home: string; away: string;
  markets: ShopResult[];
}
export interface Board { version: string; updated: string; sports: Record<string, { fetchedAt: string; events: BoardEvent[] }> }

export interface LedgerEntry {
  key: string; sport: string; eventId: string; commence: string; matchup: string; market: string; line?: number;
  label: string; book: string; price: number; fairProb: number; ev: number; fairSource: string; flaggedAt: string;
  closeFair?: number; closeAt?: string;   // same side, same line, last run before the game
}
export interface Ledger { updated: string; entries: LedgerEntry[] }

async function get<T>(file: string): Promise<T | null> {
  try {
    const r = await fetch(`${BLOB}/${file}?t=${Date.now()}`, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

export const loadBoard = () => get<Board>('latest.json');
export const loadLedger = () => get<Ledger>('ledger.json');

// ---------------------------------------------------------------- NFL player props (no extra credits)


const PROPS = 'https://0luulmjdaimldet9.public.blob.vercel-storage.com/odds-props';

export interface PropFlag { eventId: string; matchup: string; commence: string; snapshotTs: string; books: number; flag: SideShop }

/**
 * Line-shop flags on NFL player props, from the props recorder's latest multi-book snapshot per
 * upcoming game (odds-props/snap, 8 US books, refreshed down to every 15 min near kickoff). Props are
 * where books disagree: replayed on stored snapshots the flags beat the close by +0.6% (z ~12),
 * while NFL sides/totals four days out rarely give a price worth taking (2025 backfill).
 * Fair = leave-one-out consensus (no Pinnacle props in the US feed).
 */
export async function loadPropFlags(now = Date.now()): Promise<{ flags: PropFlag[]; games: number; updated: string | null }> {
  try {
    const idx = await (await fetch(`${PROPS}/index.json?t=${Date.now()}`, { cache: 'no-store' })).json();
    const latest = new Map<string, string>();
    for (const s of (idx.snapshots || []) as { path: string }[]) {
      const m = s.path.match(/-([0-9a-f]{32})\.json\.gz$/);
      if (m && (!latest.has(m[1]) || s.path > latest.get(m[1])!)) latest.set(m[1], s.path);
    }
    // Only the newest ~20 events can still be upcoming; paths sort chronologically.
    const recent = [...latest.values()].sort().slice(-20);
    const payloads = await Promise.all(recent.map(async p => {
      try {
        // A saved snapshot never changes, so an old cached copy of it is still right.
        const r = await fetch(`${PROPS.replace(/\/odds-props$/, '')}/${p}`, { next: { revalidate: 300 } });
        return r.ok ? JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8')) : null;
      } catch { return null; }
    }));
    const flags: PropFlag[] = [];
    let games = 0, updated: string | null = null;
    for (const p of payloads) {
      const e = p?.data as OddsApiEvent | undefined;
      if (!e || Date.parse(e.commence_time) <= now) continue;
      games++;
      if (!updated || p.ts > updated) updated = p.ts;
      for (const tw of propMarkets(e)) {
        const r = shop(tw);
        for (const f of r.flags) flags.push({ eventId: e.id, matchup: `${e.away_team} @ ${e.home_team}`, commence: e.commence_time, snapshotTs: p.ts, books: r.books, flag: f });
      }
    }
    flags.sort((a, b) => b.flag.ev - a.flag.ev);
    return { flags, games, updated };
  } catch {
    return { flags: [], games: 0, updated: null };
  }
}
