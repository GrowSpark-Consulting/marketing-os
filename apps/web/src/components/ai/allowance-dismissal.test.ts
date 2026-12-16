import { describe, expect, it } from 'vitest';
import { warningDismissalKey } from './allowance-dismissal';

const BUSINESS = '01938f2a-7c4e-7a10-9b3d-2f1e0c5d6a7b';
const PERIOD = '2026-11-30T18:30:00.000Z';

describe('warningDismissalKey', () => {
  it('is built from the business ID and the server period start, as sent', () => {
    expect(warningDismissalKey(BUSINESS, PERIOD)).toBe(
      `mos:ai-allowance-warning-dismissed:v1:${BUSINESS}:${encodeURIComponent(PERIOD)}`,
    );
  });

  it('encodes each part, so a ":" inside an ID cannot shift the business/period boundary', () => {
    const key = warningDismissalKey('odd:business', PERIOD) ?? '';
    // "mos", "ai-allowance-warning-dismissed", "v1", business, period: always five parts.
    expect(key.split(':')).toHaveLength(5);
    expect(key.split(':')[3]).toBe('odd%3Abusiness');
  });

  it('differs for another business or another period', () => {
    const key = warningDismissalKey(BUSINESS, PERIOD);
    expect(warningDismissalKey('01938f2a-0000-7000-8000-000000000000', PERIOD)).not.toBe(key);
    expect(warningDismissalKey(BUSINESS, '2026-12-31T18:30:00.000Z')).not.toBe(key);
  });

  it('has no key without a business or a valid period, so nothing global is stored', () => {
    expect(warningDismissalKey(null, PERIOD)).toBeNull();
    expect(warningDismissalKey(undefined, PERIOD)).toBeNull();
    expect(warningDismissalKey('  ', PERIOD)).toBeNull();
    expect(warningDismissalKey(BUSINESS, null)).toBeNull();
    expect(warningDismissalKey(BUSINESS, '')).toBeNull();
    expect(warningDismissalKey(BUSINESS, 'not a date')).toBeNull();
  });
});
