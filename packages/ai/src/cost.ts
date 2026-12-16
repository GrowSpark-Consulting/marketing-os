/**
 * Our estimated cost of a call, in micro-USD (D14), from the model prices in platform_settings
 * (`ai.model_prices`, data). Users never see it; it feeds the team report and the daily check.
 */
import { z } from 'zod';

const perMillion = z.int().nonnegative();

export const modelPriceSchema = z.strictObject({
  inputPerMillion: perMillion.optional(),
  cachedInputPerMillion: perMillion.optional(),
  outputPerMillion: perMillion.optional(),
  perMinute: perMillion.optional(),
});
export const modelPricesSchema = z.record(z.string(), modelPriceSchema);
export type ModelPrices = z.infer<typeof modelPricesSchema>;

export interface MeteredUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  audioSeconds: number;
}

/** Cost in micro-USD, rounded up; undefined when the model has no price (logged by the caller). */
export function estimateCostMicros(
  prices: ModelPrices,
  model: string,
  usage: MeteredUsage,
): number | undefined {
  const price = prices[model];
  if (price === undefined) return undefined;
  const uncached = Math.max(usage.inputTokens - usage.cachedInputTokens, 0);
  const tokens =
    uncached * (price.inputPerMillion ?? 0) +
    usage.cachedInputTokens * (price.cachedInputPerMillion ?? price.inputPerMillion ?? 0) +
    usage.outputTokens * (price.outputPerMillion ?? 0);
  const audio = (usage.audioSeconds * (price.perMinute ?? 0)) / 60;
  return Math.ceil(tokens / 1_000_000 + audio);
}
