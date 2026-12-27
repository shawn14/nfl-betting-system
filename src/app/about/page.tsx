import type { Metadata } from 'next';
import { type BacktestResult } from '@/lib/blob-data';

export const metadata: Metadata = {
  title: 'How It Works - Prediction Model Explained',
  description:
    'Learn how Prediction Matrix generates NFL, NBA, NHL & CBB betting predictions using Elo ratings, statistical analysis, and market data.',
  keywords: [
    'sports prediction model',
    'Elo ratings explained',
    'betting model methodology',
    'ATS predictions',
    'how sports betting models work',
  ],
};

interface SportStats {
  all: {
    ats: { w: number; l: number; p: number };
    ml: { w: number; l: number };
    ou: { w: number; l: number; p: number };
  };
  highConv: {
    ats: { w: number; l: number; p: number };
    ml: { w: number; l: number };
    ou: { w: number; l: number; p: number };
  };
  gamesWithOdds: number;
}

function computeStats(
  results: BacktestResult[],
  sport: 'nfl' | 'nba' | 'nhl'
): SportStats {
  const all = {
    ats: { w: 0, l: 0, p: 0 },
    ml: { w: 0, l: 0 },
    ou: { w: 0, l: 0, p: 0 },
  };
  const highConv = {
    ats: { w: 0, l: 0, p: 0 },
    ml: { w: 0, l: 0 },
    ou: { w: 0, l: 0, p: 0 },
  };

  let gamesWithOdds = 0;
  const ouThreshold = sport === 'nhl' ? 1.5 : 5;
  const atsThreshold = sport === 'nhl' ? 0.75 : undefined;

  for (const r of results) {
    if (r.vegasSpread === undefined) continue;
    gamesWithOdds++;

    if (r.atsResult === 'win') all.ats.w++;
    else if (r.atsResult === 'loss') all.ats.l++;
    else if (r.atsResult === 'push') all.ats.p++;

    if (r.mlResult === 'win') all.ml.w++;
    else if (r.mlResult === 'loss') all.ml.l++;

    const ouRes = r.ouVegasResult || r.ouResult;
    if (ouRes === 'win') all.ou.w++;
    else if (ouRes === 'loss') all.ou.l++;
    else if (ouRes === 'push') all.ou.p++;

    const spreadEdge =
      r.vegasSpread !== undefined
        ? Math.abs(r.predictedSpread - r.vegasSpread)
        : 0;
    const totalEdge =
      r.vegasTotal !== undefined
        ? Math.abs(r.predictedTotal - r.vegasTotal)
        : 0;
    const mlEdge = Math.abs(r.homeWinProb - 0.5) * 100;

    const isHighConvAts =
      sport === 'nhl'
        ? spreadEdge >= atsThreshold!
        : r.conviction?.isHighConviction === true;

    if (isHighConvAts && r.atsResult) {
      if (r.atsResult === 'win') highConv.ats.w++;
      else if (r.atsResult === 'loss') highConv.ats.l++;
      else highConv.ats.p++;
    }

    if (totalEdge >= ouThreshold && ouRes) {
      if (ouRes === 'win') highConv.ou.w++;
      else if (ouRes === 'loss') highConv.ou.l++;
      else highConv.ou.p++;
    }

    if (mlEdge >= 15 && r.mlResult) {
      if (r.mlResult === 'win') highConv.ml.w++;
      else highConv.ml.l++;
    }
  }

  return { all, highConv, gamesWithOdds };
}

function pct(w: number, l: number): string {
  const total = w + l;
  if (total === 0) return '0.0';
  return ((w / total) * 100).toFixed(1);
}

