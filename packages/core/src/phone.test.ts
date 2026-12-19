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

  it('checks the digits, not only the length (max metadata)', () => {
    // Ten digits, a possible Indian length (the default `min` metadata accepts it), but no Indian
    // number starts with 5: `max` refuses it.
    expect(normalizePhone('52345 67890')).toBeNull();
    expect(normalizePhone('+91 52345 67890')).toBeNull();
    expect(normalizePhone('+91 98400 11111')).toBe('+919840011111');
  });

  it('reads +91, 0 and spaced forms of the same number to one E.164 value', () => {
    for (const typed of ['9840011111', '+91 98400 11111', '+91-98400-11111', '0 98400 11111']) {
      expect(normalizePhone(typed)).toBe('+919840011111');
    }
  });

  it('ignores a country that is not a two-letter code (international numbers still work)', () => {
    expect(normalizePhone('+91 98400 11111', 'india')).toBe('+919840011111');
    expect(normalizePhone('98400 11111', 'XYZ')).toBeNull();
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
