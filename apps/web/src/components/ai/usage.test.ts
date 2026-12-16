import { describe, expect, it } from 'vitest';
import {
  featureLabel,
  finiteOrNull,
  isUsageEmpty,
  knownLevel,
  rankFeatures,
  UNNAMED_FEATURE,
  type AiUsage,
} from './usage';

const empty: AiUsage = {
  periodStart: '2026-11-30T18:30:00Z',
  periodEnd: '2026-12-31T18:29:59Z',
  creditsUsed: 0,
  allowanceCredits: 1000,
  percentUsed: 0,
  creditsRemaining: 1000,
  level: 'ok',
  byFeature: [],
  byDay: [],
};

describe('usage helpers', () => {
  it('keeps only finite numbers', () => {
    expect(finiteOrNull(12)).toBe(12);
    expect(finiteOrNull(0)).toBe(0);
    expect(finiteOrNull(Number.NaN)).toBeNull();
    expect(finiteOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    expect(finiteOrNull(null)).toBeNull();
  });

  it('accepts only known server levels', () => {
    expect(knownLevel('warning')).toBe('warning');
    expect(knownLevel('paused')).toBeNull();
    expect(knownLevel(null)).toBeNull();
  });

  it('falls back to "Unnamed feature" for a missing or blank label', () => {
    expect(featureLabel({ feature: 'a', label: 'Website builder', credits: 1 })).toBe(
      'Website builder',
    );
    expect(featureLabel({ feature: 'a', label: '  ', credits: 1 })).toBe(UNNAMED_FEATURE);
    expect(featureLabel({ feature: 'a', label: null, credits: 1 })).toBe(UNNAMED_FEATURE);
    expect(featureLabel({ feature: 'a', credits: 1 })).toBe(UNNAMED_FEATURE);
  });

  it('ranks features by credits, invalid numbers last, without changing the input', () => {
    const input = [
      { feature: 'a', credits: 10 },
      { feature: 'b', credits: null },
      { feature: 'c', credits: 30 },
      { feature: 'd', credits: Number.NaN },
      { feature: 'e', credits: 20 },
    ];
    expect(rankFeatures(input).map((f) => f.feature)).toEqual(['c', 'e', 'a', 'b', 'd']);
    expect(input[0]?.feature).toBe('a');
  });

  it('is empty only when nothing was used', () => {
    expect(isUsageEmpty(empty)).toBe(true);
    expect(isUsageEmpty({ ...empty, creditsUsed: 5 })).toBe(false);
    expect(isUsageEmpty({ ...empty, byDay: [{ date: '2026-12-01', credits: 5 }] })).toBe(false);
    expect(isUsageEmpty({ ...empty, byFeature: [{ feature: 'a', credits: 5 }] })).toBe(false);
    // Unknown is not the same as nothing: the card still shows what it has.
    expect(isUsageEmpty({ ...empty, creditsUsed: null })).toBe(false);
  });
});
