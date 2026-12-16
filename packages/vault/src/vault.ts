/**
 * The vault API (Week 1 plan day 4; CLAUDE.md rules 9 and 12; D13). Later modules (Meta, Google,
 * LinkedIn and WhatsApp connect flows from week 2) store and use tokens only through these
 * functions. There are no HTTP endpoints for secrets, and no response ever carries a value.
 *
 *   const vault = createVault({ keyring: config.vaultKeyring, database });
 *   const info = await vault.put({ kind: 'meta', provider: 'meta', externalRef: accountId, value });
 *   const token = await vault.get(info.id);   // decrypted in memory, at the moment of use
 *
 * Business scope: every function works on the business of the current request or job context
 * (getContext()), the same as ctx.db. A secret of another business is NOT_FOUND (rule 4).
 *
 * Who may change secrets (put, rotate, revoke, markStatus):
 * - a user who is the business's Owner AND passed requireRecentLogin in this request (rule 12;
 *   Week 2 connect routes use CONNECTED_ACCOUNT_CHANGE in apps/api, which does both);
 * - the system (jobs and webhooks: token refresh, health checks).
 * The AI never changes connected accounts (V1 plan 9.6, 9.7). Reading (`get`) is allowed for any
 * actor in the business's context, because jobs and requests need the token to call the provider.
 *
 * Values never appear in logs, errors or return values; only `get` returns one, to the caller.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  getContext,
  NotFoundError,
  ValidationError,
  type VaultKeyring,
} from '@marketing-os/core';
import { SecretKind, SecretStatus, type Database } from '@marketing-os/db';
import {
  SecretConflictError,
  vaultStoreFor,
  type SecretRecord,
  type VaultStore,
} from '@marketing-os/db/vault-store';
import { z } from 'zod';
import { openSecret, sealSecret } from './envelope.js';

/** What callers see about a secret: metadata only. Never the value or key material. */
export interface SecretInfo {
  id: string;
  kind: SecretKind;
  provider: string;
  externalRef: string;
  lastFour: string | null;
  status: SecretStatus;
  keyVersion: string | null;
  expiresAt: Date | null;
  lastCheckedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Without the value: the value is checked separately and never passed through Zod or a log. */
export const secretKindSchema = z.enum(SecretKind);
const providerSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
// Printable, no control characters: an ID from the provider.
const externalRefSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^\p{Cc}]+$/u);
const optionalExpiry = z.date().nullable().optional();

export const putSecretInputSchema = z.strictObject({
  kind: secretKindSchema,
  provider: providerSchema,
  externalRef: externalRefSchema,
  expiresAt: optionalExpiry,
  /** Store the value's last 4 characters, to help a user recognise it. Default false. */
  keepLastFour: z.boolean().optional(),
});
export type PutSecretInput = z.input<typeof putSecretInputSchema> & { value: string };

export const rotateSecretInputSchema = z.strictObject({
  expiresAt: optionalExpiry,
  keepLastFour: z.boolean().optional(),
});
export type RotateSecretInput = z.input<typeof rotateSecretInputSchema> & { value: string };

export const markStatusInputSchema = z.strictObject({
  status: z.enum(['active', 'expiring', 'needs_reconnect']),
  checkedAt: z.date().optional(),
  expiresAt: optionalExpiry,
});
export type MarkStatusInput = z.input<typeof markStatusInputSchema>;

export const listSecretsInputSchema = z.strictObject({
  kind: secretKindSchema.optional(),
  status: z.enum(SecretStatus).optional(),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(100).default(20),
});
export type ListSecretsInput = z.input<typeof listSecretsInputSchema>;

/** A change to a secret, for the activity log and the Owners' email alert (day 5–6). No value. */
export interface SecretChangeEvent {
  action: 'secret.created' | 'secret.replaced' | 'secret.revoked' | 'secret.status_changed';
  businessId: string;
  secretId: string;
  kind: SecretKind;
  provider: string;
  externalRef: string;
  status: SecretStatus;
  actorType: 'user' | 'ai' | 'system';
  userId: string | undefined;
  requestId: string;
}

export interface VaultOptions {
  keyring: VaultKeyring;
  database: Database;
  /** Called after every change. Day 6 wires the activity log and the Owner email alert here. */
  onChange?: (event: SecretChangeEvent) => Promise<void> | void;
  /** Tests pass a fixed clock. */
  now?: () => Date;
}

