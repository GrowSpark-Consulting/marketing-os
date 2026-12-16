import { describe, expect, it } from 'vitest';
import { estimateCostMicros } from './cost.js';
import { levelOf, percentOf } from './ai.js';

const prices = {
  'gpt-6.2-sol': {
    inputPerMillion: 2_000_000,
    cachedInputPerMillion: 100_000,
    outputPerMillion: 10_000_000,
  },
  'gpt-transcribe': { perMinute: 4500 },
};
const none = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, audioSeconds: 0 };

describe('estimated cost in micro-USD (D14)', () => {
  it('charges uncached input, cached input and output at their prices, rounded up', () => {
    // 1000 input of which 200 cached, 500 output:
    // 800 × $2/M + 200 × $0.10/M + 500 × $10/M = $0.0016 + $0.00002 + $0.005 = 6620 micro-USD.
    expect(
      estimateCostMicros(prices, 'gpt-6.2-sol', {
        ...none,
        inputTokens: 1000,
        cachedInputTokens: 200,
        outputTokens: 500,
      }),
    ).toBe(6620);
    expect(estimateCostMicros(prices, 'gpt-6.2-sol', { ...none, inputTokens: 1 })).toBe(2);
  });

  it('charges audio per minute, and is undefined for a model without a price', () => {
    expect(estimateCostMicros(prices, 'gpt-transcribe', { ...none, audioSeconds: 90 })).toBe(6750);
    expect(estimateCostMicros(prices, 'unknown-model', none)).toBeUndefined();
  });
});

describe('allowance level and percent', () => {
  it('is ok below 80%, warning from 80%, reached from 100%', () => {
    expect(levelOf(79_999, 100_000)).toBe('ok');
    expect(levelOf(80_000, 100_000)).toBe('warning');
    expect(levelOf(99_999, 100_000)).toBe('warning');
    expect(levelOf(100_000, 100_000)).toBe('reached');
    expect(levelOf(150_000, 100_000)).toBe('reached');
  });

  it('treats an allowance of 0 as reached, and rounds the percent down to one decimal', () => {
    expect(levelOf(0, 0)).toBe('reached');
    expect(percentOf(0, 0)).toBe(100);
    expect(percentOf(99_999, 100_000)).toBe(99.9);
    expect(percentOf(150_000, 100_000)).toBe(150);
  });
});
