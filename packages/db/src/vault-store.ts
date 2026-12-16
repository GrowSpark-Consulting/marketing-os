/**
 * The vault store (D13): the only code that reads or writes the secrets table's encrypted columns.
 *
 * Published as the subpath `@marketing-os/db/vault-store`, which ESLint and the import guard allow
 * in packages/vault only. Everything else reaches secrets through packages/vault, and the tenant
 * client (ctx.db) refuses the Secret model entirely.
 *
 * - Per-business operations run through the tenant scoping (forBusinessSealed), so a secret of
 *   another business is simply not found.
 * - Encrypted columns are globally omitted (client.ts); only `readSealed` and the rotation listing
 *   opt in, per query, to exactly the columns they need.
 * - Rotation is the one cross-business operation: it reads only wrapped data keys (never the
 *   ciphertext) and updates each row only if its wrapped key is unchanged.
 *
 * This module stores and loads bytes; it never encrypts or decrypts anything.
 */
import type { PrismaClient } from './client.js';
import { databaseClientOf, type Database } from './database.js';
import { Prisma, type SecretKind, type SecretStatus } from './generated/prisma/client.js';
import { forBusinessSealed, normaliseBusinessId } from './tenant.js';

export { SecretKind, SecretStatus } from './generated/prisma/enums.js';

/** Everything about a secret except its key material. Safe to log; never contains a value. */
export interface SecretRecord {
  id: string;
  businessId: string;
  kind: SecretKind;
  provider: string;
  externalRef: string;
  keyVersion: string | null;
  lastFour: string | null;
  status: SecretStatus;
  expiresAt: Date | null;
  lastCheckedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The stored key material of one secret (envelope encryption, packages/vault). */
export interface SealedColumns {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  wrappedKey: Uint8Array;
  keyVersion: string;
}

export interface NewSecretRow {
  id: string;
  kind: SecretKind;
  provider: string;
  externalRef: string;
  lastFour: string | null;
  expiresAt: Date | null;
  sealed: SealedColumns;
}

export interface ReplacedValue {
  provider: string;
  lastFour: string | null;
  expiresAt: Date | null;
  sealed: SealedColumns;
}

export interface StatusChange {
  status: Exclude<SecretStatus, 'revoked'>;
  lastCheckedAt?: Date;
  /** `null` clears it; omitted leaves it unchanged. */
  expiresAt?: Date | null;
}

export interface SecretListFilter {
  kind?: SecretKind;
  status?: SecretStatus;
  /** ID of the last secret of the previous page. */
  cursor?: string;
  limit: number;
}

export interface RewrapRow {
  id: string;
  businessId: string;
  kind: SecretKind;
  wrappedKey: Uint8Array;
  keyVersion: string;
}

/** Storing a new secret collided with one of the same kind and external reference. */
export class SecretConflictError extends Error {
  constructor() {
    super('A secret of this kind already exists for this external reference.');
    this.name = 'SecretConflictError';
  }
}

export interface VaultStore {
  find(businessId: string, id: string): Promise<SecretRecord | null>;
  findByRef(
    businessId: string,
    kind: SecretKind,
    externalRef: string,
  ): Promise<SecretRecord | null>;
  list(businessId: string, filter: SecretListFilter): Promise<SecretRecord[]>;
  /** The record and its key material (null when revoked). The only read of encrypted columns. */
  readSealed(
    businessId: string,
    id: string,
  ): Promise<{ record: SecretRecord; sealed: SealedColumns | null } | null>;
  /** Throws SecretConflictError if (kind, externalRef) already exists in the business. */
  create(businessId: string, row: NewSecretRow): Promise<SecretRecord>;
  /** New key material for an existing secret (also re-activates a revoked one). Null if not found. */
  replaceValue(businessId: string, id: string, value: ReplacedValue): Promise<SecretRecord | null>;
  /** Null if not found or revoked (a revoked secret keeps that status). */
  setStatus(businessId: string, id: string, change: StatusChange): Promise<SecretRecord | null>;
  /** Erases the key material and marks the secret revoked. Idempotent. Null if not found. */
  revoke(businessId: string, id: string, at: Date): Promise<SecretRecord | null>;

