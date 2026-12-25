import Link from 'next/link';
import { fairAmerican } from '@/lib/fair-value';

/** What the winner pick is worth: its chance to win, and the price at which a bet on it only breaks even. */
export default function FairPrice({ homeWinProb }: { homeWinProb: number }) {
  const p = Math.max(homeWinProb, 1 - homeWinProb);
  if (!Number.isFinite(p) || p >= 1) return null;
  const price = Math.round(fairAmerican(p));
  return <p className="mt-2 text-xs text-gray-600">{Math.round(p * 100)}% to win. Breaks even at {price > 0 ? '+' : ''}{price}; a worse price loses money over time.</p>;
}

/** Replay of the 65% rule at real closing moneylines, October 2023 to September 2026 (2026-12-25). */
const PAST = { all: [13972, 2.2], nfl: [308, 2.2], nba: [2357, 3.2], nhl: [556, 3.6], cbb: [10168, 1.6], wnba: [583, 5.5] } as const;

export function StrongFavoriteNote({ sport = 'all' }: { sport?: keyof typeof PAST }) {
  const [picks, lost] = PAST[sport];
  return <p className="text-sm text-gray-600">
    Green marks a team that is 65% or better to win, not a good bet. Betting the same amount on each of {picks.toLocaleString('en-US')} past
    strong favorites{sport === 'all' ? '' : ' in this sport'} at closing odds would have lost {lost}% of the money staked, because the odds already charge for the win rate.{' '}
    <Link href="/ev" className="text-blue-700 underline">Compare prices</Link>
  </p>;
}
