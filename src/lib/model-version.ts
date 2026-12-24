// Two forecasts run side by side.
//
// MODEL_VERSION is what the site publishes: forecast v2 (src/lib/forecast-v2.ts), chosen 2026-12-24 by
// a pregame-only replay and confirmed once on 1,564 games it had never seen. Shawn lifted the
// 2026-09-11 freeze for this change. Bump it when the published forecast changes; record why in CLAUDE.md.
//
// LEGACY_MODEL_VERSION is the old Elo + scoring-average formula. It still runs, unpublished, and is
// stamped on its own Firestore rows so old and new are graded on the same games.
import { FORECAST_VERSION } from './forecast-v2.ts';
export const MODEL_VERSION = FORECAST_VERSION;
export const LEGACY_MODEL_VERSION = '2026-09-11-freeze';
