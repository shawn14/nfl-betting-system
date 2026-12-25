export type SportKey = 'nfl' | 'nba' | 'nhl' | 'cbb' | 'wnba';

export interface SportState {
  lastSyncAt?: string;
  lastBlobWriteAt?: string;
  lastBlobUrl?: string;
  lastBlobSizeKb?: number;
  season?: number;
  currentWeek?: number;
  processedGameIds?: string[];
  ratingsCoverage?: string;    // college only: which games the stored Elo was built from
  backtestSummary?: {
    totalGames: number;
    spread: { wins: number; losses: number; pushes: number; winPct: number };
    moneyline: { wins: number; losses: number; winPct: number };
    overUnder: { wins: number; losses: number; pushes: number; winPct: number };
  };
}
