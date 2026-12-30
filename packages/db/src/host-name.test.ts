import { describe, expect, it } from 'vitest';
import { normaliseDomain, normaliseHost } from './host-name.js';

describe('the one form of a web address', () => {
  it.each([
    ['shop.example.com', 'shop.example.com'],
    ['  Shop.EXAMPLE.com. ', 'shop.example.com'],
    ['bücher.example', 'xn--bcher-kva.example'],
    ['BÜCHER.example', 'xn--bcher-kva.example'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
    ['दंतचिकित्सा.भारत', expect.stringMatching(/^xn--[a-z0-9-]+\.xn--[a-z0-9-]+$/)],
  ])('%s', (typed, stored) => {
    expect(normaliseDomain(typed)).toEqual(stored);
  });

  it.each([
    '',
    '.',
    'localhost',
    '127.0.0.1',
    '0x7f.1',
    '[::1]',
    'https://example.com',
    'example.com/path',
    'example.com:443',
    'user@example.com',
    'a b.example.com',
    'a..example.com',
    '-a.example.com',
    'a_b.example.com',
    'ex%61mple.com',
    '*.example.com',
    `${'a'.repeat(64)}.example.com`,
    `${'a.'.repeat(130)}com`,
  ])('is not a web address: %s', (typed) => {
    expect(normaliseDomain(typed)).toBeNull();
  });

  it('takes the port off a Host header', () => {
    expect(normaliseHost('Shop.Example.com.:8443')).toBe('shop.example.com');
    expect(normaliseHost('shop.example.com')).toBe('shop.example.com');
    expect(normaliseHost('shop.example.com:x')).toBeNull();
  });
});
