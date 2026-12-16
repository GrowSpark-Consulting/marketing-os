/**
 * recordActivity (Week 1 plan day 6; CLAUDE.md rule 18): the one way to write the activity log.
 *
 *   await recordActivity('member.role_changed', { type: 'membership', id }, null, { from, to }, tx);
 *
 * The actor comes from the request or job context, never from the caller: actor type (user, AI,
 * system), the user (the signed-in user, or the user the AI or a job acts for), the business, the
 * request ID and the correlation ID. Pass the tenant transaction (`tx`) of the change, so the entry
 * commits or rolls back with it; without it the entry is written on its own through `ctx.db`.
 *
 * Refused (400 VALIDATION_ERROR, nothing written):
 * - an AI action without a reason (`details.issues[0].code = "ai_reason_required"`);
 * - a malformed action name, an entity without both type and ID, or a reason over 1000 characters;
 * - metadata that is not a small JSON object, or that has a key named like a secret (token, secret,
 *   password, *key …) or a token-shaped value. The log is readable by every member: no secrets,
 *   tokens, prompts or message text.
 *
 * The table is append-only: the tenant client and a database trigger refuse UPDATE and DELETE.
 */
import type { TenantClient, TenantTransaction } from '@marketing-os/db';
import { getContext } from './context.js';
import { ValidationError } from './errors.js';
import { isSecretKey, scrubSecretValues } from './logger.js';

/** What the entry is about, e.g. `{ type: 'membership', id }`. */
export interface ActivityEntity {
  type: string;
  id: string;
}

/** JSON values allowed in activity metadata. */
export type ActivityValue =
  | string
  | number
  | boolean
  | null
  | readonly ActivityValue[]
  | { readonly [key: string]: ActivityValue };

export type ActivityMetadata = Readonly<Record<string, ActivityValue>>;

/** The tenant client or a tenant transaction: only the activity log is used. */
export type ActivityWriter =
  Pick<TenantTransaction, 'activityLog'> | Pick<TenantClient, 'activityLog'>;

export interface RecordedActivity {
  id: string;
}

export const ACTION_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const ENTITY_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_REASON = 1000;
const MAX_METADATA_BYTES = 8 * 1024;

function invalid(path: string, code: string, message: string): ValidationError {
  return new ValidationError('The request is invalid.', {
    details: { issues: [{ path, code, message }] },
  });
}

/** Throws on a secret-like key or a token-shaped string anywhere in the metadata. */
function checkMetadataValue(value: unknown, path: string, depth: number): void {
  if (depth > 5) throw invalid(path, 'too_deep', 'Activity metadata is nested too deeply.');
  if (typeof value === 'string') {
    if (scrubSecretValues(value) !== value) {
      throw invalid(path, 'secret_value', 'Activity metadata must not contain a token or secret.');
    }
    return;
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw invalid(path, 'invalid_number', 'Activity metadata numbers must be finite.');
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      checkMetadataValue(item, `${path}.${String(index)}`, depth + 1);
    });
    return;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, inner] of Object.entries(value)) {
      if (isSecretKey(key)) {
        throw invalid(`${path}.${key}`, 'secret_key', 'Activity metadata must not hold secrets.');
      }
      checkMetadataValue(inner, `${path}.${key}`, depth + 1);
    }
    return;
  }
  throw invalid(path, 'not_json', 'Activity metadata must be plain JSON.');
}

/**
 * Writes one activity entry for the current business, with the actor from the context. Returns its
 * ID. See the file header for what is refused.
 */
export async function recordActivity(
  action: string,
  entity: ActivityEntity | null,
  reason: string | null,
  metadata: ActivityMetadata = {},
  tx?: ActivityWriter,
): Promise<RecordedActivity> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();

  if (action.length > 100 || !ACTION_PATTERN.test(action)) {
    throw invalid(
      'action',
      'invalid_action',
      'An action is lower-case and dotted, e.g. member.invited.',
    );
  }
  const trimmedReason = reason?.trim() ?? '';
  if (ctx.actorType === 'ai' && trimmedReason === '') {
    throw invalid('reason', 'ai_reason_required', 'An AI action must say why (CLAUDE.md rule 18).');
  }
  if (trimmedReason.length > MAX_REASON) {
    throw invalid('reason', 'too_big', `A reason has at most ${String(MAX_REASON)} characters.`);
  }
  if (scrubSecretValues(trimmedReason) !== trimmedReason) {
    throw invalid('reason', 'secret_value', 'A reason must not contain a token or secret.');
  }
  if (entity !== null) {
    if (!ENTITY_TYPE_PATTERN.test(entity.type) || entity.id === '' || entity.id.length > 200) {
      throw invalid('entity', 'invalid_entity', 'An entity needs a lower-case type and an ID.');
    }
  }
  checkMetadataValue(metadata, 'metadata', 0);
  if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > MAX_METADATA_BYTES) {
    throw invalid('metadata', 'too_big', 'Activity metadata is limited to 8 KB.');
  }
  if (ctx.actorType === 'user' && ctx.userId === undefined) {
    throw invalid('actor', 'no_user', 'A user action needs a signed-in user.');
  }

  const writer: ActivityWriter = tx ?? ctx.db;
  const row = await writer.activityLog.create({
    data: {
      businessId,
      actorType: ctx.actorType,
      actorUserId: ctx.userId ?? null,
      action,
      entityType: entity?.type ?? null,
      entityId: entity?.id ?? null,
      reason: trimmedReason === '' ? null : trimmedReason,
      requestId: ctx.requestId.slice(0, 200),
      correlationId: ctx.correlationId.slice(0, 128),
      metadata,
    },
    select: { id: true },
  });
  return row;
}
