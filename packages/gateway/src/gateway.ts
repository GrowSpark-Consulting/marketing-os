/**
 * The action gateway (Week 1 plan day 6; CLAUDE.md rule 21; V1 plan 9.7): the one path every
 * important action takes from week 2.
 *
 *   const result = await gateway.execute({ type: 'test.broadcast', input: { recipients: 40 }, reason });
 *
 * In this order (policy.ts):
 * 0. Is the AI asking, while an Owner has paused AI (D41)? 409 `ai_paused_by_owner`.
 * 1. Permission: may this actor's role do this action? An AI action without a reason is refused.
 * 2. Autonomy level and 3. limits: run now, or ask for approval.
 * 4. Consent (day 11): an action that messages contacts keeps only those who may be messaged; the
 *    approval and the job get only them, the log keeps the counts. Nobody left → 409
 *    `no_eligible_recipients`.
 * 5. Ads (day 18, ad-guardrails.ts): an action on ads that would pass the ad account's monthly spend
 *    limit is refused (409); it is checked once more in the transaction that queues the job.
 * 6. Confirmation (day 29, D33; broadcasts: D40): an Owner's or Admin's own run of an action with a `confirmation` goes on only with
 *    `confirm` and the version of the summary they saw; else 409 `confirmation_required` with the summary.
 * 7. Needs approval → a pending approval, Owners and Admins notified (in-app, and an optional email
 *    that only links to the inbox), its expiry scheduled. Otherwise → the job, through the outbox.
 * 8. The result is logged: `approval.requested`, `action.queued`, or `action.refused`.
 *
 * Steps 7 and 8 happen in one transaction with the data they belong to, so a rolled-back request
 * leaves no approval, job or log entry behind; a refusal is logged on its own and then thrown.
 */
import { createHash } from 'node:crypto';
import { aiPausedByOwnerError, isStoppedByOwner } from '@marketing-os/ai';
import type { ConsentChannel } from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  recordActivity,
  ValidationError,
  type ActivityMetadata,
  type ExecutionContext,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction } from '@marketing-os/queue';
import type { ActionDefinition, ActionRegistry, ApprovalDescription } from './actions.js';
import { assertWithinMonthlyLimit, holdMonthlyLimit, type AdAction } from './ad-guardrails.js';
import { contactConsent, exclusionCounts, type ConsentFilter } from './consent.js';
import {
  isCoveredByApprovedPlan,
  type PlanCoverage,
  type PlanCoverageOptions,
  type PlanItem,
  type PlanRef,
} from './approved-plans.js';
import { approvalExpireJob } from './jobs/approval-expire.js';
import { emailAlertJob } from './jobs/email-alert.js';
import { APPROVER_ROLES, notifyRoles, requestedType } from './notifications.js';
import { policyOf, type PolicySource } from './policy-table.js';
import { aiReason, assertMayRequest, route } from './policy.js';
import { GatewayRefusal, refusal } from './refusal.js';
import { addExclusions, segments, totalExcluded } from './segments/audience.js';
import { APPROVAL_EXPIRY_SETTING, approvalExpiryHoursSchema, readSetting } from './settings.js';

export interface ExecuteRequest {
  type: string;
  input: unknown;
  /** Why. Required for the AI (CLAUDE.md rule 18); optional for members. */
  reason?: string | null;
  /** The person saw the summary with this version and confirmed it (actions with a `confirmation`). */
  confirm?: boolean | undefined;
  summaryVersion?: string | undefined;
}

/** How many of an action's contacts it goes on with (only for actions that message contacts). */
export interface RecipientCounts {
  allowed: number;
  excluded: number;
}

export type ExecuteResult =
  | { outcome: 'queued'; jobId: string; selfApproved: boolean; recipients?: RecipientCounts }
  | { outcome: 'pending_approval'; approvalId: string; recipients?: RecipientCounts };

/** What `authorize` decided (day 15). */
export type AuthorizeResult =
  | { outcome: 'allowed'; selfApproved: boolean; autopilot: boolean }
  | { outcome: 'pending_approval'; approvalId: string };

export interface Gateway {
  execute(request: ExecuteRequest): Promise<ExecuteResult>;
  /**
   * Day 15: the same checks as `execute` (permission, autonomy, limits, the action's own check), for
   * a change the caller makes itself instead of queueing the action's job now, e.g. rescheduling a
   * task that needs approval (the scheduled-task registry). `allowed`: the caller goes on and logs
   * it. Otherwise the pending approval is created exactly as `execute` does (inbox, notifications,
   * expiry), and approving it queues the action's job. A refusal is logged and thrown.
   */
  authorize(request: ExecuteRequest, options?: AuthorizeOptions): Promise<AuthorizeResult>;
  /**
   * Week 6 (D40): may this post or blog go out without an approval of its own, because its plan was approved? Ask right
   * before it is published or scheduled; `covered` also takes one of the plan's places for it (asking again for the
   * same item takes no second one). Not covered: the item needs its own approval, `reason` says why.
   */
  isCoveredByApprovedPlan(
    ctx: ExecutionContext,
    plan: PlanRef,
    item: PlanItem,
    options?: PlanCoverageOptions,
  ): Promise<PlanCoverage>;
}

