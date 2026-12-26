import { describe, expect, it } from 'vitest';
import {
  assertKeyInBusiness,
  bucketOf,
  buildObjectKey,
  parseObjectKey,
  StorageKeyError,
  STORAGE_AREAS,
  TEMP_LIFECYCLE_RULES,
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
    ).toBe('temp');
  });

  it('puts temporary files in files-temp under {area}/businesses/{businessId}/ (lifecycle prefix)', () => {
    for (const area of ['exports', 'imports', 'import-reports'] as const) {
      const key = buildObjectKey({ businessId: BUSINESS_A, area, objectId: OBJECT, name: 'f.csv' });
      expect(key).toBe(`${area}/businesses/${BUSINESS_A}/${OBJECT}/f.csv`);
      expect(bucketOf(key)).toBe('temp');
      expect(parseObjectKey(key)).toEqual({
        businessId: BUSINESS_A,
        area,
        objectId: OBJECT,
        name: 'f.csv',
      });
    }
    // Brochures and media-incoming stay durable and private.
    expect(
      buildObjectKey({
        businessId: BUSINESS_A,
        area: 'brochures',
        objectId: OBJECT,
        name: 'a.pdf',
      }),
    ).toBe(`businesses/${BUSINESS_A}/brochures/${OBJECT}/a.pdf`);
  });

  it('refuses an area in the other layout (old-style temp keys, temp-style durable keys)', () => {
    expect(parseObjectKey(`businesses/${BUSINESS_A}/imports/${OBJECT}/errors.csv`)).toBeNull();
    expect(parseObjectKey(`brochures/businesses/${BUSINESS_A}/${OBJECT}/a.pdf`)).toBeNull();
    expect(parseObjectKey(`exports/tenants/${BUSINESS_A}/${OBJECT}/a.csv`)).toBeNull();
  });

  it('has exactly one lifecycle rule per temporary area: exports 1 day, imports 7, reports 7', () => {
    const temp = Object.entries(STORAGE_AREAS)
      .filter(([, bucket]) => bucket === 'temp')
      .map(([area]) => area)
      .sort();
    expect(TEMP_LIFECYCLE_RULES.map((rule) => rule.area).sort()).toEqual(temp);
    expect(Object.fromEntries(TEMP_LIFECYCLE_RULES.map((r) => [r.area, r.expireDays]))).toEqual({
      exports: 1,
      imports: 7,
      'import-reports': 7,
    });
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
      assertKeyInBusiness(`imports/businesses/${BUSINESS_A}/${OBJECT}/../x`, BUSINESS_A),
    ).toThrow();
    expect(() =>
      assertKeyInBusiness(`imports/businesses/${BUSINESS_A}/${OBJECT}/file.csv/x`, BUSINESS_A),
    ).toThrow();
    expect(() =>
      assertKeyInBusiness(`businesses/${BUSINESS_A}/brochures/${OBJECT}/../x`, BUSINESS_A),
    ).toThrow();
  });

  it('the instance runbook script applies the same lifecycle rules on R2 (infra/scripts/instance.mjs)', async () => {
    const script = new URL('../../../infra/scripts/instance.mjs', import.meta.url);
    const { TEMP_LIFECYCLE } = (await import(script.href)) as {
      TEMP_LIFECYCLE: readonly { prefix: string; expireDays: number }[];
    };
    expect(TEMP_LIFECYCLE).toEqual(
      TEMP_LIFECYCLE_RULES.map((rule) => ({
        prefix: `${rule.area}/`,
        expireDays: rule.expireDays,
      })),
    );
  });
});
