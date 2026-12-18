import { describe, expect, it } from 'vitest';
import { normalizePhone, normalizeWhatsAppNumber } from './phone.js';

describe('normalizePhone', () => {
  it('reads a local number in the business country (India by default)', () => {
    expect(normalizePhone('098400 11111')).toBe('+919840011111');
    expect(normalizePhone('98400-11111')).toBe('+919840011111');
    expect(normalizePhone('(044) 2811 2233')).toBe('+914428112233');
  });

  it('keeps an international number and reads others in the given country', () => {
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(normalizePhone('020 7946 0958', 'GB')).toBe('+442079460958');
    expect(normalizePhone('020 7946 0958', 'gb')).toBe('+442079460958');
  });

  it('refuses anything that is not a valid number', () => {
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('call us')).toBeNull();
    expect(normalizePhone('+91 12345')).toBeNull();
    expect(normalizePhone('9'.repeat(50))).toBeNull();
  });
});

describe('normalizeWhatsAppNumber', () => {
  it('reads wa.me digits as an international number', () => {
    expect(normalizeWhatsAppNumber('919840011111')).toBe('+919840011111');
    expect(normalizeWhatsAppNumber('+91 98400 11111')).toBe('+919840011111');
  });

  it('refuses too short, too long or invalid numbers', () => {
    expect(normalizeWhatsAppNumber('12')).toBeNull();
    expect(normalizeWhatsAppNumber('1'.repeat(16))).toBeNull();
    expect(normalizeWhatsAppNumber('0000000000')).toBeNull();
  });
});
