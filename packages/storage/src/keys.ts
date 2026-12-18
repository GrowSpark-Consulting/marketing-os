/**
 * Object keys (D20). Every key is chosen by the server and has the form
 *
 *   businesses/{businessId}/{area}/{objectId}/{name}
 *
 * - `businessId` comes from the request or job context, never from the caller's input.
 * - `area` is one of STORAGE_AREAS (a new area is added here, reviewed by Developer A).
 * - `objectId` is the UUID v7 of the database row the file belongs to (media asset, brochure, import,
 *   export), so a key never needs to be stored twice and never repeats.
 * - `name` is a fixed name chosen by the module (`original.jpg`, `thumb-320.webp`, `file.csv`,
 *   `errors.csv`): never the user's file name, which is kept in the database for display only.
 */

/** Which bucket: public media (customer sites and ads, D21) or private files (signed links only). */
export const STORAGE_BUCKETS = ['public', 'private'] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

/** Folders under a business, and the bucket each one lives in. */
export const STORAGE_AREAS = Object.freeze({
  /** Checked media; originals and thumbnails (Developer B, D22). */
  media: 'public',
  /** Media uploads before the worker has checked their real type (moved to `media` when valid). */
  'media-incoming': 'private',
  brochures: 'private',
  imports: 'private',
  exports: 'private',
} as const satisfies Record<string, StorageBucket>);
export type StorageArea = keyof typeof STORAGE_AREAS;

/** A key built by buildObjectKey (or checked by parseObjectKey): never a free string. */
export type StorageKey = string & { readonly __storageKey: unique symbol };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^[a-z0-9][a-z0-9-]{0,62}(\.[a-z0-9]{1,8})?$/;

export class StorageKeyError extends Error {
  override readonly name = 'StorageKeyError';
}

function isArea(value: string): value is StorageArea {
  return Object.hasOwn(STORAGE_AREAS, value);
}

export function buildObjectKey(input: {
  businessId: string;
  area: StorageArea;
  objectId: string;
  name: string;
}): StorageKey {
  const { businessId, area, objectId, name } = input;
  if (!UUID.test(businessId)) throw new StorageKeyError('businessId must be a lower-case UUID');
  if (!isArea(area)) throw new StorageKeyError(`Unknown storage area ${String(area)}`);
  if (!UUID.test(objectId)) throw new StorageKeyError('objectId must be a lower-case UUID');
  if (!NAME.test(name)) {
    throw new StorageKeyError('name must be a fixed lower-case name such as original.jpg');
  }
  return `businesses/${businessId}/${area}/${objectId}/${name}` as StorageKey;
}

export interface ParsedObjectKey {
  businessId: string;
  area: StorageArea;
  objectId: string;
  name: string;
}

/** Parses a key; null when it is not a well-formed key (any other shape, `..`, extra segments). */
export function parseObjectKey(key: string): ParsedObjectKey | null {
  const parts = key.split('/');
  if (parts.length !== 5 || parts[0] !== 'businesses') return null;
  const [, businessId = '', area = '', objectId = '', name = ''] = parts;
  if (!UUID.test(businessId) || !isArea(area) || !UUID.test(objectId) || !NAME.test(name))
    return null;
  return { businessId, area, objectId, name };
}

/**
 * The guard every storage operation runs first: the key must be well formed and belong to the
 * business of the current context. Throws otherwise (the caller answers 404, CLAUDE.md rule 4).
 */
export function assertKeyInBusiness(key: string, businessId: string): StorageKey {
  const parsed = parseObjectKey(key);
  if (parsed === null || parsed.businessId !== businessId) {
    throw new StorageKeyError('The key does not belong to this business');
  }
  return key as StorageKey;
}

/** The bucket a key's area lives in. */
export function bucketOf(key: StorageKey): StorageBucket {
  const parsed = parseObjectKey(key);
  if (parsed === null) throw new StorageKeyError('Malformed key');
  return STORAGE_AREAS[parsed.area];
}