function StatBox({
  label,
  w,
  l,
  p,
  highlight,
}: {
  label: string;
  w: number;
  l: number;
  p?: number;
  highlight?: boolean;
}) {
  const winPct = parseFloat(pct(w, l));
  const isGood = winPct >= 52.4;
  const record = p && p > 0 ? `${w}-${l}-${p}` : `${w}-${l}`;

  return (
    <div
      className={`text-center p-3 rounded-lg ${
        highlight
          ? isGood
            ? 'bg-green-50 border border-green-200'
            : 'bg-gray-50 border border-gray-200'
          : ''
      }`}
    >
      <div className="text-[10px] text-gray-500 uppercase mb-1">{label}</div>
      <div
        className={`text-xl font-bold ${
          isGood ? 'text-green-600' : 'text-gray-600'
        }`}
      >
        {pct(w, l)}%
      </div>
      <div className="text-[10px] text-gray-400">{record}</div>
    </div>
  );
}

function SportStatsSection({
  name,
  stats,
  atsLabel = 'ATS',
}: {
  name: string;
  stats: SportStats;
  atsLabel?: string;
}) {
  if (stats.gamesWithOdds === 0) return null;

  return (
    <div className="border-b border-gray-100 pb-6 last:border-b-0">
      <div className="flex items-center gap-2 mb-4">
        <span className="text-lg font-bold text-gray-900">{name}</span>
        <span className="text-xs text-gray-400">
          ({stats.gamesWithOdds} games)
        </span>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <div className="text-xs font-semibold text-gray-500 uppercase mb-2">
            All Picks
          </div>
          <div className="grid grid-cols-3 gap-2">
            <StatBox label={atsLabel} w={stats.all.ats.w} l={stats.all.ats.l} p={stats.all.ats.p} />
            <StatBox label="ML" w={stats.all.ml.w} l={stats.all.ml.l} />
            <StatBox label="O/U" w={stats.all.ou.w} l={stats.all.ou.l} p={stats.all.ou.p} />
          </div>
        </div>
        <div>
          <div className="text-xs font-semibold text-green-600 uppercase mb-2">
            High Conviction
          </div>
          <div className="grid grid-cols-3 gap-2">
            <StatBox label={atsLabel} w={stats.highConv.ats.w} l={stats.highConv.ats.l} p={stats.highConv.ats.p} highlight />
            <StatBox label="ML" w={stats.highConv.ml.w} l={stats.highConv.ml.l} highlight />
            <StatBox label="O/U" w={stats.highConv.ou.w} l={stats.highConv.ou.l} p={stats.highConv.ou.p} highlight />
          </div>
        </div>
      </div>
    </div>
  );
}