export interface AuthorizeOptions {
  /**
   * Runs in the transaction that creates the pending approval, e.g. to mark the task it is for.
   * Throwing rolls the approval back (nothing is requested or notified).
   */
  onApprovalRequested?: (tx: TenantTransaction, approvalId: string) => Promise<void>;
}

export interface GatewayOptions {
  actions: ActionRegistry;
  /** `database.platform`: the policy table (D39). */
  platform: PolicySource;
  /** The consent filter; the real one on the current business's contacts unless a test swaps it. */
  consent?: ConsentFilter;
  now?: () => Date;
}

/** Writes `action.refused` (outside any failed transaction) and returns the error to throw. */
export async function logRefusal(
  type: string,
  refused: GatewayRefusal,
  reason: string | null | undefined,
  extra: Record<string, string> = {},
): Promise<Error> {
  const ctx = getContext();
  const given = reason?.trim().slice(0, 1000) ?? '';
  // The log requires a reason for every AI entry; a refused AI action without one says so.
  const logged = given !== '' ? given : ctx.actorType === 'ai' ? 'No reason was given.' : null;
  await recordActivity('action.refused', null, logged, {
    actionType: type.slice(0, 100),
    refusal: refused.refusal,
    ...extra,
  });
  return refused.error;
}

/** Validates the input against the action's schema. */
export function parseActionInput(action: ActionDefinition, input: unknown): unknown {
  const parsed = action.input.safeParse(input);
  if (!parsed.success) {
    throw refusal(
      'invalid_input',
      new ValidationError('The action input is invalid.', {
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: ['input', ...issue.path.map(String)],
            code: issue.code,
            message: issue.message,
          })),
        },
      }),
    );
  }
  return parsed.data;
}

export interface Checked {
  /** The input to go on with: for an action that messages contacts, only the allowed ones. */
  input: unknown;
  recipients?: RecipientCounts;
  /** What an action on ads does. */
  ad?: AdAction;
}

/** The counts of a segment's snapshot, when somebody on it may still be messaged. */
async function snapshotCounts(
  snapshotId: string,
  channel: ConsentChannel,
): Promise<RecipientCounts> {
  const ctx = getContext();
  const snapshot = await segments.getSnapshot(ctx, snapshotId);
  if (snapshot.channel !== channel) {
    throw new Error(`The snapshot is for ${snapshot.channel}, the action sends on ${channel}.`);
  }
  let { excluded } = snapshot;
  for await (const batch of segments.snapshotRecipients(ctx, snapshotId)) {
    if (batch.contactIds.length > 0) {
      return { allowed: snapshot.recipients, excluded: totalExcluded(snapshot.excluded) };
    }
    excluded = addExclusions(excluded, batch.excluded);
  }
  throw refusal(
    'consent',
    new ConflictError('None of these contacts may be messaged on this channel.', {
      details: {
        reason: 'no_eligible_recipients',
        excluded: totalExcluded(excluded),
        excludedByReason: excluded,
      },
    }),
  );
}

/**
 * Consent, the action's own check, then the monthly ad spend limit; throws a refusal. An action that messages contacts goes on
 * with the allowed contacts only; nobody allowed → 409 `no_eligible_recipients` with the counts per
 * reason (no contact IDs).
 */
export async function runChecks(
  action: ActionDefinition,
  parsed: unknown,
  consent: ConsentFilter,
  now: Date,
): Promise<Checked> {
  let checked: Checked = { input: parsed };
  if (action.recipients !== undefined) {
    const eligibility = await consent.filterEligible(
      action.recipients.contactIds(parsed),
      action.recipients.channel(parsed),
    );
    if (eligibility.allowed.length === 0) {
      throw refusal(
        'consent',
        new ConflictError('None of these contacts may be messaged on this channel.', {
          details: {
            reason: 'no_eligible_recipients',
            excluded: eligibility.excluded.length,
            excludedByReason: exclusionCounts(eligibility),
          },
        }),
      );
    }
    checked = {
      input: action.recipients.withContactIds(parsed, eligibility.allowed),
      recipients: { allowed: eligibility.allowed.length, excluded: eligibility.excluded.length },
    };
  }
  if (action.recipientSnapshot !== undefined) {
    checked = {
      input: parsed,
      recipients: await snapshotCounts(
        action.recipientSnapshot.snapshotId(parsed),
        action.recipientSnapshot.channel(parsed),
      ),
    };
  }
  let ad: AdAction | undefined;
  try {
    await action.check(checked.input);
    ad = await action.adAction(checked.input);
  } catch (error) {
    // A check that ran a guardrail itself (day 19) keeps that guardrail's refusal.
    if (error instanceof GatewayRefusal) throw error;
    throw refusal('check_failed', error instanceof Error ? error : new Error(String(error)));
  }
  if (ad === undefined) return checked;
  await assertWithinMonthlyLimit(ad, now);
  return { ...checked, ad };
}

