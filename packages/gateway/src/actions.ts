/**
 * The action registry (Week 1 plan day 6): every action type declares its permission, its approval
 * rule and its job. The gateway (gateway.ts) and the approvals service (approvals.ts) only run
 * actions found here.
 *
 * - `permission`: what the actor's role needs (for the AI: the role of the member it acts for).
 * - `needsApproval`: an approval-class action (it sends, publishes, spends or changes something
 *   live). Drafts are not approval-class.
 * - `input`: the Zod schema of the action's input. The validated input is what an approval stores
 *   and what is queued on approve, re-validated then.
 * - `job` and `toJobPayload`: the job that does the work. Payloads hold IDs and small settings only
 *   (CLAUDE.md rule 8).
 * - `describe`: the title, summary and detail lines the Approvals inbox shows. No secrets, tokens or
 *   message text.
 * - `adAction` (day 18): what an action on ads does (ad account, budget, change), so the gateway can
 *   apply the spend guardrails (ad-guardrails.ts, D27). Required for every `meta.*` action: one that
 *   forgets it cannot be defined.
 * - `limits`: what the business's Autopilot limits are compared with (spend, people reached, live
 *   change).
 * - `check`: an extra check that may refuse (throws an AppError), run on request and again on
 *   approve, e.g. the AI allowance.
 * - `inTransaction`: runs in the transaction that queues the job, right after it is queued (day 9):
 *   rows that must exist exactly when the job does, e.g. the Write with AI lock. Throwing (e.g. a
 *   409) rolls the job back too. Day 19: it is told how the action was allowed (`Allowed`).
 * - `onApprovalRequested` (day 19): the same for an action that has to wait: runs in the transaction that
 *   creates the approval, e.g. to mark the campaign that waits for it.
 * - `alwaysAsk` (day 23, D33): an approval-class action that waits in the inbox whoever asks and whatever the
 *   autonomy level, e.g. a website the AI wants to publish.
 * - `confirmation` (day 29, D33): an Owner or Admin who runs the action at once must first have seen what it does:
 *   the gateway answers 409 `confirmation_required` with this summary until the request confirms its version.
 * - `expiresInHours`: how long an approval waits (default 72; business setting
 *   `approvals.expiry_hours` overrides).
 * - `authorizeOnly` (day 15): requested only through `gateway.authorize` by the module that owns it
 *   (e.g. `scheduled_task.change`, the registry's reschedule or run now that needs approval);
 *   `gateway.execute` (POST …/actions) treats it as unknown. Approving it works as for any action.
 * - `recipients` (day 11): an action that messages contacts names its channel and contact IDs. The
 *   gateway keeps only those who may be messaged (consent.ts) and goes on with them; it refuses
 *   (409 `no_eligible_recipients`) only when nobody is left. The same filter runs again on approve,
 *   and the job checks again right before sending.
 * - `recipientSnapshot` (week 5, D35): an action that messages a segment names its snapshot instead (`segments.snapshot`).
 *   The approval shows the snapshot's count and it counts for the Autopilot limits; refused (409
 *   `no_eligible_recipients`) when nobody on the list may be messaged, also on approve. The job sends to
 *   `segments.snapshotRecipients`, which leaves out who withdrew consent since.
 */
import type { ConsentChannel, Permission } from '@marketing-os/contracts';
import type { TenantTransaction } from '@marketing-os/db';
import type { JobPayloadBase, JobPayloadSchema, JobType } from '@marketing-os/queue';
import type { z } from 'zod';
import type { AdAction } from './ad-guardrails.js';

export const DEFAULT_APPROVAL_EXPIRY_HOURS = 72;

/** Money in minor units with its currency (CLAUDE.md rule 16). */
export interface Money {
  amountMinor: number;
  currency: string;
}

export interface ActionLimits {
  spend?: Money;
  peopleReached?: number;
  changesLive?: boolean;
}

