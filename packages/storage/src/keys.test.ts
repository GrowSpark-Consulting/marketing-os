import { describe, expect, it } from 'vitest';
import {
  assertKeyInBusiness,
  bucketOf,
  buildObjectKey,
  parseObjectKey,
  StorageKeyError,
} from './keys.js';

const BUSINESS_A = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1a';
const BUSINESS_B = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1b';
const OBJECT = '01936b2e-1c3a-7d4e-8f5a-6b7c8d9e0f1c';

describe('storage keys (D20)', () => {
  it('builds businesses/{businessId}/{area}/{objectId}/{name}', () => {
    const key = buildObjectKey({
      businessId: BUSINESS_A,
      area: 'media',
      objectId: OBJECT,
      name: 'original.jpg',
    });
    expect(key).toBe(`businesses/${BUSINESS_A}/media/${OBJECT}/original.jpg`);
    expect(parseObjectKey(key)).toEqual({
      businessId: BUSINESS_A,
      area: 'media',
      objectId: OBJECT,
      name: 'original.jpg',
    });
    expect(bucketOf(key)).toBe('public');
    expect(
      bucketOf(
        buildObjectKey({
          businessId: BUSINESS_A,
          area: 'exports',
          objectId: OBJECT,
          name: 'file.csv',
        }),
      ),
    ).toBe('private');
  });

  it('refuses user file names, traversal and unknown areas', () => {
    for (const name of ['My Photo.JPG', '../x', 'a/b.jpg', '', '.htaccess', 'x.jpg?y']) {
      expect(() =>
        buildObjectKey({ businessId: BUSINESS_A, area: 'media', objectId: OBJECT, name }),
      ).toThrow(StorageKeyError);
    }
    expect(() =>
      buildObjectKey({
        businessId: BUSINESS_A,
        area: 'secrets' as 'media',
        objectId: OBJECT,
        name: 'a.txt',
      }),
    ).toThrow(StorageKeyError);
    expect(() =>
      buildObjectKey({ businessId: '..', area: 'media', objectId: OBJECT, name: 'a.txt' }),
    ).toThrow(StorageKeyError);
  });

  it("never lets one business use another business's key", () => {
    const key = buildObjectKey({
      businessId: BUSINESS_A,
      area: 'imports',
      objectId: OBJECT,
      name: 'file.csv',
    });
    expect(assertKeyInBusiness(key, BUSINESS_A)).toBe(key);
    expect(() => assertKeyInBusiness(key, BUSINESS_B)).toThrow(StorageKeyError);
    expect(() =>
      assertKeyInBusiness(`businesses/${BUSINESS_A}/imports/${OBJECT}/../x`, BUSINESS_A),
    ).toThrow();
    expect(() =>
      assertKeyInBusiness(`businesses/${BUSINESS_A}/imports/${OBJECT}/file.csv/x`, BUSINESS_A),
    ).toThrow();
  });
});
