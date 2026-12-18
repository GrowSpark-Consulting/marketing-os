/**
 * The action gateway (Week 1 plan day 6; CLAUDE.md rule 21; V1 plan 9.7): the one path every
 * important action takes from week 2.
 *
 *   const result = await gateway.execute({ type: 'test.broadcast', input: { recipients: 40 }, reason });
 *
 * In this order (policy.ts):
 * 1. Permission: may this actor's role do this action? An AI action without a reason is refused.
 * 2. Autonomy level and 3. limits: run now, or ask for approval.
 * 4. Consent: a hook that allows everything until contacts arrive in week 2.
 * 5. Needs approval → a pending approval, Owners and Admins notified (in-app, and an optional email
 *    that only links to the inbox), its expiry scheduled. Otherwise → the job, through the outbox.
 * 6. The result is logged: `approval.requested`, `action.queued`, or `action.refused`.
 *
 * Steps 5 and 6 happen in one transaction with the data they belong to, so a rolled-back request
 * leaves no approval, job or log entry behind; a refusal is logged on its own and then thrown.
 */
import {
  getContext,
  recordActivity,
  ValidationError,
  type ActivityMetadata,
} from '@marketing-os/core';
import { enqueueInTransaction } from '@marketing-os/queue';
import type { ActionDefinition, ActionRegistry } from './actions.js';
import { approvalExpireJob } from './jobs/approval-expire.js';
import { emailAlertJob } from './jobs/email-alert.js';
import { APPROVER_ROLES, notifyRoles } from './notifications.js';
import {
  aiReason,
  allowAllConsent,
  assertMayRequest,
  GatewayRefusal,
  refusal,
  route,
  type ConsentCheck,
} from './policy.js';
import { APPROVAL_EXPIRY_SETTING, approvalExpiryHoursSchema, readSetting } from './settings.js';

export interface ExecuteRequest {
  type: string;
  input: unknown;
  /** Why. Required for the AI (CLAUDE.md rule 18); optional for members. */
  reason?: string | null;
}

export type ExecuteResult =
  | { outcome: 'queued'; jobId: string; selfApproved: boolean }
  | { outcome: 'pending_approval'; approvalId: string };

export interface Gateway {
  execute(request: ExecuteRequest): Promise<ExecuteResult>;
}

export interface GatewayOptions {
  actions: ActionRegistry;
  consent?: ConsentCheck;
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

/** Runs the consent hook and the action's own check; throws a refusal. */
export async function runChecks(
  action: ActionDefinition,
  input: unknown,
  consent: ConsentCheck,
): Promise<void> {
  const consentRefusal = await consent(action, input);
  if (consentRefusal !== null) {
    throw refusal(
      'consent',
      new ValidationError('This action is not allowed for these people.', {
        details: { reason: consentRefusal },
      }),
    );
  }
  try {
    await action.check(input);
  } catch (error) {
    throw refusal('check_failed', error instanceof Error ? error : new Error(String(error)));
  }
}

export function createGateway(options: GatewayOptions): Gateway {
  const consent = options.consent ?? allowAllConsent;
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
    await assertMayRequest(action);
    const input = parseActionInput(action, request.input);
    const routed = await route(action, input);
    await runChecks(action, input, consent);
    return { action, input, reason, routed };
  }

  async function queueNow(
    action: ActionDefinition,
    input: unknown,
    reason: string | null,
    selfApproved: boolean,
    autopilot: boolean,
  ): Promise<ExecuteResult> {
    const ctx = getContext();
    return ctx.db.$transaction(async (tx) => {
      const { jobId } = await enqueueInTransaction(
        tx,
        action.job,
        action.toJobPayload(input, {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        }),
      );
      await action.inTransaction(tx, input, jobId);
      await recordActivity(
        'action.queued',
        { type: 'job', id: jobId },
        reason,
        { actionType: action.type, selfApproved, ...(autopilot ? { autopilot } : {}) },
        tx,
      );
      return { outcome: 'queued' as const, jobId, selfApproved };
    });
  }

  async function requestApproval(
    action: ActionDefinition,
    input: unknown,
    reason: string | null,
  ): Promise<ExecuteResult> {
    const ctx = getContext();
    const businessId = ctx.requireBusinessId();
    const hours =
      (await readSetting(APPROVAL_EXPIRY_SETTING, approvalExpiryHoursSchema)) ??
      action.expiresInHours;
    const expiresAt = new Date(now().getTime() + hours * 60 * 60 * 1000);
    const description = action.describe(input);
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
      await recordActivity(
        'approval.requested',
        { type: 'approval', id: approval.id },
        reason,
        { actionType: action.type, expiresAt: expiresAt.toISOString() },
        tx,
      );
      await notifyRoles(
        APPROVER_ROLES,
        {
          type: 'approval.requested',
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
      return { outcome: 'pending_approval' as const, approvalId: approval.id };
    });
  }

  return {
    async execute(request) {
      let decided;
      try {
        decided = await decide(request);
      } catch (error) {
        if (error instanceof GatewayRefusal) {
          throw await logRefusal(request.type, error, request.reason);
        }
        throw error;
      }
      const { action, input, reason, routed } = decided;
      return routed.kind === 'run'
        ? queueNow(action, input, reason, routed.selfApproved, routed.autopilot)
        : requestApproval(action, input, reason);
    },
  };
}
