# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Multi-sport betting prediction system (NFL, NBA, NHL, CBB, WNBA) built with Next.js 16 (App Router) + React 19, deployed on Vercel. Uses Elo ratings, team stats, weather data, and injury reports to generate betting predictions.

**Live Site:** https://www.predictionmatrix.com

## Forecast v2 is live — 2026-12-24 (read this first)

Shawn lifted the 2026-09-11 freeze for one change: the published forecast is now market-anchored (`src/lib/forecast-v2.ts`, applied by `publishV2()` in `src/lib/forecast-v2-blob.ts` at the end of every sync). Evidence, limits and commands: [docs/forecast-v2/README.md](docs/forecast-v2/README.md). Run `npm run test:forecast` before touching it.

- `MODEL_VERSION` = v2, what is published. `LEGACY_MODEL_VERSION` = the old Elo + PPG formula: it still runs and is stamped on its own Firestore `results` rows, but is not published. Sections below about conviction tiers, thresholds and "60%+ situations" describe the old formula.
- No spread picks. No total picks except NHL leans, which are never best bets. `isMlBestBet` means 65%+ to win, not a good price.
- `homeWinProbability` is a 0-1 fraction in every sport. College used to publish 0-100.
- The record to trust is `backtest.record.live`: forecasts saved on `oddsLocks.<gameId>.forecast` before the start. Never write that field after the start, and never fetch a line after the start.
- Parameters were fit through 2026-09-25 and confirmed once. Do not re-tune on graded rows; a new version needs a new `FORECAST_VERSION` and a fresh holdout.
- 2026-12-27, v2.1: NHL totals read the over/under price (`overPrice`/`underPrice`, always stored together with `vegasTotal`). Nothing else changed. Bumping `FORECAST_VERSION` means adding it to `PUBLISHED_VERSIONS`, or every saved live forecast is regraded as a replay. What was tested and rejected is in the README: do not retest it on the same games.
- The freeze still covers everything else: EV rule, line-shop thresholds, measurement research files.

## Evaluation correction — 2026-10-15 audit

**The `modelVersion` stamp does NOT establish a prospective prediction record.** The NFL/NHL/WNBA grading jobs refresh current scoring averages and recalculate predictions for already-final games. NFL actual-outcome leakage was independently reproduced: all 15 Week 5 scores/totals match postgame averages; on 63 eligible frozen games, recorded totals 42–21 become 21–42 using earlier-game-only averages with the same base formula, Elo and lines. That diagnostic is NOT recovered published pregame performance. Claims below calling stamped rows “live-predicted” or the freeze a forward test are **superseded for evidentiary purposes**. Preserve the model/threshold lock; do not retune to this audit.

Line-shop CLV also needs a later, timely close and game-grouped uncertainty: 126 flags / 72 games average +0.325 percentage points, approximate 95% interval −0.153 to +0.803. No proven profitable edge. Before evaluation can support one, capture immutable pre-kickoff predictions, inputs, bookmaker prices and lines; grade those snapshots. NFL PPG also omits ties from the denominator. No production fixes were made in this audit.

Evidence: [report](docs/reports/2026-10-15-edge-audit/edge-audit.html), [independent findings](docs/reports/2026-10-15-edge-audit/refuter-summary.txt). Offline proof: `node docs/reports/2026-10-15-edge-audit/refuter-proof.mjs`. Source / serving deployment / GitHub main verified at `6af083c277aa64fd13ec9269591fc57bdd611f68`.

## ESPN time limits, fair prices and flag grading — 2026-12-25