export interface ApprovalDescription {
  title: string;
  summary: string;
  details: { label: string; value: string }[];
}

/** The contacts an action messages, and how to put the filtered list back into its input. */
export interface RecipientSpec<I> {
  channel(input: I): ConsentChannel;
  contactIds(input: I): readonly string[];
  /** The same input with only these contacts (the allowed ones, in order). */
  withContactIds(input: I, contactIds: string[]): I;
}

/** The stored list of an action that messages a segment. */
export interface RecipientSnapshotSpec<I> {
  snapshotId(input: I): string;
  /** Must be the snapshot's own channel: its consent was checked for that one. */
  channel(input: I): ConsentChannel;
}

/** What every job payload of an action gets: the base fields and, after approval, its ID. */
export interface ActionJobBase extends JobPayloadBase {
  approvalId?: string;
}

/** How an action came to run (day 19), for `inTransaction`. */
export type Allowed =
  /** Approved in the inbox; the member of the current context decided. */
  | { approvalId: string }
  /** Run at once, and why it was asked for. */
  | { approvalId: null; selfApproved: boolean; autopilot: boolean; reason: string | null };

export interface ActionSpec<I, S extends JobPayloadSchema> {
  type: string;
  permission: Permission;
  needsApproval: boolean;
  alwaysAsk?(input: I): boolean | Promise<boolean>;
  /** Everything a person must see before they confirm. `version` is added by the gateway. */
  confirmation?(input: I): Promise<Record<string, unknown>>;
  input: z.ZodType<I>;
  job: JobType<S>;
  toJobPayload(input: I, base: ActionJobBase): z.input<S>;
  describe(input: I): ApprovalDescription | Promise<ApprovalDescription>;
  /** `ad`: what `adAction` answered, for an action on ads. */
  limits?(input: I, ad: AdAction | undefined): ActionLimits | Promise<ActionLimits>;
  /** Undefined: this request does nothing to ads (only for an action that is not `meta.*`). */
  adAction?(input: I): Promise<AdAction | undefined>;
  check?(input: I): Promise<void>;
  inTransaction?(tx: TenantTransaction, input: I, jobId: string, allowed: Allowed): Promise<void>;
  onApprovalRequested?(
    tx: TenantTransaction,
    input: I,
    approval: { approvalId: string; reason: string | null },
  ): Promise<void>;
  expiresInHours?: number;
  recipients?: RecipientSpec<I>;
  recipientSnapshot?: RecipientSnapshotSpec<I>;
  authorizeOnly?: boolean;
}

/** An action with its types erased, as the registry holds it. */
export interface ActionDefinition {
  readonly type: string;
  readonly permission: Permission;
  readonly needsApproval: boolean;
  readonly input: z.ZodType;
  readonly job: JobType;
  readonly expiresInHours: number;
  alwaysAsk(input: unknown): Promise<boolean>;
  /** Undefined: this action needs no confirmation. */
  confirmation(input: unknown): Promise<Record<string, unknown> | undefined>;
  toJobPayload(input: unknown, base: ActionJobBase): JobPayloadBase;
  describe(input: unknown): Promise<ApprovalDescription>;
  limits(input: unknown, ad?: AdAction): Promise<ActionLimits | undefined>;
  adAction(input: unknown): Promise<AdAction | undefined>;
  check(input: unknown): Promise<void>;
  inTransaction(
    tx: TenantTransaction,
    input: unknown,
    jobId: string,
    allowed: Allowed,
  ): Promise<void>;
  onApprovalRequested(
    tx: TenantTransaction,
    input: unknown,
    approval: { approvalId: string; reason: string | null },
  ): Promise<void>;
  readonly recipients: RecipientSpec<unknown> | undefined;
  readonly recipientSnapshot: RecipientSnapshotSpec<unknown> | undefined;
  readonly authorizeOnly: boolean;
}

/** Actions on an ad platform: they must tell the gateway what they do to ads. */
const AD_ACTION_TYPE = /^meta\./;