export interface Vault {
  /** Stores a token, or replaces the value of the same kind + external reference. */
  put(input: PutSecretInput): Promise<SecretInfo>;
  /** Decrypts the value in memory. Do not keep, log or return it. */
  get(secretId: string): Promise<string>;
  /** Replaces the value of an existing secret (e.g. a refreshed token) with a new data key. */
  rotate(secretId: string, input: RotateSecretInput): Promise<SecretInfo>;
  /** Erases the key material for good and marks the secret revoked. Idempotent. */
  revoke(secretId: string): Promise<SecretInfo>;
  /** Health-check result: active, expiring or needs_reconnect (not revoked: use revoke). */
  markStatus(secretId: string, input: MarkStatusInput): Promise<SecretInfo>;
  describe(secretId: string): Promise<SecretInfo>;
  /** Cursor pagination by ID (rule: lists return { data, nextCursor }). */
  list(input?: ListSecretsInput): Promise<{ data: SecretInfo[]; nextCursor: string | null }>;
}

function toInfo(record: SecretRecord): SecretInfo {
  return {
    id: record.id,
    kind: record.kind,
    provider: record.provider,
    externalRef: record.externalRef,
    lastFour: record.lastFour,
    status: record.status,
    keyVersion: record.keyVersion,
    expiresAt: record.expiresAt,
    lastCheckedAt: record.lastCheckedAt,
    revokedAt: record.revokedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

const notFound = () => new NotFoundError('Secret not found.');

/** Zod messages do not echo input values; the value is never part of the parsed object anyway. */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ValidationError('The secret request is invalid.', {
      details: {
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  return result.data;
}

/** The value is checked here, outside Zod, so no library ever holds it in an issue. */
function checkValue(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ValidationError('The secret value must be a non-empty string.');
  }
  return value;
}

/**
 * Last 4 characters, only when asked and only for long printable-ASCII values (provider tokens),
 * where 4 characters give little away.
 */
function lastFourOf(value: string, keep: boolean | undefined): string | null {
  if (keep !== true) return null;
  return value.length >= 16 && /^[\x21-\x7e]+$/.test(value) ? value.slice(-4) : null;
}

/** Rule 12 and V1 plan 9.6: who may change a connected account's secret. */
function assertMayChange(): void {
  const ctx = getContext();
  if (ctx.actorType === 'system') return;
  if (ctx.actorType === 'ai') {
    throw new ForbiddenError('The AI cannot change connected accounts.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  if (ctx.role !== 'owner') {
    throw new ForbiddenError('Only the Owner can change connected accounts.', {
      details: { reason: 'role_not_allowed' },
    });
  }
  if (!ctx.recentLoginVerified) {
    throw new ForbiddenError('Please sign in again to continue.', {
      details: { reason: 'reauth_required', maxAgeMinutes: 10 },
    });
  }
}

export function createVault(options: VaultOptions): Vault {
  const { keyring } = options;
  const store: VaultStore = vaultStoreFor(options.database);
  const now = options.now ?? (() => new Date());

  const businessId = () => getContext().requireBusinessId();

  async function notify(action: SecretChangeEvent['action'], record: SecretRecord) {
    if (options.onChange === undefined) return;
    const ctx = getContext();
    await options.onChange({
      action,
      businessId: record.businessId,
      secretId: record.id,
      kind: record.kind,
      provider: record.provider,
      externalRef: record.externalRef,
      status: record.status,
      actorType: ctx.actorType,
      userId: ctx.userId,
      requestId: ctx.requestId,
    });
  }

  async function replace(
    business: string,
    record: SecretRecord,
    value: string,
    input: {
      provider: string;
      expiresAt?: Date | null | undefined;
      keepLastFour?: boolean | undefined;
    },
  ): Promise<SecretRecord> {
    const sealed = sealSecret(
      keyring,
      { businessId: business, secretId: record.id, kind: record.kind },
      value,
    );
    const updated = await store.replaceValue(business, record.id, {
      provider: input.provider,
      lastFour: lastFourOf(value, input.keepLastFour),
      expiresAt: input.expiresAt === undefined ? record.expiresAt : input.expiresAt,
      sealed,
    });
    if (updated === null) throw notFound();
    return updated;
  }

  return {
    async put(input) {
      assertMayChange();
      const { value: rawValue, ...rest } = input;
      const value = checkValue(rawValue);
      const meta = parse(putSecretInputSchema, rest);
      const business = businessId();

      const replaceExisting = async (existing: SecretRecord) => {
        const updated = await replace(business, existing, value, meta);
        await notify('secret.replaced', updated);
        return toInfo(updated);
      };

      const existing = await store.findByRef(business, meta.kind, meta.externalRef);
      if (existing !== null) return replaceExisting(existing);

      const id = randomUUIDv7();
      const sealed = sealSecret(
        keyring,
        { businessId: business, secretId: id, kind: meta.kind },
        value,
      );
      try {
        const created = await store.create(business, {
          id,
          kind: meta.kind,
          provider: meta.provider,
          externalRef: meta.externalRef,
          lastFour: lastFourOf(value, meta.keepLastFour),
          expiresAt: meta.expiresAt ?? null,
          sealed,
        });
        await notify('secret.created', created);
        return toInfo(created);
      } catch (error) {
        if (!(error instanceof SecretConflictError)) throw error;
      }
      // A concurrent put created the same (kind, externalRef) first: replace its value instead.
      const winner = await store.findByRef(business, meta.kind, meta.externalRef);
      if (winner === null) {
        throw new ConflictError('The secret was changed at the same time; try again.', {
          details: { reason: 'concurrent_change' },
        });
      }
      return replaceExisting(winner);
    },

    async get(secretId) {
      const business = businessId();
      const found = await store.readSealed(business, secretId);
      if (found === null) throw notFound();
      if (found.sealed === null) {
        throw new ConflictError('This connected account was disconnected.', {
          details: { reason: 'secret_revoked' },
        });
      }
      return openSecret(
        keyring,
        { businessId: business, secretId: found.record.id, kind: found.record.kind },
        found.sealed,
      );
    },

    async rotate(secretId, input) {
      assertMayChange();
      const { value: rawValue, ...rest } = input;
      const value = checkValue(rawValue);
      const meta = parse(rotateSecretInputSchema, rest);
      const business = businessId();
      const record = await store.find(business, secretId);
      if (record === null) throw notFound();
      const updated = await replace(business, record, value, {
        ...meta,
        provider: record.provider,
      });
      await notify('secret.replaced', updated);
      return toInfo(updated);
    },

    async revoke(secretId) {
      assertMayChange();
      const business = businessId();
      const before = await store.find(business, secretId);
      if (before === null) throw notFound();
      const revoked = await store.revoke(business, secretId, now());
      if (revoked === null) throw notFound();
      if (before.status !== 'revoked') await notify('secret.revoked', revoked);
      return toInfo(revoked);
    },

    async markStatus(secretId, input) {
      assertMayChange();
      const change = parse(markStatusInputSchema, input);
      const business = businessId();
      const record = await store.find(business, secretId);
      if (record === null) throw notFound();
      if (record.status === 'revoked') {
        throw new ConflictError('This connected account was disconnected.', {
          details: { reason: 'secret_revoked' },
        });
      }
      const updated = await store.setStatus(business, record.id, {
        status: change.status,
        lastCheckedAt: change.checkedAt ?? now(),
        ...(change.expiresAt === undefined ? {} : { expiresAt: change.expiresAt }),
      });
      if (updated === null) throw notFound();
      if (updated.status !== record.status) await notify('secret.status_changed', updated);
      return toInfo(updated);
    },

    async describe(secretId) {
      const record = await store.find(businessId(), secretId);
      if (record === null) throw notFound();
      return toInfo(record);
    },

    async list(input = {}) {
      const filter = parse(listSecretsInputSchema, input);
      const rows = await store.list(businessId(), {
        ...(filter.kind === undefined ? {} : { kind: filter.kind }),
        ...(filter.status === undefined ? {} : { status: filter.status }),
        ...(filter.cursor === undefined ? {} : { cursor: filter.cursor }),
        limit: filter.limit + 1,
      });
      const page = rows.slice(0, filter.limit);
      return {
        data: page.map(toInfo),
        nextCursor: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
      };
    },
  };
}