- Every ESPN call in a sync goes through `src/lib/espn-fetch.ts` (`fetchEspnJson`): 10s per attempt, and after 3 timeouts in a row on one host, calls to it fail at once for 60s. A schedule read that hits this stops the sync and keeps the last board. A first-of-season read stops on any day it cannot read and starts over next run. Proof on the real routes: `npm run test:espn`.
- Strong favorites are not good bets: 13,972 replayed at closing moneylines lost 2.2%. Pages say so (`src/components/FairPrice.tsx`) and show the break-even price. Do not present them as bets.
- Price flags are graded only by `src/lib/line-shop-ledger.ts`: the sharp price must be seen again after the flag and within 90 minutes of the start. `closeFair` alone is not a close, because the recorder fills it on the run that makes the flag. `npm run test:ledger`; shown on `/ev`.
- `npm run test:research` needs Node 24 (production's version). On Node 22 the last digit of `Math.pow` differs.

## Current prices on every page — 2026-12-26

`revalidate` does not limit how old a page can be: Next serves the expired copy once more and refreshes behind it, for pages and for `fetch` alike. On 2026-12-26 the first visitor to `/ev` got a copy 6.3 hours old. Rules now:

- A page that shows prices, forecasts or records is `force-dynamic` and shares one result per 5-minute window through `src/lib/fresh-cache.ts` (`freshBlob` in `src/lib/blob-data.ts` for part of a prediction file). Never use `revalidate` or bare `unstable_cache` for them. Anything read inside that changes must be `cache: 'no-store'`; only dated snapshots may be cached.
- `/terminal` reads its sources uncached, because its export must match the source hashes the page showed.
- `/props` uses only games that have not started, from snapshots of the last 2 days. Kalshi rows are matched by player name alone, so lines of started or finished games (back to September until 2026-12-26) were priced against live markets and showed false edges.
- Proof on the real production server, no network: `npm run build && npm run test:fresh`.

## Prospective measurement — production release, collection off, 2026-10-16

Canonical contract/proof/release path: [docs/measurement/README.md](docs/measurement/README.md). Only immutable pregame records in `predictionMeasurementsV1` can support forward claims; legacy results and `modelVersion` alone cannot. Model/weights/thresholds stay frozen. `FEATURE_MEASUREMENT_ENABLED` defaults off. New collector is free-source only; shopping reuses existing paid payloads after the existing state/output checkpoint. Never trigger paid crons as a test.

Use `npm run test:measurement` and the reserved real-Firestore proof `npm run test:measurement:live`; local HTTP proof covers all five results pages and auth gates. No application evidence updates/deletes. **Firestore gotcha:** `doc.create()` with this REST SDK retried ALREADY_EXISTS for 600s. The read-before-set transaction is intentional and independently proven for concurrent and repeat writes. No real deployed postgame settlement has been proven yet.

**Producer provenance:** `forecastProducer` must be written with the forecast, never inferred from collector code or an old result-row version. Unknown stays unknown. Group by full published version/source SHA; old capture headers do not attribute unstamped entries. Contract and read-only/approval-gated proofs: [provenance](docs/measurement/provenance/README.md). Shawn approved one reserved provenance proof on October15CT; it passed with cleanup and independent read-only review. Do not repeat writes under that spent one-test authorization.

Shawn approved main deployment on October 16; [PR6](https://github.com/shawn14/nfl-betting-system/pull/6) merged as `69240a9`. Shawn subsequently approved prospective paper collection on October16. The guarded operator `scripts/measurement/activate.mjs` defaults read-only and requires clean current main, serving-source equality, fresh producer attribution (including nonempty NFL candidates), production-only flag scope, and exact GitHub-source deployment. The first deployed collection on October16 failed on an ESPN odds HTTP503 before any captures; follow the incident in `docs/measurement/activation/README.md` and actual rollback state in STATUS.md. A successful laptop fetch is not production reachability proof. Do not invoke paid collectors as a test or tune models under this approval. Preview client configuration and exact-SHA checks: [runbook](docs/preview/README.md). Read-only gate: `node scripts/measurement/release-check.mjs`. Use the existing GitHub branch → Vercel preview → main auto-deploy pipeline; never manual `vercel --prod` from the checkout. Report serving and GitHub main SHAs, not merely “pushed.”

## Research terminal and price identity — production release, 2026-10-16

**Source diagnostic:** `scripts/measurement/diagnose.mjs` proves the actual deployed free-source request path while collection is disabled; [contract](docs/measurement/SOURCE-DIAGNOSIS.md). It makes one bounded request per fixed source, no writes/retries. Preserve error status/content-type/hash/body excerpt and source SHA. A laptop success never explains a deployed failure. Continuous research must reuse immutable forward evidence and preregistered rules; no historical winner or automatic model/execution promotion.

**Continuous paper research:** [contract](docs/measurement/RESEARCH-LOOP.md). The existing measurement cadence registers immutable code/rules before captures and evaluates published picks, raw model value and frozen EV screens by producer cohort. `npm run test:research`; builds check `research-identity.ts`. Changing hashed research code requires an intentionally new identity, never reuse/reset old evidence.56-day horizon/100settled games/14dates and adjusted comparisons are research screens only; review + untouched confirmation remain required. No automatic promotion, extra paid calls or live execution. Source success does not establish commissioning: verify two real stored runs and the first actual final outcome.

`/terminal` is the first research-workspace slice, not proof of better picks. Contract and real browser/source proof: [docs/terminal/README.md](docs/terminal/README.md); project wiring: [os.yaml](os.yaml). Model parameters and measurement release holds remain unchanged.

**Never trust `prediction.liveOdds` as game-identified prices.** Real provider snapshots showed Pittsburgh–Colorado quotes repeated on later Colorado games (WNBA too); the legacy writer matches either team and drops event identity. Terminal withholds those quotes. Both team names AND exact start time must match the odds-board event, with an unambiguous ID; collection time is not provider-update time. Source equality is necessary but cannot prove semantic identity. The upstream repair now lives in `src/lib/event-odds.ts`; all five writers and live readers use it. Only `event-totals-v1` with exact identity and provider clocks is accepted. `test:odds:identity` replays 22 actual events/200 quotes; 13/66 forecast joins, zero NHL joins, NBA/CBB payloads unverified. See [odds contract](docs/odds-identity/README.md). Native NFL `Date` kickoffs and minute-only ISO timestamps must preserve equivalent instants. The source is included in the approved production release; authenticated sport rendering and normal scheduled writer output require their own observed proof before claiming a site-wide repair. `test:terminal`, `test:terminal:live`, `test:terminal:http` plus the CUA browser proof guard the workspace. No paid collectors for testing.

## Tennis — 2026-12-28

`/tennis` shows every tennis match Kalshi lists: ATP, WTA, Challenger, ITF, doubles, team events and exhibitions. Evidence, rules and limits: [docs/tennis/README.md](docs/tennis/README.md). `npm run test:tennis` (after `npm run build`) before touching it.

- `api/cron/tennis-sync` (every 10 min, public Kalshi data, no key or credits, no trading) writes `tennis-prediction-data.json` (the board), `tennis/state.json` (ratings, saved forecasts, record) and `tennis/graded/`. `?dry=1` reads everything and stores nothing.
- Winner forecast = the middle of Kalshi's quote when it is at most 10 cents wide, else our Elo ratings. On 32,404 past Kalshi matches the price beat the ratings at every level, so never present tennis forecasts as bets or as better than the price.
- Start times come from Kalshi milestones. A market's `occurrence_datetime` is about when play should END. A forecast is never changed after the start.
- Never delete or reset `tennis/state.json`: it holds the forward record. The sync stops when it cannot read it.
- Ratings start from `src/data/tennis-ratings.json`. The Sackmann tennis files are non-commercial (CC BY-NC-SA): do not use them here.

## Commands

```bash
npm run dev      # Local dev server at http://localhost:3000
npm run build    # Production build (Vercel runs this; run before pushing to catch SSR/type errors)
npm run start    # Serve the production build locally
npm run lint     # ESLint (next/core-web-vitals + TypeScript rules)
npm run line-move-backtest   # Run scripts/line-move-backtest.mjs simulation
npm run injuries-smoke       # Prove the NFL injury feed is live: real ESPN fetch, real parser, 32 teams (Node 22.18+)
npm run ev-ledger            # Re-grade NFL/WNBA picks at real prices + walk-forward gate for EV weights
npm run ev-board             # Local proof of the live EV rule on real upcoming games and prices
npm run market-history       # Crawl every priced final game from ESPN (all sports, since 2023) into data/market-history
npm run market-lab           # What beats the close? noise, de-vig, sharpness, feature + bet-at-open tests
npm run line-shop-proof      # Replay the line-shop rule on stored multi-book snapshots, graded by CLV
npm run line-shop-backfill-proof  # Grade the 2025 NFL game-line backfill (Pinnacle fair) by CLV
node scripts/measurement/release-check.mjs  # Read-only serving-source preflight
```

Measurement has a standing real-service proof and local HTTP suite (see runbook above). Production builds run in Vercel preview. Never hit cron/admin endpoints casually: some spend credits or mutate data.

## Multi-Sport Architecture

Each sport is an independent vertical: its own cron sync route, its own Vercel Blob file, and its own page tree under `src/app/<sport>/`. They share `src/services` (ESPN, Elo, odds) but have separate model parameters and separate stored data. Changing one sport's parameters or reset logic does not affect the others.

| Sport | Cron route | Schedule (`vercel.json`) | Blob file |
|-------|-----------|--------------------------|-----------|
| NFL | `cron/blob-sync-simple/route.ts` | `0 */2 * * *` (every 2h) | `prediction-matrix-data.json` |
| NBA | `cron/nba-sync/route.ts` | `*/30 * * * *` (every 30m) | `nba-prediction-data.json` |
| NHL | `cron/nhl-sync/route.ts` | `*/30 * * * *` (every 30m) | `nhl-prediction-data.json` |
| CBB | `cron/cbb-sync/route.ts` | `*/30 * * * *` (every 30m) | `cbb-prediction-data.json` |
| WNBA | `cron/wnba-sync/route.ts` | `*/30 * * * *` (every 30m) | `wnba-prediction-data.json` |

Also: `cron/health` (heartbeat for all sports), and daily odds backfills `admin/backfill-nba-odds` (`0 8`) and `admin/backfill-wnba-odds` (`0 9`). Each blob file contains that sport's predictions, teams, backtest, and historical odds. **Historical odds must never be cleared on reset** for any sport (see Notes 8–10) — backtests compare predictions against stored odds.

Each sport page tree (`src/app/<sport>/`) reads its blob through a same-name proxy route (`src/app/<sport>-prediction-data.json/route.ts`). Sport keys live in `SportKey` (`src/services/firestore-types.ts`). The sport sync endpoints (`nfl`/`nba`/`nhl`/`wnba`) are open (no auth); `cbb-sync` requires `?secret=$CRON_SECRET` only for the destructive `?reset=true` path.

**CBB coverage:** ESPN's college scoreboard returns featured games only unless the URL has `groups=50&limit=500`; use `src/lib/cbb-schedule.ts`. Every Division I result moves Elo, but only games published with a pregame line are graded. The state field `ratingsCoverage` records what the stored Elo was built from: changing `RATINGS_COVERAGE` in `cbb-sync/route.ts` makes the next sync rebuild the season's Elo and scoring averages once (it postpones itself if any day cannot be read). Points per game come from those same games: ESPN's college standings feed counts conference games only, so never read averages from it. Proof on real games, no network: `npm run test:cbb`.

**WNBA** was cloned from the NBA vertical (May 2026). It runs in-season May–Oct and uses lower scoring constants (`LEAGUE_AVG_PPG = 84`, O/U pivot ~165) and conference (not division) grouping. Its model parameters (`HOME_COURT_ADVANTAGE`, Elo constants, conviction avoid-lists) are NBA defaults pending grid-search tuning once historical WNBA odds are backfilled via `admin/backfill-wnba-odds`. ESPN league slug is `basketball/wnba`; The Odds API key is `basketball_wnba` (`fetchWNBAOdds` in `src/services/odds.ts`).

## Architecture Reference

See `ARCHITECTURE.md` for complete system documentation including:
- Data flow and storage architecture
- Prediction pipeline and model parameters
- Weather and injury systems
- API endpoints and caching strategies

## Key Files

### Primary Cron Job (NFL)
`src/app/api/cron/blob-sync-simple/route.ts`
- Runs every 2 hours via Vercel Cron (NBA/NHL sync every 30 min)
- Fetches data from ESPN (teams, games, odds), OpenWeather, NFL.com (injuries)
- Generates predictions and updates Vercel Blob storage
- **Vegas Line Locking**: Odds lock 1 hour before game time

### Frontend
`src/app/page.tsx`
- Main dashboard with live scoreboard, best bets, and game cards
- Fetches data from Vercel Blob storage
- Shows locked Vegas lines with timestamp indicator

### Services (`src/services/`)
- `injuries.ts` - NFL injuries from ESPN's injuries feed; FAILS CLOSED (null → "Unavailable"). Never add a hardcoded fallback: from 2025-12-21 to 2026-09-11 a dead NFL.com scraper fell back to a baked-in 13-player list that shipped as live data
- `espn.ts` - all ESPN calls go through `fetchEspnJson()` (retry + JSON check; ESPN's edge intermittently returns an HTML block page, and 403s spoofed browser User-Agents)
- `weather.ts` - OpenWeather API with stadium coordinates
- `elo.ts` - Elo rating calculations
- `espn.ts` - ESPN API for teams, games, scores, odds
- `odds.ts` - odds parsing/normalization; `nba-rest-days.ts` - NBA/WNBA fatigue (pass `'wnba'` as the league arg from the WNBA sync — it hardcoded the NBA path until 2026-09-11 and every WNBA game read as 3 rest days each side)
- `firestore-{store,admin-store,types}.ts` - user/premium data

### Admin Endpoints
Under `/api/admin/`. Roughly two families — patterns repeat per sport (look for `nba-*`, `nhl-*`, `cbb-*` prefixes):
- **Backfill** (populate historical odds/weather/stats): `backfill-weather`, `backfill-nba-odds`, `backfill-nhl-odds`, `backfill-nhl-season`, `backfill-injuries`, `fetch-historical-odds`, `nba-fetch-advanced-stats`
- **Optimize / backtest** (grid-search params, recalculate): `optimize-params`, `optimize-weather`, `recalculate-backtest`, `recalculate-with-cap`, `nba-optimize-params`, `nba-full-optimize`, `nhl-optimize-thresholds`, `cbb-optimize-params`, `situational`, `simulate`
- `mark-premium` - grant premium access to a user (Firestore)

## Key Model Parameters

### NFL (`blob-sync-simple/route.ts`)
```typescript
WEATHER_MULTIPLIER = 3;        // Optimal from simulation (55.7% win rate)
ELO_TO_POINTS = 0.11;          // 100 Elo = 11 point spread
HOME_FIELD_ADVANTAGE = 3.0;    // Frozen 2026-09-11; enters the spread only
SPREAD_REGRESSION = 0.45;      // Shrink spreads 45%
ELO_HOME_ADVANTAGE = 48;       // Elo bonus for home team
ELO_CAP = 16;                  // Max ±8 pts per team (prevents unrealistic 40-8 scores)
```

### NBA (`nba-sync/route.ts`)
```typescript
HOME_COURT_ADVANTAGE = 4.5;    // Increased from 2.0 to fix away team bias
```

## Superseded historical calculations (169 games; not prospective performance)

- **ATS**: 55.1% (92-75-2)
- **ML (15%+ edge)**: 77.9% (53-15)
- **O/U (5+ pt edge)**: 57.4% (39-29)
- **Best situations**: Late season (62.9%), Large spreads (61.7%), Divisional (61.5%)
- **Avoid**: Medium spreads 3.5-6.5 (46.7%)

## Environment Variables

```bash
NEXT_PUBLIC_WEATHER_API_KEY # OpenWeather API
NEXT_PUBLIC_ODDS_API_KEY    # The Odds API (multi-book consensus lines, all 5 sports)
CRON_SECRET                 # Vercel Cron auth
BLOB_READ_WRITE_TOKEN       # Vercel Blob storage
FIREBASE_ADMIN_CREDENTIALS  # Firestore admin (crons, Stripe webhook)
NEXT_PUBLIC_FIREBASE_*      # Client Firebase config (auth)
STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET  # Shared StockAlarm Stripe account — see gotchas
```
These live only in Vercel's project env (not in `.env.local` on Shawn's Mac, which holds just the Blob token).
Do not spoof a browser User-Agent on ESPN or NFL.com calls: ESPN's edge answers 403 to those.

## Common Tasks

### Deploy

Use the approved GitHub branch → Vercel preview → main auto-deploy procedure in [the measurement runbook](docs/measurement/README.md). The former manual `vercel --prod` instruction is superseded: it could deploy source not reconciled to GitHub.

### Trigger blob sync
```bash
curl https://www.predictionmatrix.com/api/cron/blob-sync-simple
```

### Force refresh injuries
```bash
curl "https://www.predictionmatrix.com/api/cron/blob-sync-simple?forceInjuries=true"
```

### Backfill historical weather
```bash
curl "https://www.predictionmatrix.com/api/admin/backfill-weather?limit=250"
```

### Run weather optimization
```bash
curl https://www.predictionmatrix.com/api/admin/optimize-weather
```

### Recalculate backtest with weather
```bash
curl https://www.predictionmatrix.com/api/admin/recalculate-backtest
```

## Data Storage

**Vercel Blob** (Primary) — one file per sport (see Multi-Sport Architecture table)
- NFL `prediction-matrix-data.json`, NBA `nba-prediction-data.json`, NHL `nhl-prediction-data.json`, CBB `cbb-prediction-data.json`
- Each contains: predictions, teams, backtest, weather/injury cache (NFL), historical odds

**Key Caching:**
- Vegas odds: Lock 1 hour before game (never update after)
- Weather: 6-hour cache
- Injuries: 6-hour cache for current week

## Critical: Firebase Configuration

**DO NOT modify `src/lib/firebase.ts` without understanding this:**

Firebase must only initialize in the browser, not during SSR/build:
```typescript
if (typeof window !== 'undefined') {
  app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
  db = getFirestore(app);
  auth = getAuth(app);
}
```

**Why:** Vercel's build process pre-renders static pages. During build, Firebase env vars aren't available, causing `auth/invalid-api-key` errors.

**Consumers must handle null:** All files using `auth` or `db` must check for null:
- `AuthProvider.tsx`: `if (!auth)` early return
- `AccountMenu.tsx`: `auth && signOut(auth)`
- `NavBar.tsx`: `auth && signInWithPopup(auth, ...)`
- `firestore-store.ts`: `getDb()` helper that throws if null

## Notes for Development

1. **Always use ESPN for all data** - teams, schedules, scores, and odds all come from ESPN's free API (no paid API keys needed)
2. **Vegas lines lock 1 hour before game** - stored `lockedAt` timestamp
3. **Weather multiplier is 3** - optimized from historical simulation
4. **ESPN injuries feed for injuries** (`site.api.espn.com/apis/site/v2/sports/football/nfl/injuries`, 32 teams / ~800 rows). Only the weekly game status Out/Doubtful counts as a key absence (same semantic as the old NFL.com weekly report); IR/PUP/suspension rows are listed but not counted because Elo has already absorbed them and ESPN's row date is the last news update, not the placement date. Rows whose injury type is "Coach's Decision" / "Not Injury Related" / rest / personal are healthy scratches (ESPN lists backup QBs that way every week) and are dropped entirely — they are not injuries. Known limit: with no depth chart, a genuinely injured backup QB still flags hasQBOut. When the feed fails the game summary reads "Unavailable" and the cron logs ⚠️ — never "Healthy"
5. **Avoid medium spreads (3.5-6.5)** - historically only 46.7% ATS
6. **Indoor stadiums** - no weather impact applied
7. **Live scoreboard** - polls ESPN every 60 seconds during games
8. **Always persist historical Vegas odds for every sport** - results/backtests compare predictions vs. stored odds and should never run without full historical odds coverage
9. **Do not clear historical odds on reset** - NFL reset must preserve `historicalOdds` (same behavior as NBA) so backfilled odds are not wiped
10. **NBA resets also preserve historical odds** - never clear `oddsLocks` on NBA reset to keep backtests stable while optimizing

## Access mode (paid vs free)

`src/lib/access.ts` → `FREE_ACCESS_MODE`. **true** (current, since 2026-09-11): every signed-in user is
premium — no paywall banners, no 3-game limit; Stripe checkout and webhook stay wired but unused.
**false**: premium comes from the user's Firestore doc (Stripe subscription or `/api/admin/mark-premium`).
Flip the one line and push `main`. Sign-in (Google) is still required either way.

## No-games behaviour

Sport pages render `NoGamesNotice` (why there are no games, next scheduled game, last result) when the
blob has nothing to pick. They only trigger their sync route from the browser when the blob is missing
or older than 2 hours — fresh-but-empty data means off-season, not a broken cron.

## Model freeze — 2026-09-11 (`src/lib/model-version.ts` = `2026-09-11-freeze`)

Every stored result row now carries `modelVersion`. **Rules and thresholds are frozen**: high-conviction
definitions, the 7-point totals edge, the 2-point NFL spread edge, the NBA/WNBA/CBB conviction ladders, the NHL
1.5-goal rule — all unchanged from before the freeze. The version stamp identifies parameters only; it does not prove when a prediction was made. Judge forward performance only from immutable pregame captures (October audit correction). Do not grid-search or re-tune on stored history; that is how every flattering number before
2026-09-11 was produced. If a rule must change, bump `MODEL_VERSION`, record why here, and start the clock again.

Mechanical fixes shipped with the freeze (not tuning — they correct bugs the ledger exposed):
- Home advantage was ADDED to both predicted scores in NFL/NBA/WNBA/CBB, so it inflated every total (NFL +4.5 pts,
  matching the observed +5.2 bias; NFL picked the over in 94% of games) and cancelled out of the spread entirely.
  Now subtracted from the away score: it moves the spread, not the total. NHL already had this right.
- NFL `HOME_FIELD_ADVANTAGE` 4.5 → 3.0, chosen on a 60/40 chronological split of the 282 stored games (held-out ATS
  62.5% vs 55.4% at 0; home/away pick mix goes from 31/69 to ~50/50).
- NFL conviction count (`sixtyPlusFactors`) drops large-spread (47.4% in the data) and Elo-mismatch (44.7%).
- Preseason is skipped everywhere (ESPN `season.type === 1`). 49 NFL preseason games had moved the 2026 Elo ratings
  by 35 points on average (HOU −88, CIN +87); ratings were repaired to pre-preseason values with the two week-1
  games replayed.

## Props watch (Kalshi NFL prop ladders vs sportsbook lines) — recorder lives here, analysis in kalshi-mm-v14

Two crons record the raw material for the Kalshi prop strategy; nothing here trades.
- `api/cron/kalshi-props-record` (every 5 min): every open market in the 12 NFL prop series (incl. first-TD scorer, rush+rec yards) + game/spread/total →
  `kalshi-props/snap/<day>/<HHMM>.json.gz` (compact rows, `cols` header inside), `kalshi-props/latest.json.gz`,
  `kalshi-props/index.json` (rebuilt from the Blob listing each run). Public Kalshi API, no key; prices are the
  `*_dollars` / `*_fp` fields (legacy cent fields are null on the public endpoint).
- `api/cron/odds-props-record` (every 15 min): per upcoming NFL event, fetches 20 player-prop markets (11 two-sided
  mains + 8 one-sided alternate ladders that land on Kalshi's N+ rungs + first-TD scorer) from The Odds API and stores the raw
  response at `odds-props/snap/<day>/<HHMM>-<eventId>.json.gz`; `odds-props/state.json` holds last-fetch per event
  and credits spent today. Cadence: 8h when >24h out, 3h when 6-24h, 30 min when 1.5-6h, every run inside 90 min.
  Budget: 1 credit per market per event (20/fetch, ~320 per full sweep); daily cap 8,000, monthly floor 20,000 remaining.
  `?force=1` fetches every upcoming event regardless of cadence (one full sweep, for verification). Key =
  `NEXT_PUBLIC_ODDS_API_KEY` (trim it — the stored value has whitespace).
- **Page:** `/props` (public, server-rendered, shared for 5 min) — `src/lib/props-fair.ts` is a TypeScript port of the
  Python matcher/edge (same rules, same fixtures); `src/lib/props-data.ts` loads `kalshi-props/latest.json.gz` and the latest
  `odds-props` snapshot per upcoming game from Blob and builds the per-series summary + top-40 rungs.
- Readers: `~/projects/kalshi-mm-v14/tools/props_watch/` (fair value from de-vigged books, rung matching, fee-adjusted
  edge, convergence report, paper sheet). Frozen paper rule lives there, not here.

## EV layer (fair value + expected value at the real price) — added 2026-09-26

The model's picks are frozen; the EV layer sits on top and asks: at the price on offer, is either side worth a bet?
- `src/lib/fair-value.ts` — pure math: American/decimal/implied, two-way de-vig (power for ML, multiplicative for
  spreads/totals), P(cover)/P(over) via N(pred, sigma), log-odds blend with the market, EV, Kelly, CLV in probability,
  `shiftProb` (move a fair prob to another line). `RESULT_SIGMA` = SD of (result − closing line), MEASURED by the
  market lab over every priced game (NFL 12.6/13.1, NBA 13.9/17.8, WNBA 12.4/17.0, CBB 11.2/16.5; NHL margin = raw SD 2.6
  because its "spread" is always the ±1.5 puck line, total 2.3).
- `src/lib/espn-prices.ts` — ESPN core odds `items[0]` keeps `open`, `close`, `current` PRICES (ML, spread juice, total
  juice), all as strings. This is how history gets real prices for free: the crons stored lines but never prices.
- `src/lib/ev-model.ts` — `EV_RULE_VERSION = 2026-09-26-ev2` (ev2 = market-lab sigmas; ev1 = first ledger run), `MODEL_WEIGHT` per sport × market, `MIN_EV` 2%,
  `MAX_EDGE` 10 pts from market, stake = quarter Kelly capped at 2%. Only NFL totals have weight (0.45); every other
  market defers to the price and is never flagged. Change weights only by bumping `EV_RULE_VERSION` after a ledger run.
- `/ev` page (`src/app/ev/page.tsx`, `src/lib/ev-board.ts`): live board (one ESPN call per upcoming game, 5-min shared copy),
  record at real prices, gate table. Reads the last ledger run from `src/data/ev-ledger.json` (bundled at build).
- `npm run ev-ledger` — pulls graded rows from the NFL/WNBA blobs, backfills open/close prices into
  `data/price-history/<sport>.json` (append-only cache, commit it), writes `docs/reports/<date>-ev-ledger.json` and
  `src/data/ev-ledger.json`. Gate declared before the run: a market gets weight only if the model's signal beyond a
  constant lean has train z ≥ 1.5 AND lowers held-out log loss (60/40 chronological). Re-run weekly in season.
- `npm run ev-board` — local proof: real upcoming games, real prices, the real `evaluateGame()`; prints every market.

Findings (2026-09-26, `docs/reports/2026-09-26-ev-ledger.{html,png,json}`):
- Moneyline "edge" was an artifact of grading at a flat −110: NFL ML ROI +21.5% at −110 is −0.5% at the real price
  (63.7% winners, needed 64.7%). WNBA +26.9% → −3.9%. `mlEdge = |p − 0.5|` on the sport pages is confidence, not edge.
- NFL totals are the one market with signal: z 2.4 train, z 2.9 on live-predicted games only (not backfill leakage),
  held-out log loss 0.692 → 0.662. Pre-freeze rows carry a +5 pt over-lean (93% over picks); the signal survives an
  intercept that absorbs it. NFL spread is on the watch list (train z 0.4 fails the gate, live-only z 2.1).
- Graded rows for NBA/NHL/CBB live only in Firestore; reading them needs the admin credential (not run yet).
- ESPN's close line can differ from our lock (GB–ATL 2026-09-25: we locked −5.5, ESPN close −4.5): lock is ≤1h+cron gap.

## Line shop (best price vs the sharp line) — added 2026-09-26

The market is the forecaster; the edge is a book whose price is out of line with it. No model involved.
- `src/lib/line-shop.ts` (`LINE_SHOP_VERSION = 2026-09-26-shop1`) — pure: fair = Pinnacle de-vigged when it posts the
  exact market, else the MEDIAN de-vigged prob of the OTHER books at the same line (leave-one-out, ≥ 4 books). Exact
  lines only (no shifting across key numbers). Flag = EV ≥ `MIN_SHOP_EV` 1.5% at a book that is not the fair source;
  arbitrage = best prices on both sides imply < 100%. Stake quarter Kelly, cap 2%. Adapters: `gameMarkets` (h2h/spreads/
  totals) and `propMarkets` (Over/Under props) for The Odds API shape (`bookmakers[].markets[].outcomes[]{name,price,point}`).
- `api/cron/odds-board-record` (cron `7,37 * * * *`) — single writer. Per sport: free `/events` call decides if due (30 min
  when a game starts < 6h, 2h when < 72h, nothing otherwise); one `/odds` call per sport with 10 named books
  (Pinnacle, DK, FD, MGM, Caesars, BetRivers, Fanatics, Bovada, BetOnline, LowVig) × 3 markets = 3 credits. Caps: 1,500/day
  and the shared 20k monthly floor. Writes `odds-board/latest.json` (board), `odds-board/ledger.json` (every flag with the
  price shown + the sharp fair of the same side/line on the last run before the game = closing line value),
  `odds-board/state.json`, raw `odds-board/snap/<day>/<HHMM>-<sport>.json.gz`. `?force=1` needs `CRON_SECRET`.
- `/ev` shows it first ("Best prices vs the sharp line"), read via `src/lib/odds-board.ts` (5-min shared copy).
- The Odds API key is Production-only in Vercel: previews cannot run the cron; proof of the live feed is the first prod run.
- `npm run line-shop-proof` — replays the rule on the props recorder's stored multi-book snapshots (real data, no credits)
  and grades every flag by CLV at the last pre-kickoff snapshot; writes `src/data/line-shop-proof.json` for the page.

- `api/admin/line-shop-backfill?confirm=nfl-2025` — ONE-TIME (done 2026-09-26, 3,390 credits, capped): 2025 NFL historical
  snapshots (Wednesday early + 5 min before each kickoff), weeks 1–14, raw in `line-shop-backfill/nfl-2025/`.
  `npm run line-shop-backfill-proof` grades them locally → `src/data/line-shop-proof.json` "gameLines".
- NFL player props on `/ev` come from the props recorder's latest snapshot per game (`loadPropFlags` in
  `src/lib/odds-board.ts`): no extra credits; graded historically by re-running `npm run line-shop-proof`.

Game-line finding (2025 NFL, 194 games, 1,081 markets, Pinnacle fair): four days out, US books almost never beat
Pinnacle — 15 flags at EV ≥ 1.5%, CLV +0.13% ± 0.69% (n 11). CLV rises with the price's EV vs Pinnacle (−1.2% for
prices 1%+ worse than fair → +0.4–0.5% for prices 1%+ better), so the ranking is right, but NFL sides/totals leave
little to take. Props are where books disagree (+0.60% CLV, z ~12): that is where the board points.

Findings (2026-09-26 proof, 47 NFL games, US books, consensus fair): 863 flags graded, CLV +0.60% ± 0.05%, 68% positive —
the method works — but the EV claimed at flag time (2.9%) overstates it ~5×: prices partly converge before kickoff.
CLV by tier: EV 1.5–3% → +0.38%, 3%+ → +0.95%. The page shows the tier's measured CLV next to every flag.

## Market lab (what beats the closing line?) — added 2026-09-26

Our own graded rows are a few hundred per sport. ESPN keeps book open/close prices for every game since the 2023-24
season (NBA/NHL/CBB/WNBA) and the 2024 NFL season (earlier events have no open/close blocks): ~27k games, free.
- `npm run market-history [sport…]` — crawls ESPN scoreboards day by day + one core-odds call per final game into
  `data/market-history/<sport>.json` (compact arrays, header comment in the script; commit it). Incremental: scanned days
  and fetched prices are cached, failed fetches retry next run. CBB needs `groups=50&limit=500` on the scoreboard.
- `npm run market-lab-report` renders the latest lab JSON to `docs/reports/<date>-market-lab.html`; PNG via
  `render-html-graphic --width 1300 <html> <png>`.
- `npm run market-lab [sport…]` — writes `docs/reports/<date>-market-lab.json` (full) and `src/data/market-lab.json`
  (compact, bundled into `/ev` → "What beats the closing line?"). Tests, all pre-declared in the script header:
  noise (SD vs close, by line size), de-vig method by log loss, open vs close sharpness, calibration by price bucket,
  **beat-the-close** (offset logistic, close as offset, gate train |z| ≥ 2 + same sign on test + lower held-out log loss)
  and **predict-the-move / bet-at-open** (OLS of the open→close move on feature-minus-open; CLV of betting the top
  quartile at the open, split by season × book). Feature models (online Elo, EWMA ratings, rest, pace) are fixed-form.
- Data gotchas the lab filters: Bet365 2023-24 NHL "moneylines" are 60-minute 3-way prices with the draw removed (both
  sides plus money, e.g. +115/+175): 1,325 rows, rejected by overround < 0.995. ESPN BET has stray NHL totals of 11.5
  (another market): lines outside 0.6–1.4× the sport median are dropped. Some 2024 books record open == close: treated
  as no open. DraftKings/ESPN BET move NHL totals a FULL goal (6.5 → 5.5, they don't hang 6), so line moves are valued
  with the EMPIRICAL residual distribution (`empShift`), not the normal — the normal overstates a 1-goal move.

Findings (2026-09-26, 26,524 usable games, `docs/reports/2026-09-26-market-lab.{html,png,json}`):
- Nothing beats the close. 0 of 71 feature × market tests pass in any sport — Elo, rolling ratings, rest,
  back-to-back, pace, line movement, home dogs, big lines. This is why NBA/CBB/NHL `MODEL_WEIGHT` stays 0.
- The market learns between open and close in every sport (NBA log loss 0.596 → 0.583). Public features DO predict the
  move (NBA spread Elo z 15 train), i.e. books price public information late — but the predictable move is smaller than
  the vig at the open: bet-at-open CLV is −1% to −4% for almost every feature.
- One watch item: NHL totals by scoring pace, bet at the open, CLV +1.7% ± 0.3% on 280 held-out bets — but it is all
  DraftKings 2025-26 (+2.2%); Bet365 2023-24 −1.2%, ESPN BET 2024-25 −0.4%, ESPN BET 2025-26 +0.1%. A soft opener at one
  book, not a rule. Re-check when 2026-27 data lands.
- De-vig: power ≈ additive ≥ multiplicative on closing moneylines everywhere (differences ≤ 0.002 log loss) — keep power.
- Next lever is not a better model, it's price: ESPN returns ONE book per game (`count: 1`), so line shopping across
  books needs The Odds API game markets (paid credits, production cron) — Shawn's call.

## Edge ledger (does the model beat the price?)

`docs/reports/2026-09-11-edge-ledger.html` (+ `.png`, `.json`) is a full-history read of every graded pick from the
Firestore `results` collections, per sport × bet type × all/high-conviction × live/backfilled, with 95% intervals
against the −110 break-even (52.4%). Findings as of 2026-09-11: no bet type shows a demonstrated edge in games
predicted live; NFL high-conviction totals and college totals are the only candidates worth tracking forward; NHL
"ATS" is the ±1.5 puck line (74% of picks are the +1.5 side) and cannot be judged without prices; moneyline "edge"
is model confidence, not a price comparison. Preseason games (49 NFL, 65 NBA, 28 NHL, 5 WNBA) are graded into the
site's records and Elo — the ledger excludes them; the crons should skip ESPN `season.type !== 2`.

## Gotchas verified live (2026-09-11 audit)

- **Deploys**: pushing `main` auto-deploys production through the Vercel GitHub integration (every deployment carries the commit sha). The build gate is a branch push → Vercel preview build; then fast-forward `main`.
- **Weather venue names must match what ESPN sends.** `NFL_STADIUMS` in `weather.ts` is keyed by ESPN's `venue.fullName`; a miss logs `Stadium not found` and the game silently gets no weather (JAX and HOU home games had none all of 2025-26: ESPN says "EverBank Stadium" and "Reliant Stadium"). Before each season, diff every week's scoreboard venues against the map:
  `for w in $(seq 1 18); do curl -s "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?week=$w&seasontype=2" | jq -r '.events[].competitions[0].venue.fullName'; done | sort -u`
- **Stripe webhook shares StockAlarm's Stripe account.** `https://www.predictionmatrix.com/api/stripe/webhook` is a registered endpoint on the same account as pro.stockalarm.io, so every StockAlarm checkout/renewal hits it. Events with no `uid` metadata and no matching `stripeCustomerId` are logged at info and ignored — they are not PredictionMatrix customers and not errors.
- **Sport pages (NBA/NHL/CBB/WNBA) call their own sync route from the browser** when the blob has no upcoming games (`syncAll()`), which means every offseason visitor triggers a full cron. Keep each page pointed at its own route (the CBB page called `nba-sync` until 2026-09-11).
- **No local build on Shawn's Mac** (no `node_modules`, disk near full). Local proof that does work: `npm run injuries-smoke` (Node type-strips the .ts directly).
- **Injury cache hygiene.** `injuriesByWeek` is keyed by week number with no season. On load the NFL cron purges (and deletes from Firestore) any entry at or beyond the current week whose `data.source !== 'espn'`; the stale-cache fallback only reuses feed-sourced data. The old hardcoded list that sat under weeks 2-5 and 2025's 16-18 was purged on 2026-09-11 — no fake injury data remains in the cache.
- **Health endpoint**: `nhl-sync` never records `lastBlobWriteAt`, so NHL shows only `lastSyncAt` in `/api/cron/health`.
- **Offseason artifacts, not bugs**: NBA results show 0% until October (season filter rolled to 2027); NHL preseason predictions are identical until Elo diverges; CBB summary `totalGames` reads 0 while win counts are populated.

## Conventions

- TypeScript + React, strict types, 2-space indent, single quotes. Domain-named modules in `src/services`, shared utilities in `src/lib`, shared types in `src/types`.
- Commit messages: short imperative summaries ("Add…", "Fix…"). PRs note any change to cron behavior, prediction logic, or required env vars.
- Secrets live in Vercel env / `.env.local` (never committed). Cron routes: confirm `CRON_SECRET` usage and the `vercel.json` schedule when touching them.
