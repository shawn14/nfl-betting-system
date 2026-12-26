import { fetchBlobData } from '@/lib/blob-data';
import { parseEspnPrices, espnOddsUrl } from '@/lib/espn-prices';
import { evInput } from '@/lib/ev-input';
import { evaluateGame, type GameEv, type PredictionLike } from '@/lib/ev-model';

/**
 * Live EV board: every upcoming game with a price, evaluated by the EV rule.
 *
 * Request budget: one ESPN core-odds call per upcoming game (games inside the next 8 days only),
 * and the page shares one result for 5 minutes (`freshCache`), so a busy page costs little more than
 * an idle one. Predictions come from the sport blobs the crons already write (single writer, many readers).
 */
const SPORTS: { sport: string; blob: string; label: string }[] = [
  { sport: 'nfl', blob: 'prediction-matrix-data.json', label: 'NFL' },
  { sport: 'wnba', blob: 'wnba-prediction-data.json', label: 'WNBA' },
  { sport: 'nba', blob: 'nba-prediction-data.json', label: 'NBA' },
  { sport: 'nhl', blob: 'nhl-prediction-data.json', label: 'NHL' },
  { sport: 'cbb', blob: 'cbb-prediction-data.json', label: 'CBB' },
];
const PRICE_TIMEOUT_MS = 5_000;   // a visitor may be waiting on this
const HORIZON_MS = 8 * 24 * 3600 * 1000;
// College can have hundreds of priced games in the window, and the rule gives its forecast no weight: show the next ones.
const MAX_GAMES: Record<string, number> = { cbb: 40 };

interface BlobGame {
  game: { id: string; gameTime: string; status?: string; homeTeam?: { abbreviation: string }; awayTeam?: { abbreviation: string }; homeAbbr?: string; awayAbbr?: string };
  prediction: PredictionLike & { previousTotal?: number | null; predictedHomeScore?: number; predictedAwayScore?: number };
}

export interface BoardRow {
  sport: string;
  label: string;
  id: string;
  home: string;
  away: string;
  gameTime: string;
  provider: string | null;
  ev: GameEv | null;
}

async function pricesFor(sport: string, id: string) {
  try {
    // Not espnFetch: its pause after timeouts is shared with the syncs, and a page visit must not trigger it.
    const res = await fetch(espnOddsUrl(sport, id), { cache: 'no-store', signal: AbortSignal.timeout(PRICE_TIMEOUT_MS) });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return null;
    const json = await res.json();
    return parseEspnPrices(json.items?.[0]);
  } catch {
    return null;
  }
}

export async function buildEvBoard(): Promise<{ rows: BoardRow[]; builtAt: string }> {
  const now = Date.now();
  const perSport = await Promise.all(SPORTS.map(async ({ sport, blob, label }) => {
    const data = await fetchBlobData<{ games?: BlobGame[] }>(blob, { fresh: true });
    const upcoming = (data?.games || []).filter(g => {
      const t = new Date(g.game.gameTime).getTime();
      return g.game.status !== 'final' && t > now && t - now < HORIZON_MS;
    }).sort((a, b) => new Date(a.game.gameTime).getTime() - new Date(b.game.gameTime).getTime()).slice(0, MAX_GAMES[sport] ?? Infinity);
    return Promise.all(upcoming.map(async ({ game, prediction }): Promise<BoardRow> => {
      const px = await pricesFor(sport, game.id);
      const home = game.homeTeam?.abbreviation ?? game.homeAbbr ?? 'HOME', away = game.awayTeam?.abbreviation ?? game.awayAbbr ?? 'AWAY';
      return {
        sport, label, id: game.id, home, away, gameTime: game.gameTime,
        provider: px?.provider ?? null,
        ev: px ? evaluateGame(sport, home, away, evInput(sport, prediction), px.current) : null,
      };
    }));
  }));
  const rows = perSport.flat().sort((a, b) => a.gameTime.localeCompare(b.gameTime));
  return { rows, builtAt: new Date().toISOString() };
}
