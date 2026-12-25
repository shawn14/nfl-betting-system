import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { updateEloAfterGame } from '@/services/elo';
import { Team } from '@/types';
import {
  getSportState,
  setSportState,
  getDocsList,
  getDocsMap,
  saveDocsBatch,
} from '@/services/firestore-admin-store';
import { SportKey } from '@/services/firestore-types';
import { LEGACY_MODEL_VERSION } from '@/lib/model-version';
import { publishV2 } from '@/lib/forecast-v2-blob';
import { forecastProducer } from '@/lib/forecast-provenance';
import { fetchCollegeBasketballOdds, matchGameOdds, type EventOddsMap } from '@/services/odds';
import { fetchCollegeBasketballTeams, fetchESPNCollegeBasketballOdds, fetchEspnJson } from '@/services/espn';
import { CBB_SCOREBOARD, fetchCbbDays, parseScoreboard, pool, rebuildProblem, type CbbGame } from '@/lib/cbb-schedule';
import { CBB_LEAGUE_AVG_PPG, INITIAL_ELO_BY_TIER, getConferenceTier } from '@/types/cbb';
import { newClvAccumulator, addClv, finalizeClv } from '@/lib/clv';

// CBB Constants (optimized via /api/admin/cbb-optimize-params)
const LEAGUE_AVG_PPG = CBB_LEAGUE_AVG_PPG;
const ELO_TO_POINTS = 0.08;  // Optimized from 0.06 → 54.4% ATS (was 52.7%)
const HOME_COURT_ADVANTAGE = 4.5;
// Win-probability calibration. CBB Elo is compressed (362 teams, short season), so the
// raw curve was badly underconfident on home favorites (+15.8pt reliability gap). These
// values recalibrate it; walk-forward validated on 2025-26 (held-out TEST Brier 0.157 ->
// 0.144, gap +11.7 -> ~-3). See scripts/walk-forward.mjs. NOTE: only affects win prob /
// ML / conviction selection — the spread does not use this term.
const ELO_HOME_ADVANTAGE = 160; // was 48
const WIN_PROB_ELO_DIVISOR = 350; // logistic scale; was 400
const SPREAD_REGRESSION = 0.4;
const ELO_CAP = 20;

// What the stored ratings were built from. Any other value (or none) in the sport state triggers ONE rebuild of
// this season's Elo and scoring averages from every finished Division I game. 2026-12-25: featured games only ->
// all of Division I -> the same games also give points for and against.
const RATINGS_COVERAGE = 'division-1+points';
// Results rows sent to the browser. The data route is a serverless response, capped at 4.5 MB.
const MAX_PUBLISHED_RESULTS = 2000;
const ODDS_BUDGET_MS = 100_000; // of the 300 s this route may run

function getSeasonStartDate(seasonYear: number): Date {
  // College basketball season starts in November
  return new Date(Date.UTC(seasonYear - 1, 10, 1)); // November 1
}

function getSeasonEndDate(seasonYear: number): Date {
  // Season ends in April (after NCAA tournament)
  return new Date(Date.UTC(seasonYear, 3, 30)); // April 30
}

interface HistoricalOdds {
  vegasSpread?: number;
  vegasTotal?: number;
  openingSpread?: number;
  openingTotal?: number;
  closingSpread?: number;
  closingTotal?: number;
  lastSeenSpread?: number;
  lastSeenTotal?: number;
  lastUpdatedAt?: string;
  capturedAt?: string;
  lockedAt?: string;
  mlHome?: number;            // latest pregame moneyline (forecast v2)
  mlAway?: number;
  forecast?: unknown;         // forecast saved before the start, graded later
}

interface TeamData {
  id: string;
  name: string;
  abbreviation: string;
  eloRating: number;
  ppg?: number;
  ppgAllowed?: number;
  conference?: string;
  // Season totals from the same games that move the rating; the averages come from these.
  gamesCounted?: number;
  pointsFor?: number;
  pointsAgainst?: number;
}

function addScore(team: TeamData, scored: number, allowed: number) {
  team.gamesCounted = (team.gamesCounted ?? 0) + 1;
  team.pointsFor = (team.pointsFor ?? 0) + scored;
  team.pointsAgainst = (team.pointsAgainst ?? 0) + allowed;
  team.ppg = team.pointsFor / team.gamesCounted;
  team.ppgAllowed = team.pointsAgainst / team.gamesCounted;
}

const espnJson = (url: string) => fetchEspnJson(url, 2, 20_000);

/** Every day from November 1 through today (UTC dates; ESPN's day is US Eastern, which is never ahead). */
async function fetchSeasonToDate(seasonYear: number) {
  const start = getSeasonStartDate(seasonYear);
  const days = Math.min(Math.ceil((Date.now() - start.getTime()) / 86400_000), 180);
  return fetchCbbDays(espnJson, start, days, seasonYear);
}

function predictScore(
  homeElo: number,
  awayElo: number,
  homePPG: number,
  homePPGAllowed: number,
  awayPPG: number,
  awayPPGAllowed: number
): { homeScore: number; awayScore: number; calc: { rawHomeElo: number; rawAwayElo: number; homeOff: number; awayOff: number } } {
  // Regress stats toward league average (NBA pattern)
  const regress = (stat: number) => stat * 0.7 + LEAGUE_AVG_PPG * 0.3;

  const regHomePPG = regress(homePPG);
  const regHomePPGAllowed = regress(homePPGAllowed);
  const regAwayPPG = regress(awayPPG);
  const regAwayPPGAllowed = regress(awayPPGAllowed);

  const baseHomeScore = (regHomePPG + regAwayPPGAllowed) / 2;
  const baseAwayScore = (regAwayPPG + regHomePPGAllowed) / 2;

  // Use Elo DIFFERENCE, not absolute values (critical fix!)
  const eloDiff = homeElo - awayElo;
  let eloAdj = (eloDiff * ELO_TO_POINTS) / 2;
  if (ELO_CAP > 0) {
    eloAdj = Math.max(-ELO_CAP / 2, Math.min(ELO_CAP / 2, eloAdj));
  }

  const homeScore = baseHomeScore + eloAdj + HOME_COURT_ADVANTAGE / 2;
  // Subtracted from the away score (was added until 2026-09-11, which put HOME_COURT_ADVANTAGE on every total and 0 on the spread).
  const awayScore = baseAwayScore - eloAdj - HOME_COURT_ADVANTAGE / 2;

  return {
    homeScore: Math.round(homeScore * 2) / 2,
    awayScore: Math.round(awayScore * 2) / 2,
    calc: {
      rawHomeElo: homeElo,
      rawAwayElo: awayElo,
      homeOff: homeScore,
      awayOff: awayScore,
    },
  };
}