export default async function AboutPage() {
  return (
    <div className="max-w-4xl mx-auto py-8">
      <h1 className="text-2xl font-bold text-gray-900 mb-6">
        How Prediction Matrix Works
      </h1>

      <div className="space-y-8 text-gray-600">
        <p className="text-lg">
          Prediction Matrix is a transparent, data-driven sports prediction
          system covering NFL, NBA, NHL, and College Basketball. Every prediction
          can be traced back to specific inputs and calculations - click any game
          card to see exactly how the numbers were generated.
        </p>

        {/* Glass Box Feature */}
        <div className="bg-blue-50 rounded-xl p-6 border border-blue-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-3">
            Full Calculation Transparency
          </h2>
          <p className="text-sm mb-3">
            Click any game card on the picks page to see the complete &quot;glass
            box&quot; breakdown:
          </p>
          <ul className="text-sm space-y-1.5 text-gray-600">
            <li>• Team Elo ratings and how they translate to point spreads</li>
            <li>• Offensive and defensive stats with regression adjustments</li>
            <li>• Step-by-step score calculation with exact formulas</li>
            <li>• Edge analysis showing our prediction vs Vegas lines</li>
            <li>• Win probability calculations from Elo differential</li>
          </ul>
        </div>

        {/* Server-rendered stats — no loading spinner needed */}
        <div className="bg-white rounded-xl p-6 border border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">
            Current Season Performance
          </h2>
          <p className="text-sm text-gray-500 mb-6">
            Prospective results use saved pregame forecasts and actual recorded prices.
          </p>

          <div className="space-y-6">
            <p>Historical results were recalculated after games and are excluded from prospective evidence. No prediction edge has been demonstrated. <a href="/results" className="underline text-blue-700">View immutable pregame measurements</a>.</p>
          </div>
        </div>

        {/* Core Model */}
        <div className="bg-gray-50 rounded-xl p-6 border border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">
            The Prediction Model
          </h2>
          <div className="space-y-4 text-sm">
            <div className="flex gap-3">
              <span className="text-red-600 font-bold shrink-0">Step 1</span>
              <div>
                <strong>Start from the market</strong> - The moneyline, with the bookmaker margin removed, sets the win probability. If there is no moneyline, the point spread does. Across more than 17,000 past games it picked winners better than any model we built.
              </div>
            </div>
            <div className="flex gap-3">
              <span className="text-red-600 font-bold shrink-0">Step 2</span>
              <div>
                <strong>Rate every team</strong> - Attack and defense ratings update after each final score, using only games finished before the one being forecast.
              </div>
            </div>
            <div className="flex gap-3">
              <span className="text-red-600 font-bold shrink-0">Step 3</span>
              <div>
                <strong>Move off the line only when it is earned</strong> - Tested on past games, one number could be improved: the NHL total, using the over/under prices and our ratings. Everywhere else we publish the market number and make no spread or total pick.
              </div>
            </div>
            <div className="flex gap-3">
              <span className="text-red-600 font-bold shrink-0">Step 4</span>
              <div>
                <strong>No line yet? Use our ratings</strong> - Games without a posted line are forecast from the ratings alone and switch to the market when it opens.
              </div>
            </div>
            <div className="flex gap-3">
              <span className="text-red-600 font-bold shrink-0">Step 5</span>
              <div>
                <strong>Save it, then grade it</strong> - The forecast is saved before the start and graded after the final. Our previous Elo model runs quietly alongside on the same games, so you can see which is better.
              </div>
            </div>
          </div>
        </div>

        {/* Strong favorites explained */}
        <div className="bg-green-50 rounded-xl p-6 border border-green-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">Strong Favorites</h2>
          <p className="text-sm">
            A game is highlighted when one team is 65% or better to win. Those teams win often, and the
            odds already reflect it, so a highlight is a forecast and not a sign of a good bet. For price
            comparisons across bookmakers, see the EV page.
          </p>
        </div>

        {/* Vegas Line Locking */}
        <div className="bg-gray-50 rounded-xl p-6 border border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">
            Vegas Lines &amp; Fair Comparison
          </h2>
          <p className="text-sm">
            Vegas lines are locked 1 hour before game time. This ensures
            we&apos;re comparing our predictions against the lines that were
            actually available to bettors, not lines that moved after
            late-breaking news. Once locked, lines don&apos;t change even if
            Vegas adjusts theirs.
          </p>
        </div>

        {/* Data Sources */}
        <div className="bg-gray-50 rounded-xl p-6 border border-gray-200">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">
            Data Sources
          </h2>
          <ul className="text-sm space-y-2">
            <li>
              <strong>Teams &amp; Schedules:</strong> ESPN API (all sports)
            </li>
            <li>
              <strong>Scores &amp; Results:</strong> ESPN Scoreboard API
              (real-time updates)
            </li>
            <li>
              <strong>Vegas Odds:</strong> ESPN Odds API (spreads, totals,
              moneylines - no API key needed)
            </li>
            <li>
              <strong>Weather (NFL):</strong> OpenWeather API (game-time
              forecasts for outdoor stadiums)
            </li>
            <li>
              <strong>Injuries (NFL):</strong> NFL.com injury reports (QB out =
              -3 pts)
            </li>
          </ul>
          <p className="text-xs text-gray-400 mt-3">
            Data syncs every 2 hours (NFL) or 30 minutes (NBA/NHL/CBB). Vegas
            lines lock 1 hour before game time.
          </p>
        </div>

        <p className="text-sm text-gray-400 text-center pt-4">
          Prediction Matrix is designed for analytical and entertainment
          purposes. Always gamble responsibly.
        </p>
      </div>
    </div>
  );
}