  // Master key rotation (cross-business; packages/vault rotateMasterKey).
  listForRewrap(options: {
    activeVersion: string;
    afterId: string | undefined;
    limit: number;
  }): Promise<RewrapRow[]>;
  replaceWrappedKey(
    row: { id: string; businessId: string },
    from: { wrappedKey: Uint8Array; keyVersion: string },
    to: { wrappedKey: Uint8Array; keyVersion: string },
  ): Promise<boolean>;
  countByKeyVersion(): Promise<Record<string, number>>;
}

/** Metadata columns only: never the encrypted ones. */
const RECORD_SELECT = {
  id: true,
  businessId: true,
  kind: true,
  provider: true,
  externalRef: true,
  keyVersion: true,
  lastFour: true,
  status: true,
  expiresAt: true,
  lastCheckedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SecretSelect;

const SEALED_SELECT = {
  ...RECORD_SELECT,
  ciphertext: true,
  iv: true,
  authTag: true,
  wrappedKey: true,
} as const satisfies Prisma.SecretSelect;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function isNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

/** Copies a Prisma record into a plain SecretRecord (no extra fields can slip through). */
function toRecord(row: { [K in keyof SecretRecord]: SecretRecord[K] }): SecretRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    kind: row.kind,
    provider: row.provider,
    externalRef: row.externalRef,
    keyVersion: row.keyVersion,
    lastFour: row.lastFour,
    status: row.status,
    expiresAt: row.expiresAt,
    lastCheckedAt: row.lastCheckedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A copy on a plain ArrayBuffer, as Prisma's Bytes input expects. */
const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(value);

const sealedData = (sealed: SealedColumns) => ({
  ciphertext: bytes(sealed.ciphertext),
  iv: bytes(sealed.iv),
  authTag: bytes(sealed.authTag),
  wrappedKey: bytes(sealed.wrappedKey),
  keyVersion: sealed.keyVersion,
});

/** Null for a malformed ID, so a bad ID behaves like a missing secret (404, rule 4). */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (id: string): string | null => (UUID_PATTERN.test(id) ? id.toLowerCase() : null);

export function createVaultStore(prisma: PrismaClient): VaultStore {
  const scoped = (businessId: string) => forBusinessSealed(prisma, businessId).secret;

  return {
    async find(businessId, id) {
      const secretId = validId(id);
      if (secretId === null) return null;
      const row = await scoped(businessId).findUnique({
        where: { id: secretId },
        select: RECORD_SELECT,
      });
      return row === null ? null : toRecord(row);
    },

    async findByRef(businessId, kind, externalRef) {
      const row = await scoped(businessId).findFirst({
        where: { kind, externalRef },
        select: RECORD_SELECT,
      });
      return row === null ? null : toRecord(row);
    },

    async list(businessId, filter) {
      const cursor = filter.cursor === undefined ? undefined : validId(filter.cursor);
      if (cursor === null) return [];
      const rows = await scoped(businessId).findMany({
        where: {
          ...(filter.kind === undefined ? {} : { kind: filter.kind }),
          ...(filter.status === undefined ? {} : { status: filter.status }),
          ...(cursor === undefined ? {} : { id: { gt: cursor } }),
        },
        orderBy: { id: 'asc' },
        take: filter.limit,
        select: RECORD_SELECT,
      });
      return rows.map(toRecord);
    },

    async readSealed(businessId, id) {
      const secretId = validId(id);
      if (secretId === null) return null;
      const row = await scoped(businessId).findUnique({
        where: { id: secretId },
        select: SEALED_SELECT,
      });
      if (row === null) return null;
      const { ciphertext, iv, authTag, wrappedKey, keyVersion } = row;
      const sealed =
        ciphertext !== null &&
        iv !== null &&
        authTag !== null &&
        wrappedKey !== null &&
        keyVersion !== null
          ? { ciphertext, iv, authTag, wrappedKey, keyVersion }
          : null;
      return { record: toRecord(row), sealed };
    },

    async create(businessId, row) {
      try {
        const created = await scoped(businessId).create({
          data: {
            id: row.id,
            businessId: normaliseBusinessId(businessId),
            kind: row.kind,
            provider: row.provider,
            externalRef: row.externalRef,
            lastFour: row.lastFour,
            expiresAt: row.expiresAt,
            ...sealedData(row.sealed),
          },
          select: RECORD_SELECT,
        });
        return toRecord(created);
      } catch (error) {
        if (isUniqueViolation(error)) throw new SecretConflictError();
        throw error;
      }
    },

    async replaceValue(businessId, id, value) {
      const secretId = validId(id);
      if (secretId === null) return null;
      try {
        const updated = await scoped(businessId).update({
          where: { id: secretId },
          data: {
            provider: value.provider,
            lastFour: value.lastFour,
            expiresAt: value.expiresAt,
            ...sealedData(value.sealed),
            status: 'active',
            revokedAt: null,
            lastCheckedAt: null,
          },
          select: RECORD_SELECT,
        });
        return toRecord(updated);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async setStatus(businessId, id, change) {
      const secretId = validId(id);
      if (secretId === null) return null;
      const client = scoped(businessId);
      const { count } = await client.updateMany({
        where: { id: secretId, status: { not: 'revoked' } },
        data: {
          status: change.status,
          ...(change.lastCheckedAt === undefined ? {} : { lastCheckedAt: change.lastCheckedAt }),
          ...(change.expiresAt === undefined ? {} : { expiresAt: change.expiresAt }),
        },
      });
      if (count === 0) return null;
      const row = await client.findUnique({ where: { id: secretId }, select: RECORD_SELECT });
      return row === null ? null : toRecord(row);
    },

    async revoke(businessId, id, at) {
      const secretId = validId(id);
      if (secretId === null) return null;
      const client = scoped(businessId);
      await client.updateMany({
        where: { id: secretId, status: { not: 'revoked' } },
        data: {
          status: 'revoked',
          revokedAt: at,
          ciphertext: null,
          iv: null,
          authTag: null,
          wrappedKey: null,
          keyVersion: null,
          lastFour: null,
        },
      });
      const row = await client.findUnique({ where: { id: secretId }, select: RECORD_SELECT });
      return row === null ? null : toRecord(row);
    },

    async listForRewrap({ activeVersion, afterId, limit }) {
      const rows = await prisma.secret.findMany({
        where: {
          status: { not: 'revoked' },
          keyVersion: { not: activeVersion },
          ...(afterId === undefined ? {} : { id: { gt: afterId } }),
        },
        orderBy: { id: 'asc' },
        take: limit,
        // The wrapped data key only: rotation never reads a ciphertext.
        select: { id: true, businessId: true, kind: true, wrappedKey: true, keyVersion: true },
      });
      return rows.flatMap((row) =>
        row.wrappedKey === null || row.keyVersion === null
          ? []
          : [
              {
                id: row.id,
                businessId: row.businessId,
                kind: row.kind,
                wrappedKey: row.wrappedKey,
                keyVersion: row.keyVersion,
              },
            ],
      );
    },

    async replaceWrappedKey(row, from, to) {
      const { count } = await forBusinessSealed(prisma, row.businessId).secret.updateMany({
        where: {
          id: row.id,
          status: { not: 'revoked' },
          keyVersion: from.keyVersion,
          wrappedKey: { equals: bytes(from.wrappedKey) },
        },
        data: { wrappedKey: bytes(to.wrappedKey), keyVersion: to.keyVersion },
      });
      return count === 1;
    },

    async countByKeyVersion() {
      const groups = await prisma.secret.groupBy({
        by: ['keyVersion'],
        where: { status: { not: 'revoked' } },
        _count: { _all: true },
      });
      const counts: Record<string, number> = {};
      for (const group of groups) {
        if (group.keyVersion !== null) counts[group.keyVersion] = group._count._all;
      }
      return counts;
    },
  };
}

/** The vault store of an application database. Only packages/vault may import this module. */
export function vaultStoreFor(database: Database): VaultStore {
  return createVaultStore(databaseClientOf(database));
}