/** Activity metadata for the counts: `recipientsAllowed`, `recipientsExcluded`. */
export function recipientMetadata(recipients: RecipientCounts | undefined): ActivityMetadata {
  return recipients === undefined
    ? {}
    : { recipientsAllowed: recipients.allowed, recipientsExcluded: recipients.excluded };
}

/** The Approvals inbox line for the counts. */
export function withRecipientDetail(
  description: ApprovalDescription,
  recipients: RecipientCounts | undefined,
): ApprovalDescription {
  if (recipients === undefined) return description;
  const value =
    recipients.excluded === 0
      ? `${String(recipients.allowed)} contacts`
      : `${String(recipients.allowed)} contacts (${String(recipients.excluded)} left out: no consent or no address)`;
  return { ...description, details: [...description.details, { label: 'Will be sent to', value }] };
}

/**
 * The summary of an action that must be confirmed, with its version: a hash of the action, its input and all that is
 * shown. So a confirmation holds only for exactly what the person saw.
 */
async function summaryToConfirm(action: ActionDefinition, input: unknown) {
  const summary = await action.confirmation(input);
  if (summary === undefined) return undefined;
  const version = createHash('sha256')
    .update(JSON.stringify([action.type, input, summary]))
    .digest('hex')
    .slice(0, 32);
  return { version, summary };
}

