import { describe, expect, it } from 'vitest';
import { businessDateToUtcIso } from './activity-date';

describe('businessDateToUtcIso', () => {
  it('converts a business-local date to UTC midnight (from inclusive, to exclusive)', () => {
    expect(businessDateToUtcIso('2026-12-16', 'Asia/Kolkata', 0)).toBe('2026-12-15T18:30:00.000Z');
    expect(businessDateToUtcIso('2026-12-16', 'Asia/Kolkata', 1)).toBe('2026-12-16T18:30:00.000Z');
  });

  it('returns undefined for invalid dates', () => {
    expect(businessDateToUtcIso('', 'Asia/Kolkata')).toBeUndefined();
    expect(businessDateToUtcIso('not-a-date', 'Asia/Kolkata')).toBeUndefined();
  });
});
