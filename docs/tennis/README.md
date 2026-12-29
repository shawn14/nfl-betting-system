# Tennis: every match on Kalshi

Shawn asked on 2026-12-27 for tennis covering all the tennis matches on Kalshi.

## What it does

Every 10 minutes `api/cron/tennis-sync` reads Kalshi's public API: the open markets of 23 match-winner series, plus any new series whose name ends in MATCH or DOUBLES on Kalshi's tennis schedule. Each match gets a win chance:

1. **Kalshi's price** when the quote is at most 10 cents wide. A bid on one player is an offer on the other, so both markets are read together.
2. **Our ratings** otherwise, for singles where both players have at least 3 rated matches.
3. **Nothing** when neither exists. Doubles have no ratings, so they wait for a price.

The forecast is replaced on each run until the scheduled start, or until Kalshi marks the match as live. The last one saved is graded when Kalshi settles. A walkover before the first ball settles at a fair price and counts for neither side.

## Evidence

`node scripts/tennis/replay.mjs`, results in [replay-2026-12-28.json](replay-2026-12-28.json). 62,361 settled Kalshi singles from June 2025 to October 2026, saved by the Kalshi research desk. Ratings use only matches from earlier days.

| Past Kalshi matches with a price | Matches | Price picked | Ratings picked | Price log loss | Ratings log loss |
|---|---:|---:|---:|---:|---:|
| ATP | 4,283 | 67.9% | 65.0% | 0.5971 | 0.6209 |
| WTA | 4,217 | 69.0% | 66.0% | 0.5816 | 0.6032 |
| Challenger | 10,189 | 68.8% | 66.6% | 0.5793 | 0.6003 |
| ITF | 13,715 | 73.5% | 71.5% | 0.5206 | 0.5452 |
| All | 32,404 | **70.7%** | 68.4% | **0.5571** | 0.5801 |

Another 20,725 matches, nearly all ITF, had no usable price before the start. The ratings picked 71.1% of those winners, and their percentages were honest: matches called 75% were won 77% of the time, and 94% calls were won 94%.

In a one-off check, mixing 5 to 30% of the ratings into the price lowered log loss by at most 0.0009 on ITF and raised it on ATP, WTA and Challenger, so the price is used alone.

## Limits

- **Not a betting edge.** A forecast equal to the price cannot beat the price, and the ratings are worse than the price wherever both exist.
- "Price" in the replay is the last trade before the start with at least 100 contracts traded. The live rule uses the middle of the quote, which was not saved for past matches. The 10-cent limit is a judgment, not a fit.
- About 10% of past matches had a player whose name was not found in the history, and 4% had too little history. They are left out above and get no ratings forecast live.
- The rating constants were chosen on 2023-2025 matches, which overlap the first six months of the replay. On 2026 matches alone the no-price result is the same (71.2%).
- Court surface is ignored: Kalshi does not give it. It was worth about 0.004 log loss on tour matches in the older history.
- Kalshi says a milestone's live status can lag, so a match that starts early could be forecast from an in-play price. Grading uses the final start time to throw those out.

## Ratings and their source

`src/data/tennis-ratings.json` holds 14,203 players active in the last two years, built by `node scripts/tennis/seed.mjs 2026-12-25` from 480,573 results since 2021. Results: Valuebetennis, https://www.valuebetennis.com/donnees.htm, CC BY 4.0, by way of a GitHub copy; ratings are our own calculation. After that date Kalshi's settled singles move the ratings. Only a new install reads the file, so rebuilding it does not change a running board.

## Checking a preview

Open `/api/cron/tennis-sync?dry=1` on the Vercel preview. It reads live Kalshi and stores nothing. `failed` lists series that could not be read, `unreadable` lists events that are not two named players, and `notListed` lists scheduled matches with no open market on the board.

First live run, 2026-12-28 10:56 UTC: 12 matches (7 ITF, 3 doubles, 2 Six Kings Slam), none unreadable. Two result reads were refused with 429 because four requests ran at once, so requests now go one at a time.
