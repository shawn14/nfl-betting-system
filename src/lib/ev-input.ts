import { MODEL_WEIGHT, type PredictionLike } from './ev-model.ts';

/**
 * What the EV rule reads from a published prediction.
 *
 * The rule's only weight (NFL totals) was set on the old formula's total. The published v2 total IS the
 * market line, so feeding it back compares the market with itself and can never flag anything. Where a
 * total carries weight, use the old formula's total, or nothing when it is missing.
 */
export function evInput<T extends PredictionLike & { previousTotal?: number | null }>(sport: string, prediction: T): T {
  if (!MODEL_WEIGHT[sport]?.total) return prediction;
  return { ...prediction, predictedTotal: prediction.previousTotal ?? null };
}