function calculateSpread(homeScore: number, awayScore: number): number {
  const rawSpread = awayScore - homeScore;
  const regressed = rawSpread * SPREAD_REGRESSION;
  return Math.round(regressed * 2) / 2;
}

// CBB Conviction Logic - Optimized from 452 game backtest
// Key findings:
// - Pick Home + Elo 150+: 94.3% (50-3) ELITE
// - Pick Home + Elo 100+: 93.3% (84-6) HIGH
// - Pick Home overall: 90.6% (250-26)
// - Pick Away: 42.9% (73-97) AVOID
function calculateConviction(
  homeTeamAbbr: string,
  awayTeamAbbr: string,
  homeElo: number,
  awayElo: number,
  predictedSpread: number,
  vegasSpread: number | undefined
): { level: 'elite' | 'high' | 'moderate' | 'low'; isHighConviction: boolean; expectedWinPct: number } {
  const eloGap = Math.abs(homeElo - awayElo);
  const eloFavorite = homeElo > awayElo ? 'home' : 'away';

  const vegasFavorite = vegasSpread !== undefined ? (vegasSpread < 0 ? 'home' : 'away') : null;
  const ourPick = predictedSpread < (vegasSpread ?? 0) ? 'home' : 'away';
  const picksVegasFavorite = vegasFavorite !== null && ourPick === vegasFavorite;
  const eloAligned = ourPick === eloFavorite;

  const picksHome = ourPick === 'home';
  const hasEdge = vegasSpread !== undefined && Math.abs(vegasSpread - predictedSpread) >= 2;

  let level: 'elite' | 'high' | 'moderate' | 'low';
  let expectedWinPct: number;

  // DATA-BACKED CONVICTION TIERS (from backtest):
  if (!picksHome) {
    // Picking away team to cover = 42.9% (avoid!)
    level = 'low';
    expectedWinPct = 43;
  } else if (eloGap >= 150) {
    // Pick home + Elo gap 150+ = 94.3% (50-3)
    level = 'elite';
    expectedWinPct = 94;
  } else if (eloGap >= 100) {
    // Pick home + Elo gap 100-150 = 93.3% (84-6)
    level = 'high';
    expectedWinPct = 93;
  } else if (eloGap >= 50 && eloAligned) {
    // Pick home + medium Elo gap + aligned = 77% (estimated)
    level = 'moderate';
    expectedWinPct = 77;
  } else if (picksHome) {
    // Pick home overall = 90.6% but with small gaps, be cautious
    level = 'moderate';
    expectedWinPct = 75;
  } else {
    level = 'low';
    expectedWinPct = 52;
  }

  return {
    level,
    isHighConviction: level === 'elite' || level === 'high',
    expectedWinPct,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const secret = searchParams.get('secret');
  const forceReset = searchParams.get('reset') === 'true';
  const forceInjuries = searchParams.get('forceInjuries') === 'true';
  const parsedSeason = parseInt(searchParams.get('season') || '', 10);
  const backfillDays = parseInt(searchParams.get('backfill') || '7', 10);

  // Vercel Cron triggers this without a secret, matching the other sport syncs
  // (nfl/nba/nhl are open endpoints). Only the destructive reset path requires the secret.
  if (forceReset && secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const logs: string[] = [];
  const log = (msg: string) => {
    console.log(msg);
    logs.push(msg);
  };

  try {
    log('=== CBB Sync Starting ===');
    const sport: SportKey = 'cbb';
    const rawState = await getSportState(sport);

    const todaySchedule = await espnJson(CBB_SCOREBOARD).then(d => parseScoreboard(d)).catch(error => {
      console.error('Failed to fetch CBB schedule:', error);
      return null;
    });
    const fullSchedule = todaySchedule ?? [];
    const scheduleSeasons = fullSchedule.map(g => g.season).filter(Boolean) as number[];
    const inferredSeason = scheduleSeasons.length > 0
      ? Math.max(...scheduleSeasons)
      : rawState?.season || new Date().getFullYear();
    const targetSeason = Number.isFinite(parsedSeason) ? parsedSeason : inferredSeason;
    log(`Target season: ${targetSeason}`);

    const UPCOMING_DAYS = 8;
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const { games: rangeSchedule } = await fetchCbbDays(espnJson, yesterday, UPCOMING_DAYS, targetSeason);
    const currentSchedule = rangeSchedule.length > 0
      ? rangeSchedule
      : fullSchedule.filter(game => game.season === targetSeason);
    // ESPN's edge sometimes blocks us. Keep the last good board instead of publishing an empty one.
    if (todaySchedule === null && currentSchedule.length === 0) throw new Error('ESPN schedule unavailable; keeping the last published predictions');
    const currentSeason = targetSeason;

    const seasonChanged = rawState?.season && rawState.season !== currentSeason;
    const shouldReset = forceReset || seasonChanged;

    if (seasonChanged) {
      log(`Season changed (${rawState?.season} -> ${currentSeason}) - resetting state`);
    }

    log(shouldReset ? 'RESET requested - reprocessing all games' : 'Loading Firestore state...');
    const existingState = shouldReset ? null : rawState;

    const historicalOdds: Record<string, HistoricalOdds> = await getDocsMap<HistoricalOdds>(sport, 'oddsLocks');
    log(`Loaded ${Object.keys(historicalOdds).length} historical odds records`);
    const storedOddsJson = new Map(Object.entries(historicalOdds).map(([id, odds]) => [id, JSON.stringify(odds)]));

    const isFirstRun = !existingState || !existingState.processedGameIds?.length;
    const processedCount = existingState?.processedGameIds?.length || 0;
    log(isFirstRun ? 'First run - will initialize teams' : `Found ${processedCount} processed games`);

    // Build team map
    const teamsMap = new Map<string, TeamData>();

    const existingTeams = shouldReset ? [] : await getDocsList<TeamData>(sport, 'teams');
    let espnTeams: any[] | null = null;
    if (existingTeams.length && !shouldReset) {
      for (const team of existingTeams) {
        // Saving never clears a field, so a team without games would keep its old averages.
        if (team.gamesCounted === 0) team.ppg = team.ppgAllowed = undefined;
        teamsMap.set(team.id, team);
      }
      log(`Loaded ${teamsMap.size} teams with existing Elos from Firestore`);
    } else {
      log('Fetching CBB teams from ESPN...');
      espnTeams = await fetchCollegeBasketballTeams();
      for (const team of espnTeams) {
        if (!team.id) continue;
        teamsMap.set(team.id, {
          id: team.id,
          name: team.name || '',
          abbreviation: team.abbreviation || '',
          eloRating: 1500,  // ALL teams start at 1500 like NBA
          conference: team.conference,
        });
      }
      log(`Fetched ${teamsMap.size} teams with Elo 1500`);
    }

    // Refresh names and conferences each run
    const latestTeams = espnTeams ?? await fetchCollegeBasketballTeams();
    for (const team of latestTeams) {
      if (!team.id) continue;
      const existing = teamsMap.get(team.id);
      if (existing) {
        existing.name = team.name || existing.name;
        existing.abbreviation = team.abbreviation || existing.abbreviation;
        existing.conference = team.conference || existing.conference;
      }
    }

    // Get processed game IDs
    const processedGameIds = new Set<string>(existingState?.processedGameIds || []);

    // Games graded by earlier runs
    const coerceGameTime = (value: any) => {
      if (!value) return value;
      if (typeof value === 'string') return value;
      if (typeof value === 'number') return new Date(value).toISOString();
      if (typeof value === 'object' && typeof value._seconds === 'number') {
        return new Date(value._seconds * 1000).toISOString();
      }
      return value;
    };

    const existingResults = shouldReset
      ? []
      : (await getDocsList<any>(sport, 'results')).map(r => ({
        ...r,
        gameId: r.gameId || r.id,
        gameTime: coerceGameTime(r.gameTime),
      }));

    const gradedIds = new Set<string>(existingResults.map((r: any) => String(r.gameId)));

    // Fetch games
    const allGames: CbbGame[] = currentSchedule;
    let completedGames: CbbGame[];

    // The first run, a reset, and a change in which games count all rate the whole season again, in order.
    let rebuild = isFirstRun || existingState?.ratingsCoverage !== RATINGS_COVERAGE;
    if (rebuild) {
      const seasonStart = getSeasonStartDate(targetSeason).getTime();
      const season = await fetchSeasonToDate(targetSeason);
      const gradedThisSeason = existingResults.filter((r: any) => new Date(r.gameTime).getTime() >= seasonStart).map((r: any) => String(r.gameId));
      const problem = rebuildProblem(season, gradedThisSeason);
      if (problem && isFirstRun) throw new Error(`Season schedule incomplete (${problem}); keeping the last published predictions`);
      if (problem) {
        log(`Ratings rebuild postponed to the next run: ${problem}`);
        rebuild = false;
      } else {
        completedGames = season.games.filter(g => g.status === 'final');
        for (const team of latestTeams) {
          if (team.id && !teamsMap.has(team.id)) teamsMap.set(team.id, { ...team, name: team.name || '', abbreviation: team.abbreviation || '' });
        }
        for (const team of teamsMap.values()) {
          Object.assign(team, { eloRating: 1500, gamesCounted: 0, pointsFor: 0, pointsAgainst: 0, ppg: undefined, ppgAllowed: undefined });
        }
        processedGameIds.clear();
        log(`Rebuilding ratings from ${completedGames.length} finished games since ${new Date(seasonStart).toISOString().slice(0, 10)}`);
      }
    }
    if (!rebuild) {
      const backfillStart = new Date();
      backfillStart.setDate(backfillStart.getDate() - backfillDays);
      const { games: backfill } = await fetchCbbDays(espnJson, backfillStart, backfillDays + 1, targetSeason);
      completedGames = [...new Map([...allGames, ...backfill].filter(g => g.status === 'final').map(g => [g.id, g])).values()];
    }
    log(`Found ${allGames.filter(g => g.status !== 'final').length} upcoming + ${completedGames!.length} completed`);

    // Process completed games: Predict FIRST, then update Elo (NBA pattern)
    const sortedCompleted = completedGames!
      .filter(g => !processedGameIds.has(g.id))
      .sort((a, b) => new Date(a.gameTime).getTime() - new Date(b.gameTime).getTime());

    log(`Processing ${sortedCompleted.length} completed games for Elo...`);

    // Backtest accumulators (carry forward from previous runs)
    let spreadWins = existingState?.backtestSummary?.spread?.wins || 0;
    let spreadLosses = existingState?.backtestSummary?.spread?.losses || 0;
    let spreadPushes = existingState?.backtestSummary?.spread?.pushes || 0;
    let mlWins = existingState?.backtestSummary?.moneyline?.wins || 0;
    let mlLosses = existingState?.backtestSummary?.moneyline?.losses || 0;
    let ouWins = existingState?.backtestSummary?.overUnder?.wins || 0;
    let ouLosses = existingState?.backtestSummary?.overUnder?.losses || 0;
    let ouPushes = existingState?.backtestSummary?.overUnder?.pushes || 0;

    const newBacktestResults: unknown[] = [];

    for (const game of sortedCompleted) {
      if (game.homeScore === undefined || game.awayScore === undefined) continue;
      if (!game.id || !game.homeTeamId || !game.awayTeamId) continue;

      const homeTeam = teamsMap.get(game.homeTeamId);
      const awayTeam = teamsMap.get(game.awayTeamId);
      if (!homeTeam || !awayTeam) continue;

      const homeElo = homeTeam.eloRating;
      const awayElo = awayTeam.eloRating;

      // Every result moves the ratings. Only games published with a line are graded, once each, so
      // the record keeps meaning "games we forecast".
      const storedOdds = historicalOdds[game.id];
      if (!gradedIds.has(game.id) && storedOdds?.vegasSpread !== undefined && storedOdds?.vegasTotal !== undefined) {
        // STEP 1: Make prediction BEFORE updating Elo
        const { homeScore: predHome, awayScore: predAway } = predictScore(
          homeElo, awayElo,
          homeTeam.ppg || LEAGUE_AVG_PPG, homeTeam.ppgAllowed || LEAGUE_AVG_PPG,
          awayTeam.ppg || LEAGUE_AVG_PPG, awayTeam.ppgAllowed || LEAGUE_AVG_PPG
        );

        const predictedSpread = calculateSpread(predHome, predAway);
        const predictedTotal = predHome + predAway;
        const adjustedHomeElo = homeElo + ELO_HOME_ADVANTAGE;
        const homeWinProb = 1 / (1 + Math.pow(10, (awayElo - adjustedHomeElo) / WIN_PROB_ELO_DIVISOR));

        // STEP 2: Compare prediction to actual outcome
        const actualHomeScore = game.homeScore;
        const actualAwayScore = game.awayScore;
        const actualSpread = actualAwayScore - actualHomeScore;
        const actualTotal = actualHomeScore + actualAwayScore;
        const homeWon = actualHomeScore > actualAwayScore;

        // Internal spread prediction results
        const spreadPick = predictedSpread < 0 ? 'home' : 'away';
        const mlPick = homeWinProb > 0.5 ? 'home' : 'away';

        let spreadResult: 'win' | 'loss' | 'push';
        if (spreadPick === 'home') {
          spreadResult = actualSpread < predictedSpread ? 'win' : actualSpread > predictedSpread ? 'loss' : 'push';
        } else {
          spreadResult = actualSpread > predictedSpread ? 'win' : actualSpread < predictedSpread ? 'loss' : 'push';
        }

        const mlResult = (mlPick === 'home' && homeWon) || (mlPick === 'away' && !homeWon) ? 'win' : 'loss';

        // O/U pick based on CBB average total (~144)
        const ouPickActual: 'over' | 'under' = predictedTotal > 144 ? 'over' : 'under';
        let ouResult: 'win' | 'loss' | 'push';
        if (ouPickActual === 'over') {
          ouResult = actualTotal > 144 ? 'win' : actualTotal < 144 ? 'loss' : 'push';
        } else {
          ouResult = actualTotal < 144 ? 'win' : actualTotal > 144 ? 'loss' : 'push';
        }

        // Update counters
        if (spreadResult === 'win') spreadWins++;
        else if (spreadResult === 'loss') spreadLosses++;
        else spreadPushes++;
        if (mlResult === 'win') mlWins++;
        else mlLosses++;
        if (ouResult === 'win') ouWins++;
        else if (ouResult === 'loss') ouLosses++;
        else ouPushes++;

        // Get Vegas odds from historical storage
        const vegasSpread = storedOdds?.vegasSpread;
        const vegasTotal = storedOdds?.vegasTotal;

        // Calculate ATS result vs Vegas (if available)
        let atsResult: 'win' | 'loss' | 'push' | undefined;
        if (vegasSpread !== undefined) {
          const pickHome = predictedSpread < vegasSpread;
          if (pickHome) {
            atsResult = actualSpread < vegasSpread ? 'win' : actualSpread > vegasSpread ? 'loss' : 'push';
          } else {
            atsResult = actualSpread > vegasSpread ? 'win' : actualSpread < vegasSpread ? 'loss' : 'push';
          }
        }

        // Calculate O/U result vs Vegas (if available)
        let ouVegasResult: 'win' | 'loss' | 'push' | undefined;
        if (vegasTotal !== undefined && vegasTotal > 0) {
          const pickOver = predictedTotal > vegasTotal;
          if (pickOver) {
            ouVegasResult = actualTotal > vegasTotal ? 'win' : actualTotal < vegasTotal ? 'loss' : 'push';
          } else {
            ouVegasResult = actualTotal < vegasTotal ? 'win' : actualTotal > vegasTotal ? 'loss' : 'push';
          }
        }

        const absVegasSpread = vegasSpread !== undefined ? Math.abs(vegasSpread) : 0;
        const eloDiff = Math.abs(homeElo - awayElo);
        const isLargeSpread = absVegasSpread >= 10;
        const isSmallSpread = absVegasSpread > 0 && absVegasSpread <= 3;

        // Calculate conviction for ALL games (not just those with Vegas spreads)
        // The conviction logic is primarily based on Elo gaps and pick direction
        const conviction = calculateConviction(homeTeam.abbreviation, awayTeam.abbreviation, homeElo, awayElo, predictedSpread, vegasSpread);

        // Calculate ouConfidence and mlConfidence for backtest
        const totalEdge = vegasTotal !== undefined ? Math.abs(predictedTotal - vegasTotal) : 0;
        let ouConf: 'high' | 'medium' | 'low' = 'medium';
        if (totalEdge >= 7) ouConf = 'high'; // raised 5->7: CBB totals edge validated OOS at >=7 (68.6%, z=2.7)
        else if (totalEdge >= 3) ouConf = 'medium';
        else ouConf = 'low';

        const mlEdge = Math.abs(homeWinProb - 0.5) * 100;
        let mlConf: 'high' | 'medium' | 'low' = 'medium';
        if (mlEdge >= 15) mlConf = 'high';
        else if (mlEdge >= 7) mlConf = 'medium';
        else mlConf = 'low';

        // Build backtest result object
        newBacktestResults.push({
          gameId: game.id,
          gameTime: game.gameTime || '',
          homeTeam: homeTeam.abbreviation,
          awayTeam: awayTeam.abbreviation,
          homeTeamId: homeTeam.id,
          awayTeamId: awayTeam.id,
          homeElo,
          awayElo,
          predictedHomeScore: predHome,
          predictedAwayScore: predAway,
          predictedSpread: Math.round(predictedSpread * 2) / 2,
          predictedTotal: Math.round(predictedTotal * 2) / 2,
          homeWinProb: Math.round(homeWinProb * 100) / 100,
          actualHomeScore,
          actualAwayScore,
          actualSpread,
          actualTotal,
          homeWon,
          spreadPick,
          spreadResult,
          mlPick,
          mlResult,
          ouPick: ouPickActual,
          ouResult,
          vegasSpread,
          vegasTotal,
          atsResult,
          modelVersion: LEGACY_MODEL_VERSION,
          ouVegasResult,
          isLargeSpread,
          isSmallSpread,
          eloDiff: Math.round(eloDiff),
          atsConfidence: conviction.level,
          mlConfidence: mlConf,
          ouConfidence: ouConf,
          conviction: {
            level: conviction.level,
            isHighConviction: conviction.isHighConviction,
            expectedWinPct: conviction.expectedWinPct,
          },
        });

      }

      // STEP 3: NOW update Elo for next game
      const { homeNewElo, awayNewElo } = updateEloAfterGame(
        { id: game.homeTeamId, eloRating: homeElo } as Team,
        { id: game.awayTeamId, eloRating: awayElo } as Team,
        game.homeScore,
        game.awayScore
      );
      homeTeam.eloRating = homeNewElo;
      awayTeam.eloRating = awayNewElo;
      // Before the first rebuild there are no totals to add to.
      if (homeTeam.gamesCounted !== undefined) addScore(homeTeam, game.homeScore, game.awayScore);
      if (awayTeam.gamesCounted !== undefined) addScore(awayTeam, game.awayScore, game.homeScore);

      processedGameIds.add(game.id);
    }

    log(`Rated ${sortedCompleted.length} games, graded ${newBacktestResults.length}. Spread: ${spreadWins}-${spreadLosses}`);

    // Enrich existing results with latest Vegas odds
    const enrichedExistingResults = existingResults.map((r: any) => {
      const storedOdds = historicalOdds[r.gameId];
      const vegasSpread = storedOdds?.vegasSpread ?? r.vegasSpread;
      const vegasTotal = storedOdds?.vegasTotal ?? r.vegasTotal;

      // Recalculate ATS result if needed
      let atsResult: 'win' | 'loss' | 'push' | undefined = r.atsResult;
      if (!atsResult && vegasSpread !== undefined && r.actualSpread !== undefined && r.predictedSpread !== undefined) {
        const pickHome = r.predictedSpread < vegasSpread;
        if (pickHome) {
          atsResult = r.actualSpread < vegasSpread ? 'win' : r.actualSpread > vegasSpread ? 'loss' : 'push';
        } else {
          atsResult = r.actualSpread > vegasSpread ? 'win' : r.actualSpread < vegasSpread ? 'loss' : 'push';
        }
      }

      let ouVegasResult = r.ouVegasResult;
      if (!ouVegasResult && vegasTotal !== undefined && vegasTotal > 0 && r.actualTotal !== undefined && r.predictedTotal !== undefined) {
        const pickOver = r.predictedTotal > vegasTotal;
        if (pickOver) {
          ouVegasResult = r.actualTotal > vegasTotal ? 'win' : r.actualTotal < vegasTotal ? 'loss' : 'push';
        } else {
          ouVegasResult = r.actualTotal < vegasTotal ? 'win' : r.actualTotal > vegasTotal ? 'loss' : 'push';
        }
      }

      return {
        ...r,
        vegasSpread,
        vegasTotal,
        atsResult,
        ouVegasResult,
      };
    });

    // Deduplicate by gameId
    const seenGameIds = new Set<string>();
    const allBacktestResults = [
      ...newBacktestResults,
      ...enrichedExistingResults,
    ].filter((r: any) => {
      if (seenGameIds.has(r.gameId)) return false;
      seenGameIds.add(r.gameId);
      return true;
    });

    log(`Total backtest results: ${allBacktestResults.length} games`);

    // Fetch live odds from The Odds API (for live page display only)
    let oddsApiData: EventOddsMap | null = null;
    try {
      if (process.env.NEXT_PUBLIC_ODDS_API_KEY) {
        oddsApiData = await fetchCollegeBasketballOdds();
        log(`Fetched live odds from The Odds API for ${oddsApiData.size} games`);
      }
    } catch (error) {
      log(`Warning: Failed to fetch The Odds API data: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }

    // Generate predictions
    const upcomingGames = allGames.filter(g => g.status !== 'final');
    const gamesWithPredictions = [];
    let oddsFetched = 0;

    // Pregame lines, soonest games first, a few at a time. Never after the start: ESPN then returns the live line.
    const espnLines = new Map<string, Awaited<ReturnType<typeof fetchESPNCollegeBasketballOdds>>>();
    const needLine = allGames
      .filter(g => g.status === 'scheduled' && new Date(g.gameTime).getTime() > Date.now() && !historicalOdds[g.id]?.lockedAt
        && teamsMap.has(g.homeTeamId) && teamsMap.has(g.awayTeamId))
      .sort((a, b) => new Date(a.gameTime).getTime() - new Date(b.gameTime).getTime());
    const linesSkipped = await pool(needLine, 10, async game => {
      espnLines.set(game.id, await fetchESPNCollegeBasketballOdds(game.id));
    }, Date.now() + ODDS_BUDGET_MS);
    if (linesSkipped) log(`Ran out of time for ${linesSkipped} lines; the latest games keep their stored ones`);

    for (const game of allGames) {
      if (!game.id || !game.homeTeamId || !game.awayTeamId) continue;
      const homeTeam = teamsMap.get(game.homeTeamId);
      const awayTeam = teamsMap.get(game.awayTeamId);
      if (!homeTeam || !awayTeam) continue;

      // Get ESPN odds for this game (used for predictions)
      let vegasSpread: number | undefined;
      let vegasTotal: number | undefined;
      const gameTime = new Date(game.gameTime || '');
      const now = new Date();
      const hoursUntilGame = (gameTime.getTime() - now.getTime()) / (1000 * 60 * 60);

      let existingOdds = historicalOdds[game.id];
      const shouldLockNow = existingOdds && hoursUntilGame <= 1 && !existingOdds.lockedAt;
      const oddsAreLocked = existingOdds?.lockedAt !== undefined;

      if (shouldLockNow) {
        existingOdds.lockedAt = new Date().toISOString();
        existingOdds.closingSpread = existingOdds.lastSeenSpread ?? existingOdds.vegasSpread;
        existingOdds.closingTotal = existingOdds.lastSeenTotal ?? existingOdds.vegasTotal;
        vegasSpread = existingOdds.vegasSpread;
        vegasTotal = existingOdds.vegasTotal;
      } else if (oddsAreLocked) {
        vegasSpread = existingOdds.vegasSpread;
        vegasTotal = existingOdds.vegasTotal;
      } else {
        const espnOdds = espnLines.get(game.id);
        if (espnOdds && (espnOdds.homeSpread !== undefined || espnOdds.total !== undefined)) {
          vegasSpread = espnOdds.homeSpread;
          vegasTotal = espnOdds.total;
          oddsFetched++;
          const nowIso = new Date().toISOString();
          const existing = historicalOdds[game.id];
          if (existing) {
            if (existing.openingSpread === undefined) {
              existing.openingSpread = vegasSpread;
              existing.openingTotal = vegasTotal;
            }
            existing.vegasSpread = vegasSpread;
            existing.vegasTotal = vegasTotal;
            if (espnOdds.homeML !== undefined && espnOdds.awayML !== undefined) { existing.mlHome = espnOdds.homeML; existing.mlAway = espnOdds.awayML; }
            existing.lastSeenSpread = vegasSpread;
            existing.lastSeenTotal = vegasTotal;
            existing.lastUpdatedAt = nowIso;
          } else {
            historicalOdds[game.id] = {
              vegasSpread,
              vegasTotal,
              openingSpread: vegasSpread,
              openingTotal: vegasTotal,
              lastSeenSpread: vegasSpread,
              lastSeenTotal: vegasTotal,
              lastUpdatedAt: nowIso,
              capturedAt: nowIso,
              mlHome: espnOdds.homeML,
              mlAway: espnOdds.awayML,
            };
          }
          existingOdds = historicalOdds[game.id];
        } else {
          // One failed request must not drop a game that already has a line.
          vegasSpread = existingOdds?.vegasSpread;
          vegasTotal = existingOdds?.vegasTotal;
        }
      }

      // Only generate predictions for games with ESPN odds
      if (vegasSpread === undefined || vegasTotal === undefined) {
        continue;
      }

      const { homeScore: predHome, awayScore: predAway, calc } = predictScore(
        homeTeam.eloRating, awayTeam.eloRating,
        homeTeam.ppg || LEAGUE_AVG_PPG, homeTeam.ppgAllowed || LEAGUE_AVG_PPG,
        awayTeam.ppg || LEAGUE_AVG_PPG, awayTeam.ppgAllowed || LEAGUE_AVG_PPG
      );

      const adjustedHomeElo = homeTeam.eloRating + ELO_HOME_ADVANTAGE;
      const homeWinProb = 1 / (1 + Math.pow(10, (awayTeam.eloRating - adjustedHomeElo) / WIN_PROB_ELO_DIVISOR));

      const predictedSpread = calculateSpread(predHome, predAway);
      const predictedTotal = predHome + predAway;

      const absVegasSpread = Math.abs(vegasSpread);
      const eloDiff = Math.abs(homeTeam.eloRating - awayTeam.eloRating);
      const isLargeSpread = absVegasSpread >= 10;
      const isSmallSpread = absVegasSpread <= 3;

      const conviction = calculateConviction(
        homeTeam.abbreviation,
        awayTeam.abbreviation,
        homeTeam.eloRating,
        awayTeam.eloRating,
        predictedSpread,
        vegasSpread
      );

      const totalEdge = Math.abs(predictedTotal - vegasTotal);
      let ouConfidence: 'high' | 'medium' | 'low' = 'medium';
      if (totalEdge >= 7) ouConfidence = 'high'; // raised 5->7 (validated OOS)
      else if (totalEdge >= 3) ouConfidence = 'medium';
      else ouConfidence = 'low';

      const mlEdge = Math.abs(homeWinProb - 0.5) * 100;
      let mlConfidence: 'high' | 'medium' | 'low' = 'medium';
      if (mlEdge >= 15) mlConfidence = 'high';
      else if (mlEdge >= 7) mlConfidence = 'medium';
      else mlConfidence = 'low';

      let lineMovement = existingOdds ? {
        openingSpread: existingOdds.openingSpread,
        openingTotal: existingOdds.openingTotal,
        closingSpread: existingOdds.closingSpread,
        closingTotal: existingOdds.closingTotal,
        lastSeenSpread: existingOdds.lastSeenSpread,
        lastSeenTotal: existingOdds.lastSeenTotal,
        lastUpdatedAt: existingOdds.lastUpdatedAt,
      } : undefined;

      if (lineMovement) {
        for (const key of Object.keys(lineMovement)) {
          if (lineMovement[key as keyof typeof lineMovement] === undefined) {
            delete lineMovement[key as keyof typeof lineMovement];
          }
        }
        if (Object.keys(lineMovement).length === 0) {
          lineMovement = undefined;
        }
      }

      // Match with The Odds API data for live page display
      // A quote belongs to this exact event, never merely to either participant.
      const liveOddsData = matchGameOdds(oddsApiData, {
        sport: 'cbb', home: homeTeam.name, away: awayTeam.name, commence: game.gameTime,
      });

      gamesWithPredictions.push({
        game: {
          id: game.id,
          homeTeamId: homeTeam.id,
          awayTeamId: awayTeam.id,
          home: homeTeam.name,
          away: awayTeam.name,
          homeAbbr: homeTeam.abbreviation,
          awayAbbr: awayTeam.abbreviation,
          homeTeam: { id: homeTeam.id, name: homeTeam.name, abbreviation: homeTeam.abbreviation },
          awayTeam: { id: awayTeam.id, name: awayTeam.name, abbreviation: awayTeam.abbreviation },
          homeScore: game.homeScore,
          awayScore: game.awayScore,
          homeConference: homeTeam.conference,
          awayConference: awayTeam.conference,
          status: game.status,
          gameTime: game.gameTime,
        },
        prediction: {
          forecastProducer: forecastProducer(process.env.VERCEL_GIT_COMMIT_SHA),
          predictedHomeScore: predHome,
          predictedAwayScore: predAway,
          predictedSpread,
          predictedTotal,
          vegasSpread,
          vegasTotal,
          spreadEdge: predictedSpread - vegasSpread,
          totalEdge: predictedTotal - vegasTotal,
          homeWinProbability: Math.round(homeWinProb * 100),
          atsConfidence: conviction.level,
          mlConfidence,
          ouConfidence,
          conviction: {
            level: conviction.level,
            isHighConviction: conviction.isHighConviction,
            expectedWinPct: conviction.expectedWinPct,
          },
          elo: {
            home: homeTeam.eloRating,
            away: awayTeam.eloRating,
            diff: eloDiff,
          },
          lineMovement,
          ...(liveOddsData ? { liveOdds: liveOddsData } : {}),
        },
      });
    }

    log(`Generated ${gamesWithPredictions.length} predictions (fetched ${oddsFetched} ESPN odds)`);

    // Calculate high conviction stats from backtest results
    const spreadTotal = spreadWins + spreadLosses;
    const mlTotal = mlWins + mlLosses;
    const ouTotal = ouWins + ouLosses;

    let atsWins = 0, atsLosses = 0, atsPushes = 0;
    let ouVegasWins = 0, ouVegasLosses = 0, ouVegasPushes = 0;
    let mlWinsTotal = 0, mlLossesTotal = 0;
    let hiAtsW = 0, hiAtsL = 0, hiAtsP = 0;
    let hiOuW = 0, hiOuL = 0, hiOuP = 0;
    let hiMlW = 0, hiMlL = 0;
    const clvAcc = newClvAccumulator();

    for (const r of allBacktestResults as any[]) {
      addClv(clvAcc, r, historicalOdds[r.gameId]);
      // Overall ATS / O-U / ML vs Vegas (only games with a stored line contribute)
      if (r.atsResult) {
        if (r.atsResult === 'win') atsWins++;
        else if (r.atsResult === 'loss') atsLosses++;
        else atsPushes++;
      }
      if (r.ouVegasResult) {
        if (r.ouVegasResult === 'win') ouVegasWins++;
        else if (r.ouVegasResult === 'loss') ouVegasLosses++;
        else ouVegasPushes++;
      }
      if (r.mlResult) {
        if (r.mlResult === 'win') mlWinsTotal++;
        else mlLossesTotal++;
      }

      // High conviction ATS - ONLY count games with actual Vegas spreads
      const isHighConvictionATS = r.atsConfidence === 'elite' || r.atsConfidence === 'high';
      if (isHighConvictionATS && r.atsResult) {
        if (r.atsResult === 'win') hiAtsW++;
        else if (r.atsResult === 'loss') hiAtsL++;
        else if (r.atsResult === 'push') hiAtsP++;
      }

      // High conviction O/U - ONLY count games with actual Vegas totals
      const isHighConvictionOU = r.ouConfidence === 'high';
      if (isHighConvictionOU && r.ouVegasResult) {
        if (r.ouVegasResult === 'win') hiOuW++;
        else if (r.ouVegasResult === 'loss') hiOuL++;
        else if (r.ouVegasResult === 'push') hiOuP++;
      }

      // High conviction ML - use mlConfidence field
      const isHighConvictionML = r.mlConfidence === 'high';
      if (isHighConvictionML && r.mlResult) {
        if (r.mlResult === 'win') hiMlW++;
        else hiMlL++;
      }
    }

    const atsTotal = atsWins + atsLosses;
    const ouVegasTotal = ouVegasWins + ouVegasLosses;
    const mlVegasTotal = mlWinsTotal + mlLossesTotal;
    const hiAtsTotal = hiAtsW + hiAtsL;
    const hiOuTotal = hiOuW + hiOuL;
    const hiMlTotal = hiMlW + hiMlL;

    log(`Backtest: ATS ${spreadWins}-${spreadLosses}-${spreadPushes} (${spreadTotal > 0 ? Math.round((spreadWins / spreadTotal) * 1000) / 10 : 0}%), ML ${mlWins}-${mlLosses} (${mlTotal > 0 ? Math.round((mlWins / mlTotal) * 1000) / 10 : 0}%), O/U ${ouWins}-${ouLosses}-${ouPushes} (${ouTotal > 0 ? Math.round((ouWins / ouTotal) * 1000) / 10 : 0}%)`);

    // Save to Vercel Blob
    const teams = Array.from(teamsMap.values())
      .sort((a, b) => b.eloRating - a.eloRating)
      .map(t => ({
        id: t.id,
        name: t.name,
        abbreviation: t.abbreviation,
        eloRating: Math.round(t.eloRating),
        ppg: t.ppg,
        ppgAllowed: t.ppgAllowed,
        conference: t.conference,
      }));

    const blobData = {
      generated: new Date().toISOString(),
      teams,
      games: gamesWithPredictions.sort((a, b) =>
        new Date(a.game.gameTime || 0).getTime() - new Date(b.game.gameTime || 0).getTime()
      ),
      recentGames: [...allBacktestResults]
        .sort((a: any, b: any) => new Date(b.gameTime).getTime() - new Date(a.gameTime).getTime())
        .slice(0, 10),
      backtest: {
        summary: {
          totalGames: processedGameIds.size,
          spread: {
            wins: atsWins,
            losses: atsLosses,
            pushes: atsPushes,
            winPct: atsTotal > 0 ? Math.round((atsWins / atsTotal) * 1000) / 10 : 0,
          },
          moneyline: {
            wins: mlWinsTotal,
            losses: mlLossesTotal,
            winPct: mlVegasTotal > 0 ? Math.round((mlWinsTotal / mlVegasTotal) * 1000) / 10 : 0,
          },
          overUnder: {
            wins: ouVegasWins,
            losses: ouVegasLosses,
            pushes: ouVegasPushes,
            winPct: ouVegasTotal > 0 ? Math.round((ouVegasWins / ouVegasTotal) * 1000) / 10 : 0,
          },
        },
        highConvictionSummary: {
          spread: {
            wins: hiAtsW,
            losses: hiAtsL,
            pushes: hiAtsP,
            winPct: hiAtsTotal > 0 ? Math.round((hiAtsW / hiAtsTotal) * 1000) / 10 : 0,
          },
          moneyline: {
            wins: hiMlW,
            losses: hiMlL,
            winPct: hiMlTotal > 0 ? Math.round((hiMlW / hiMlTotal) * 1000) / 10 : 0,
          },
          overUnder: {
            wins: hiOuW,
            losses: hiOuL,
            pushes: hiOuP,
            winPct: hiOuTotal > 0 ? Math.round((hiOuW / hiOuTotal) * 1000) / 10 : 0,
          },
        },
        clvSummary: finalizeClv(clvAcc),
        results: allBacktestResults.filter((r: any) => {
          // Only include current season games
          const gameDate = new Date(r.gameTime);
          const seasonStart = new Date(currentSeason - 1, 10, 1); // November 1
          return gameDate >= seasonStart;
        }),
      },
    };

    // Forecast v2: replaces what is published; Firestore keeps the old formula's rows for comparison.
    const legacySummary = blobData.backtest.summary;
    const v2 = publishV2('cbb', { games: gamesWithPredictions, results: allBacktestResults as any[], odds: historicalOdds });
    const published = { ...blobData, games: v2.games,
      backtest: { summary: v2.summary, highConvictionSummary: v2.highConvictionSummary, record: v2.record, results: v2.results.slice(0, MAX_PUBLISHED_RESULTS) } };
    log(`Forecast v2 record: ${JSON.stringify(v2.record)}`);

    const blob = await put('cbb-prediction-data.json', JSON.stringify(published), {
      access: 'public',
      contentType: 'application/json',
      addRandomSuffix: false,
      allowOverwrite: true,
    });

    log(`Saved to Vercel Blob: ${blob.url}`);

    // Save to Firestore
    const syncTimestamp = new Date().toISOString();
    const blobSizeKb = Math.round(JSON.stringify(published).length / 1024);

    const teamDocs = teams.map(team => ({
      id: team.id,
      data: {
        ...team,
        gamesCounted: teamsMap.get(team.id)?.gamesCounted,
        pointsFor: teamsMap.get(team.id)?.pointsFor,
        pointsAgainst: teamsMap.get(team.id)?.pointsAgainst,
        sport,
        updatedAt: syncTimestamp,
      },
    }));

    const publishedIds = new Set(v2.games.map((entry: any) => entry.game.id));
    const gameDocs = allGames.filter(game => publishedIds.has(game.id)).map(game => ({
      id: game.id,
      data: {
        ...game,
        sport,
        gameTime: game.gameTime ? new Date(game.gameTime).toISOString() : undefined,
        updatedAt: syncTimestamp,
      },
    }));

    const predictionDocs = v2.games.map((entry: any) => ({
      id: entry.game.id,
      data: {
        ...entry.prediction,
        sport,
        gameId: entry.game.id,
        updatedAt: syncTimestamp,
      },
    }));

    // A full season is thousands of rows, so only write the ones this run changed.
    const storedResultsJson = new Map(existingResults.map((r: any) => [r.gameId, JSON.stringify(r)]));
    const resultDocs = allBacktestResults.filter((r: any) => storedResultsJson.get(r.gameId) !== JSON.stringify(r)).map((result: any) => ({
      id: result.gameId,
      data: {
        ...result,
        sport,
        updatedAt: syncTimestamp,
      },
    }));

    const oddsDocs = Object.entries(historicalOdds).filter(([id, odds]) => storedOddsJson.get(id) !== JSON.stringify(odds)).map(([gameId, odds]) => ({
      id: gameId,
      data: {
        ...odds,
        gameId,
        sport,
        updatedAt: syncTimestamp,
      },
    }));

    await setSportState(sport, {
      lastSyncAt: syncTimestamp,
      lastBlobWriteAt: new Date().toISOString(),
      lastBlobUrl: blob.url,
      lastBlobSizeKb: blobSizeKb,
      season: currentSeason,
      processedGameIds: Array.from(processedGameIds),
      backtestSummary: legacySummary,
    });

    await saveDocsBatch(sport, 'teams', teamDocs);
    await saveDocsBatch(sport, 'games', gameDocs);
    await saveDocsBatch(sport, 'predictions', predictionDocs);
    await saveDocsBatch(sport, 'results', resultDocs);
    await saveDocsBatch(sport, 'oddsLocks', oddsDocs);

    // Last, so a run that dies while saving rebuilds again instead of keeping half-saved ratings.
    if (rebuild) await setSportState(sport, { ratingsCoverage: RATINGS_COVERAGE });

    log(`Saved ${resultDocs.length} results and ${oddsDocs.length} odds records`);
    log('=== CBB Sync Complete ===');

    return NextResponse.json({
      success: true,
      logs,
      stats: {
        teams: teams.length,
        games: gamesWithPredictions.length,
        backtest: blobData.backtest.summary,
        blobUrl: blob.url,
      },
    });
  } catch (error) {
    console.error('CBB Sync error:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      logs,
    }, { status: 500 });
  }
}

export const maxDuration = 300; // 5 minutes
export const dynamic = 'force-dynamic';
