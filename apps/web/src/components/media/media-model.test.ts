import { describe, expect, it } from 'vitest';
import {
  checkMediaFile,
  hasActiveFilter,
  parseTags,
  validateMediaEdit,
  type MediaFormat,
} from './media-model';

// Test fixtures only; the real list comes from the media contract.
const FORMATS: MediaFormat[] = [
  { label: 'PNG', extension: '.png', mimeType: 'image/png', kind: 'image', maxBytes: 10 },
  { label: 'MP4', extension: '.mp4', mimeType: 'video/mp4', kind: 'video', maxBytes: 100 },
];

function file(name: string, type: string, size: number): File {
  const value = new File(['x'], name, { type });
  Object.defineProperty(value, 'size', { value: size });
  return value;
}

const size = (bytes: number) => `${String(bytes)} B`;

describe('checkMediaFile', () => {
  it('accepts a supported file within its own limit', () => {
    const result = checkMediaFile(file('a.mp4', 'video/mp4', 90), FORMATS, size);
    expect(result.ok).toBe(true);
  });

  it('refuses an unsupported extension or a mismatched type', () => {
    expect(checkMediaFile(file('a.exe', '', 1), FORMATS, size)).toEqual({
      ok: false,
      message: 'a.exe is not a supported file. Use PNG, MP4.',
    });
    expect(checkMediaFile(file('a.png', 'text/html', 1), FORMATS, size).ok).toBe(false);
  });

  it('names a format once when it has two extensions', () => {
    const jpeg: MediaFormat[] = [
      { label: 'JPEG', extension: '.jpg', mimeType: 'image/jpeg', kind: 'image', maxBytes: 10 },
      { label: 'JPEG', extension: '.jpeg', mimeType: 'image/jpeg', kind: 'image', maxBytes: 10 },
    ];
    expect(checkMediaFile(file('a.exe', '', 1), jpeg, size)).toEqual({
      ok: false,
      message: 'a.exe is not a supported file. Use JPEG.',
    });
    expect(checkMediaFile(file('a.jpeg', 'image/jpeg', 5), jpeg, size).ok).toBe(true);
  });

  it('refuses a file over the limit of its type', () => {
    expect(checkMediaFile(file('a.png', 'image/png', 11), FORMATS, size)).toEqual({
      ok: false,
      message: 'a.png is too large. PNG files can be up to 10 B.',
    });
  });
});

describe('parseTags', () => {
  it('trims and drops empty and repeated tags, keeping the first spelling', () => {
    expect(parseTags('summer, offer , ,Summer,OFFER, diwali')).toEqual([
      'summer',
      'offer',
      'diwali',
    ]);
  });
});

describe('validateMediaEdit', () => {
  it('limits alt text, the number of tags and their length', () => {
    expect(validateMediaEdit({ altText: 'a'.repeat(301), tags: [], folderId: null })).toEqual({
      altText: 'Keep it under 300 characters.',
    });
    expect(
      validateMediaEdit({
        altText: '',
        tags: Array.from({ length: 21 }, (_, i) => `t${String(i)}`),
        folderId: null,
      }),
    ).toEqual({ tags: 'Use at most 20 tags.' });
    expect(validateMediaEdit({ altText: '', tags: ['x'.repeat(41)], folderId: null })).toEqual({
      tags: 'Keep each tag under 40 characters.',
    });
    expect(
      validateMediaEdit({ altText: 'A smiling patient', tags: ['clinic'], folderId: null }),
    ).toEqual({});
  });
});

describe('hasActiveFilter', () => {
  it('is false only for the unfiltered view', () => {
    expect(hasActiveFilter({ folderId: null, kind: 'all', tag: null })).toBe(false);
    expect(hasActiveFilter({ folderId: null, kind: 'video', tag: null })).toBe(true);
  });
});