export function createGateway(options: GatewayOptions): Gateway {
  const consent = options.consent ?? contactConsent;
  const now = options.now ?? (() => new Date());

  async function decide(request: ExecuteRequest) {
    const action = options.actions.get(request.type);
    if (action === undefined) {
      throw refusal(
        'unknown_action',
        new ValidationError('Unknown action type.', { details: { reason: 'unknown_action' } }),
      );
    }
    const reason = aiReason(request.reason);
    if (
      getContext().actorType === 'ai' &&
      (await isStoppedByOwner(options.platform, { action: action.type }))
    ) {
      throw refusal('ai_paused_by_owner', aiPausedByOwnerError());
    }
    const policy = await policyOf(options.platform, action);
    await assertMayRequest(action, policy);
    const parsed = parseActionInput(action, request.input);
    // Consent first: the limits (people reached) and the approval see only the allowed contacts.
    const { input, recipients, ad } = await runChecks(action, parsed, consent, now());
    const routed = await route(action, policy, input, ad, recipients?.allowed);
    let confirmed: string | undefined;
    if (routed.kind === 'run' && routed.selfApproved) {
      const current = await summaryToConfirm(action, input);
      if (
        current !== undefined &&
        (request.confirm !== true || request.summaryVersion !== current.version)
      ) {
        // A question, not a refusal: nothing is logged.
        throw new ConflictError('Check the summary, then confirm it.', {
          details: {
            reason: 'confirmation_required',
            summary: { version: current.version, ...current.summary },
          },
        });
      }
      confirmed = current?.version;
    }
    return { action, input, reason, routed, recipients, ad, confirmed };
  }

  async function queueNow(
    action: ActionDefinition,
    input: unknown,
    reason: string | null,
    selfApproved: boolean,
    autopilot: boolean,
    recipients: RecipientCounts | undefined,
    ad: AdAction | undefined,
    confirmed: string | undefined,
  ): Promise<ExecuteResult> {
    const ctx = getContext();
    return ctx.db.$transaction(async (tx) => {
      if (ad !== undefined) await holdMonthlyLimit(tx, ad, now());
      const { jobId } = await enqueueInTransaction(
        tx,
        action.job,
        action.toJobPayload(input, {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        }),
      );
      await action.inTransaction(tx, input, jobId, {
        approvalId: null,
        selfApproved,
        autopilot,
        reason,
      });
      await recordActivity(
        'action.queued',
        { type: 'job', id: jobId },
        reason,
        {
          actionType: action.type,
          selfApproved,
          ...(autopilot ? { autopilot } : {}),
          ...(confirmed === undefined ? {} : { confirmed: true, summaryVersion: confirmed }),
          ...recipientMetadata(recipients),
        },
        tx,
      );
      return {
        outcome: 'queued' as const,
        jobId,
        selfApproved,
        ...(recipients === undefined ? {} : { recipients }),
      };
    });
  }

  async function requestApproval(
    action: ActionDefinition,
    input: unknown,
    reason: string | null,
    recipients: RecipientCounts | undefined,
    onApprovalRequested?: AuthorizeOptions['onApprovalRequested'],
  ): Promise<ExecuteResult> {
    const ctx = getContext();
    const businessId = ctx.requireBusinessId();
    const hours =
      (await readSetting(APPROVAL_EXPIRY_SETTING, approvalExpiryHoursSchema)) ??
      action.expiresInHours;
    const expiresAt = new Date(now().getTime() + hours * 60 * 60 * 1000);
    const description = withRecipientDetail(await action.describe(input), recipients);
    // Stored as plain JSON: exactly what approve validates again and queues.
    const payload = JSON.parse(JSON.stringify(input)) as unknown;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new Error(`Action ${action.type}: input must be a JSON object.`);
    }
    return ctx.db.$transaction(async (tx) => {
      const approval = await tx.approval.create({
        data: {
          businessId,
          actionType: action.type,
          title: description.title.slice(0, 200),
          summary: description.summary.slice(0, 1000),
          details: description.details,
          payload: payload as ActivityMetadata,
          requestedByType: ctx.actorType,
          requestedByUserId: ctx.userId ?? null,
          reason,
          expiresAt,
          correlationId: ctx.correlationId,
        },
        select: { id: true },
      });
      await action.onApprovalRequested(tx, input, { approvalId: approval.id, reason });
      await onApprovalRequested?.(tx, approval.id);
      await recordActivity(
        'approval.requested',
        { type: 'approval', id: approval.id },
        reason,
        {
          actionType: action.type,
          expiresAt: expiresAt.toISOString(),
          ...recipientMetadata(recipients),
        },
        tx,
      );
      await notifyRoles(
        APPROVER_ROLES,
        {
          type: requestedType(action.type),
          title: 'Approval needed',
          body: description.title,
          path: `/approvals?approvalId=${approval.id}`,
          entity: { type: 'approval', id: approval.id },
        },
        tx,
      );
      const base = {
        businessId,
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
      };
      await enqueueInTransaction(
        tx,
        approvalExpireJob,
        { ...base, approvalId: approval.id },
        { runAt: expiresAt },
      );
      await enqueueInTransaction(tx, emailAlertJob, {
        ...base,
        alert: 'approvals_pending',
        entityId: approval.id,
      });
      return {
        outcome: 'pending_approval' as const,
        approvalId: approval.id,
        ...(recipients === undefined ? {} : { recipients }),
      };
    });
  }

  async function loggingRefusals<T>(request: ExecuteRequest, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof GatewayRefusal) {
        throw await logRefusal(request.type, error, request.reason);
      }
      throw error;
    }
  }

  return {
    isCoveredByApprovedPlan: (ctx, plan, item, coverage) =>
      isCoveredByApprovedPlan(options.platform, ctx, plan, item, coverage),

    async execute(request) {
      if (options.actions.get(request.type)?.authorizeOnly === true) {
        // Requested only through `authorize` by the module that owns it (day 15): as unknown here.
        throw await logRefusal(
          request.type,
          refusal(
            'unknown_action',
            new ValidationError('Unknown action type.', { details: { reason: 'unknown_action' } }),
          ),
          request.reason,
        );
      }
      return loggingRefusals(request, async () => {
        const { action, input, reason, routed, recipients, ad, confirmed } = await decide(request);
        return routed.kind === 'run'
          ? queueNow(
              action,
              input,
              reason,
              routed.selfApproved,
              routed.autopilot,
              recipients,
              ad,
              confirmed,
            )
          : requestApproval(action, input, reason, recipients);
      });
    },

    async authorize(request, authorizeOptions = {}) {
      const { action, input, reason, routed, recipients } = await loggingRefusals(request, () =>
        decide(request),
      );
      if (routed.kind === 'run') {
        return {
          outcome: 'allowed',
          selfApproved: routed.selfApproved,
          autopilot: routed.autopilot,
        };
      }
      const requested = await requestApproval(
        action,
        input,
        reason,
        recipients,
        authorizeOptions.onApprovalRequested,
      );
      if (requested.outcome !== 'pending_approval') throw new Error('Expected a pending approval.');
      return { outcome: 'pending_approval', approvalId: requested.approvalId };
    },
  };
}
