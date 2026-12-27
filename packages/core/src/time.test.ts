import { describe, expect, it } from 'vitest';
import { isTimeZone, zonedInstant } from './time.js';

describe('zonedInstant', () => {
  const at = (local: string, zone: string) => zonedInstant(local, zone).toISOString();

  it('reads a wall-clock time in its timezone', () => {
    expect(at('2026-12-30T09:00', 'Asia/Kolkata')).toBe('2026-12-30T03:30:00.000Z');
    expect(at('2026-12-30T00:00', 'Asia/Kolkata')).toBe('2026-12-29T18:30:00.000Z');
    expect(at('2026-07-01T09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z');
    expect(at('2026-01-01T00:00', 'UTC')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('is clear about clock changes: a skipped time moves on, a double one is the first', () => {
    // New York skips 02:00–03:00 on 8 March 2026 and has 01:00–02:00 twice on 1 November 2026.
    expect(at('2026-03-08T02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(at('2026-03-08T03:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(at('2026-03-08T01:30', 'America/New_York')).toBe('2026-03-08T06:30:00.000Z');
    expect(at('2026-11-01T01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(at('2026-11-01T02:30', 'America/New_York')).toBe('2026-11-01T07:30:00.000Z');
  });

  it('refuses another format, and knows which timezones exist', () => {
    expect(() => zonedInstant('2026-12-30 09:00', 'UTC')).toThrow(RangeError);
    expect(isTimeZone('Asia/Kolkata')).toBe(true);
    expect(isTimeZone('Mars/Base')).toBe(false);
  });
});
