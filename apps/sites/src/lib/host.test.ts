import { describe, expect, it } from 'vitest';
import { isInFolders, normalizeHost, pathFromSegments } from './host';

describe('normalizeHost', () => {
  it('puts a host in the host map form', () => {
    expect(normalizeHost('Shop.Example.COM')).toBe('shop.example.com');
    expect(normalizeHost('shop.example.com:3100')).toBe('shop.example.com');
    expect(normalizeHost('shop.example.com.')).toBe('shop.example.com');
    expect(normalizeHost(' sunrise.sites.localhost ')).toBe('sunrise.sites.localhost');
  });

  it('refuses what is not a plain DNS name', () => {
    for (const host of [
      null,
      undefined,
      '',
      '[::1]:80',
      'a b.com',
      'evil.com/x',
      'x.com:abc',
      '-bad.com',
      'a..b',
    ]) {
      expect(normalizeHost(host)).toBeNull();
    }
  });
});

describe('pathFromSegments', () => {
  it('builds a page path', () => {
    expect(pathFromSegments(undefined)).toBe('/');
    expect(pathFromSegments([])).toBe('/');
    expect(pathFromSegments(['services', 'Root-Canal'])).toBe('/services/root-canal');
  });

  it('knows the two folders', () => {
    expect(isInFolders('/offers')).toBe(true);
    expect(isInFolders('/offers/diwali')).toBe(true);
    expect(isInFolders('/blog/a')).toBe(true);
    expect(isInFolders('/offersx')).toBe(false);
    expect(isInFolders('/')).toBe(false);
  });
});
