/**
 * College basketball schedule from ESPN, every Division I game.
 *
 * Without `groups=50` ESPN's scoreboard answers with featured games only (mostly ranked teams): until
 * 2026-12-25 that was 3-10 games a day out of 50-150, and 139 of 363 teams still sat at the starting rating.
 */
export const CBB_SCOREBOARD = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?groups=50&limit=500';

export interface CbbGame {
  id: string; homeTeamId: string; awayTeamId: string; homeScore: number; awayScore: number;
  status: 'scheduled' | 'in_progress' | 'final'; gameTime: string; season?: number;
}
interface Competitor { homeAway?: string; score?: string; team?: { id?: string } }
interface Scoreboard {
  events?: { id: string; date: string; season?: { type?: number; year?: number }; status?: { type?: { name?: string } };
    competitions?: { competitors?: Competitor[] }[] }[];
}
export type GetJson = (url: string) => Promise<unknown>;

export function parseScoreboard(data: unknown, seasonYear?: number): CbbGame[] {
  const games: CbbGame[] = [];
  for (const event of (data as Scoreboard)?.events ?? []) {
    if (event.season?.type === 1) continue; // preseason never counts
    const sides = event.competitions?.[0]?.competitors;
    const home = sides?.find(c => c.homeAway === 'home'), away = sides?.find(c => c.homeAway === 'away');
    if (!home?.team?.id || !away?.team?.id) continue;
    const name = event.status?.type?.name;
    games.push({
      id: event.id, homeTeamId: home.team.id, awayTeamId: away.team.id,
      homeScore: parseInt(home.score || '0'), awayScore: parseInt(away.score || '0'),
      status: name === 'STATUS_FINAL' ? 'final' : name === 'STATUS_IN_PROGRESS' ? 'in_progress' : 'scheduled',
      gameTime: event.date, season: event.season?.year || seasonYear,
    });
  }
  return games;
}

/** Runs `fn` over the items a few at a time, in order of start. Stops starting new ones after `deadline` (epoch ms). */
export async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>, deadline = Infinity): Promise<number> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && Date.now() < deadline) await fn(items[next++]);
  }));
  return items.length - next; // how many were never started
}

/** One scoreboard call per day. Days that could not be read are returned, never silently skipped. */
export async function fetchCbbDays(getJson: GetJson, start: Date, days: number, seasonYear?: number): Promise<{ games: CbbGame[]; failedDays: string[] }> {
  const dates = Array.from({ length: Math.max(0, days) }, (_, i) =>
    new Date(start.getTime() + i * 86400_000).toISOString().slice(0, 10).replace(/-/g, ''));
  const byDay = new Map<string, CbbGame[]>(), failedDays: string[] = [];
  await pool(dates, 6, async date => {
    try {
      byDay.set(date, parseScoreboard(await getJson(`${CBB_SCOREBOARD}&dates=${date}`), seasonYear));
    } catch (error) {
      console.error(`Failed to fetch CBB schedule for ${date}:`, error);
      failedDays.push(date);
    }
  });
  const unique = new Map<string, CbbGame>();
  for (const date of dates) for (const game of byDay.get(date) ?? []) if (!unique.has(game.id)) unique.set(game.id, game);
  return { games: [...unique.values()], failedDays: failedDays.sort() };
}

/** Rebuilding ratings from an incomplete season would bake the holes in, so every reason not to is listed here. */
export function rebuildProblem(season: { games: CbbGame[]; failedDays: string[] }, alreadyGraded: string[]): string | null {
  if (season.failedDays.length) return `${season.failedDays.length} day(s) could not be read: ${season.failedDays.slice(0, 5).join(', ')}`;
  const finals = new Set(season.games.filter(g => g.status === 'final').map(g => g.id));
  if (!finals.size) return 'no finished games came back';
  const missing = alreadyGraded.filter(id => !finals.has(id)).length;
  // A few old games can be withdrawn or renumbered by ESPN; more than 2% means the response is short.
  return missing > alreadyGraded.length * 0.02 ? `${missing} of ${alreadyGraded.length} games already graded are missing` : null;
}