const ACTION_TYPE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

export function defineAction<I, S extends JobPayloadSchema>(
  spec: ActionSpec<I, S>,
): ActionDefinition {
  if (!ACTION_TYPE.test(spec.type)) {
    throw new Error(`Action type "${spec.type}" must be lower-case and dotted.`);
  }
  if (AD_ACTION_TYPE.test(spec.type) && spec.adAction === undefined) {
    throw new Error(`Action ${spec.type}: declare adAction, for the ad spend guardrails.`);
  }
  if (spec.alwaysAsk !== undefined && !spec.needsApproval) {
    throw new Error(`Action ${spec.type}: alwaysAsk is for an action with needsApproval.`);
  }
  if (spec.confirmation !== undefined && !spec.needsApproval) {
    throw new Error(`Action ${spec.type}: confirmation is for an action with needsApproval.`);
  }
  const hours = spec.expiresInHours ?? DEFAULT_APPROVAL_EXPIRY_HOURS;
  const { recipients, recipientSnapshot } = spec;
  if (recipients !== undefined && recipientSnapshot !== undefined) {
    throw new Error(`Action ${spec.type}: declare recipients or recipientSnapshot, not both.`);
  }
  if (!Number.isInteger(hours) || hours < 1) {
    throw new Error(`Action ${spec.type}: expiresInHours must be a positive integer.`);
  }
  // The registry hands each method only input that `spec.input` produced, so the casts hold.
  return Object.freeze({
    type: spec.type,
    permission: spec.permission,
    needsApproval: spec.needsApproval,
    input: spec.input,
    job: spec.job,
    expiresInHours: hours,
    authorizeOnly: spec.authorizeOnly ?? false,
    alwaysAsk: async (input: unknown) => (await spec.alwaysAsk?.(input as I)) ?? false,
    confirmation: async (input: unknown) => spec.confirmation?.(input as I),
    toJobPayload: (input: unknown, base: ActionJobBase) =>
      spec.toJobPayload(input as I, base) as JobPayloadBase,
    describe: async (input: unknown) => spec.describe(input as I),
    limits: async (input: unknown, ad?: AdAction) => spec.limits?.(input as I, ad),
    adAction: async (input: unknown) => spec.adAction?.(input as I),
    check: async (input: unknown) => {
      await spec.check?.(input as I);
    },
    inTransaction: async (
      tx: TenantTransaction,
      input: unknown,
      jobId: string,
      allowed: Allowed,
    ) => {
      await spec.inTransaction?.(tx, input as I, jobId, allowed);
    },
    onApprovalRequested: async (
      tx: TenantTransaction,
      input: unknown,
      approval: { approvalId: string; reason: string | null },
    ) => {
      await spec.onApprovalRequested?.(tx, input as I, approval);
    },
    recipientSnapshot:
      recipientSnapshot === undefined
        ? undefined
        : {
            snapshotId: (input: unknown) => recipientSnapshot.snapshotId(input as I),
            channel: (input: unknown) => recipientSnapshot.channel(input as I),
          },
    recipients:
      recipients === undefined
        ? undefined
        : {
            channel: (input: unknown) => recipients.channel(input as I),
            contactIds: (input: unknown) => recipients.contactIds(input as I),
            withContactIds: (input: unknown, ids: string[]) =>
              recipients.withContactIds(input as I, ids),
          },
  });
}

export interface ActionRegistry {
  get(type: string): ActionDefinition | undefined;
  types(): string[];
}

export function createActionRegistry(definitions: readonly ActionDefinition[]): ActionRegistry {
  const byType = new Map<string, ActionDefinition>();
  for (const definition of definitions) {
    if (byType.has(definition.type)) {
      throw new Error(`Action type "${definition.type}" is registered twice.`);
    }
    byType.set(definition.type, definition);
  }
  return {
    get: (type) => byType.get(type),
    types: () => [...byType.keys()],
  };
}
