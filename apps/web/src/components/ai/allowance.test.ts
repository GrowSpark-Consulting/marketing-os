import { describe, expect, it } from 'vitest';
import {
  ALLOWANCE_LABEL,
  ALLOWANCE_LEVELS,
  ALLOWANCE_TONE,
  isAllowanceLevel,
  meterFill,
} from './allowance';

describe('allowance levels', () => {
  it('accepts only the server levels', () => {
    for (const level of ALLOWANCE_LEVELS) expect(isAllowanceLevel(level)).toBe(true);
    expect(isAllowanceLevel('paused')).toBe(false);
    expect(isAllowanceLevel(80)).toBe(false);
    expect(isAllowanceLevel(undefined)).toBe(false);
  });

  it('gives every level a distinct tone and a text label', () => {
    expect(new Set(ALLOWANCE_LEVELS.map((l) => ALLOWANCE_TONE[l])).size).toBe(3);
    for (const level of ALLOWANCE_LEVELS) expect(ALLOWANCE_LABEL[level]).not.toBe('');
  });
});

describe('meterFill', () => {
  it('follows the percentage between 0 and 100', () => {
    expect(meterFill(0)).toBe(0);
    expect(meterFill(42.5)).toBe(42.5);
    expect(meterFill(100)).toBe(100);
  });

  it('stays full above 100% and empty for negative or invalid values', () => {
    expect(meterFill(134)).toBe(100);
    expect(meterFill(-5)).toBe(0);
    expect(meterFill(Number.NaN)).toBe(0);
  });
});
