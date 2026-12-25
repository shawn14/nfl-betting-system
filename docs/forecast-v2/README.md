# Forecast v2: market-anchored (live from 2026-12-24)

Shawn asked for an audit, the Kalshi desk's lessons applied, and changes shipped until predictions beat the old system. That request lifts the 2026-09-11 model freeze for this change only.

## What was wrong

1. The old formula ignores the betting market. Replayed with pregame information on 17,454 archived games it picked fewer winners than the closing price in all five sports.
2. The displayed record was inflated. Finished games were re-forecast with team averages that already included the game. Replayed with earlier games only, this season's totals picks fall from 58.5% to 44.0% (NFL), 58.3% to 48.8% (NBA) and 61.7% to 49.3% (NHL).
3. College win probability was published as 0-100 while pages tested `> 0.5`, so the college page always picked the home team.
4. When ESPN blocked the server, the basketball syncs published an empty board. A missing injury date failed the whole NFL sync.

## What the desk taught us

Kalshi desk (`docs/SMARTER-DESK.md`, `docs/EDGE-REVIEW-2026-11-13.md`): use the sharpest price as the prior and model only the residual; drop models with no residual; grade frozen pregame numbers. Its review also says to stop building models aimed at efficient markets such as sports.

## The forecast

`src/lib/forecast-v2.ts`. Winner: de-vigged moneyline, else spread, else our ratings. Spread: the line, no pick. Total: the line; NHL moves 60% toward our ratings. All parameters were fit on games through 2026-09-25.

## Evidence

Holdout: every graded game from 2026-09-25 to 2026-12-24, opened once after the spec was frozen (`spec.txt`). Lines are the ones locked before the start.

| | Games | v2 winners | Old winners | v2 log loss | Old log loss |
|---|---:|---:|---:|---:|---:|
| NFL | 189 | 66.1% | 63.8% | 0.6075 | **0.5981** |
| NBA | 453 | 65.8% | 62.9% | 0.6107 | 0.6486 |
| NHL | 592 | 61.5% | 55.4% | 0.6689 | 0.6910 |
| CBB | 330 | 84.5% | 81.0% | 0.2855 | 0.4431 |
| All | 1,564 | **68.2%** | 64.0% | **0.5637** | 0.6152 |

Pooled log-loss gain 0.0515, week-clustered 95% interval [0.0337, 0.0693]. Without college: 0.0231 [0.0066, 0.0396]. Old percentages skip games it had at exactly 50%.

Limits:
- NFL probabilities were not better on this sample (difference -0.0094, interval [-0.0433, +0.0245]). Over the 303-game archive replay the market was better (0.612 vs 0.645).
- Holdout probabilities come from spreads, because old rows never stored moneylines. NHL used only the puck-line side. Moneylines are stored from now on.
- WNBA was left out of the holdout by mistake. Its 23 games from 2026-09-27 on, first seen in the production log on 2026-12-24: v2 14-9 (60.9%, log loss 0.6651), old 18-5 (78.3%, 0.6102). Too few games to judge, but v2 did worse. Including them, winners are 68.1% against 64.2% over 1,587 games. The 642-game archive favors the market.
- This is better forecasting, not a betting edge. A forecast equal to the market cannot beat the market's price. NHL totals leans won 51.5% on the archive and lost 5.2% at real prices.

## Forward record

Each sync writes the current forecast, new and old, to the game's `oddsLocks` record until the start, then grades that saved copy. `backtest.record.live` is that record; `replay` is earlier games rebuilt from locked lines. The old formula still runs and keeps its own Firestore rows (`2026-09-11-freeze`), unpublished. The separate measurement collector stays off.

## Two rules for code that reads this

- Published totals and spreads are the market line. Anything that measures our disagreement with the market (the `/ev` NFL totals signal, `npm run ev-ledger`) must read `previousTotal` / `previousSpread`, the old formula's numbers. `src/lib/ev-input.ts` does this for the EV rule.
- An `oddsLocks` record may hold only a saved forecast and no line. Use `lockState()` in `src/lib/odds-lock.ts`; a record with no line never locks.

## Commands

`npm run test:forecast` proves the holdout, no look-ahead, saved forecasts and bad-quote handling. `npm run forecast-seed` rebuilds the ratings seed. `scripts/forecast-v2/research/` holds the exploratory Python (paths are for the research sandbox).
