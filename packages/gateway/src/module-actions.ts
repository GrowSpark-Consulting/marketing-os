/**
 * The actions of the coming modules (V1 plan 9.7; Week 6, D40): broadcasts, posts, plans and automations. The gateway knows
 * them already: who may, what waits, what is checked again on approve. A module connects by giving the facts to decide on
 * (`ActionModule`) and by attaching its handler to the job (`defineJob(moduleActionJobs['whatsapp.broadcast'], …)`), as the
 * website module does (website-actions.ts). Until then its actions answer 503, so nothing is queued that nobody handles.
 *
 * What was asked for is a `version` of the module's record. A record that changed since is refused (409 `draft_changed`),
 * and an approval that waited for it is closed.
 */
import {
  AUTOMATION_ACTIVATE_ACTION,
  AUTOMATION_AI_EDIT_ACTION,
  automationInputSchema,
  BLOG_PLAN_APPROVE_ACTION,
  broadcastInputSchema,
  EMAIL_BROADCAST_ACTION,
  planApproveInputSchema,
  postLiveChangeInputSchema,
  SOCIAL_LIVE_CHANGE_ACTION,
  SOCIAL_PLAN_APPROVE_ACTION,
  WHATSAPP_BROADCAST_ACTION,
  type AutomationInput,
  type BroadcastInput,
  type BroadcastSummary,
  type ConsentChannel,
  type ModuleActionType,
  type PlanApproveInput,
  type PlanKind,
  type PostLiveChangeInput,
} from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  NotFoundError,
  ServiceUnavailableError,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';
import {
  defineAction,
  type ActionDefinition,
  type ActionLimits,
  type Allowed,
  type Money,
} from './actions.js';
import { moneyText } from './ad-spend.js';
import { recordApprovedPlan } from './approved-plans.js';
import { draftChangedConflict } from './meta/campaign-store.js';
import { segments } from './segments/audience.js';

/** What the gateway and the person who decides need to know about a record of the module. */
export interface ActionFacts {
  /** The record's version now; it goes up with every change. */
  version: number;
  /** For the inbox: “Send the broadcast “Diwali offer””. No message text, no contacts. */
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  /** Null: it can be done now. Else what is missing, in a sentence for the person who asked (409 `not_ready`). */
  notReadyReason: string | null;
  /** What it will cost the business, estimated; null: nothing. The approver sees it, and it counts for the Autopilot limit. */
  cost?: Money | null;
}

/** A broadcast's facts: the module must say what sending costs and when it goes out. The person confirms both (D40). */
export interface BroadcastFacts extends ActionFacts {
  /**
   * The estimated cost of sending to everybody on the snapshot, in minor units with its currency. Null only when sending
   * costs nothing; when it cannot be estimated now, set `notReadyReason`: the AI's spend limit is compared with it.
   * The same broadcast must give the same number, or the person is asked to confirm again.
   */
  cost: Money | null;
  /** Null: right away. */
  sendAt: Date | null;
}

/** Called in the current business's context. */
export interface ActionModule<I, F extends ActionFacts = ActionFacts> {
  /** Null: this business has no such record (404). For a broadcast: also when `snapshotId` is not the one of it. */
  facts(input: I): Promise<F | null>;
  /** In the transaction that creates the approval. */
  onApprovalRequested?(
    tx: TenantTransaction,
    input: I,
    approval: { approvalId: string; reason: string | null },
  ): Promise<void>;
  /**
   * In the transaction that queues the job, at the click or on approve. Throwing undoes it: mark the record here, where
   * its `version` is still the one of the input.
   */
  onQueued?(tx: TenantTransaction, input: I, jobId: string, allowed: Allowed): Promise<void>;
}

export interface ActionModules {
  [WHATSAPP_BROADCAST_ACTION]?: ActionModule<BroadcastInput, BroadcastFacts>;
  [EMAIL_BROADCAST_ACTION]?: ActionModule<BroadcastInput, BroadcastFacts>;
  [SOCIAL_LIVE_CHANGE_ACTION]?: ActionModule<PostLiveChangeInput>;
  [SOCIAL_PLAN_APPROVE_ACTION]?: ActionModule<PlanApproveInput>;
  [BLOG_PLAN_APPROVE_ACTION]?: ActionModule<PlanApproveInput>;
  [AUTOMATION_ACTIVATE_ACTION]?: ActionModule<AutomationInput>;
  [AUTOMATION_AI_EDIT_ACTION]?: ActionModule<AutomationInput>;
}

const approvalId = z.uuid().optional();
const version = z.int().positive();
const broadcastJob = (name: ModuleActionType) =>
  jobType({
    name,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({
      broadcastId: z.uuid(),
      version,
      snapshotId: z.uuid(),
      approvalId,
    }),
  });
const planJob = (name: ModuleActionType) =>
  jobType({
    name,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({
      planId: z.uuid(),
      version,
      startsOn: z.iso.date(),
      endsOn: z.iso.date(),
      maxItems: z.int().positive(),
      approvalId,
    }),
  });
const automationJob = (name: ModuleActionType) =>
  jobType({
    name,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({ automationId: z.uuid(), version, approvalId }),
  });

/** One job per action, with the action's name and input. */
export const moduleActionJobs = {
  [WHATSAPP_BROADCAST_ACTION]: broadcastJob(WHATSAPP_BROADCAST_ACTION),
  [EMAIL_BROADCAST_ACTION]: broadcastJob(EMAIL_BROADCAST_ACTION),
  [SOCIAL_LIVE_CHANGE_ACTION]: jobType({
    name: SOCIAL_LIVE_CHANGE_ACTION,
    queue: 'default',
    actor: 'system',
    schema: jobPayloadBaseSchema.extend({ postId: z.uuid(), version, approvalId }),
  }),
  [SOCIAL_PLAN_APPROVE_ACTION]: planJob(SOCIAL_PLAN_APPROVE_ACTION),
  [BLOG_PLAN_APPROVE_ACTION]: planJob(BLOG_PLAN_APPROVE_ACTION),
  [AUTOMATION_ACTIVATE_ACTION]: automationJob(AUTOMATION_ACTIVATE_ACTION),
  [AUTOMATION_AI_EDIT_ACTION]: automationJob(AUTOMATION_AI_EDIT_ACTION),
} as const;

/** The parts that are the same for every module. */
function common<I extends { version: number }, F extends ActionFacts>(
  name: string,
  type: ModuleActionType,
  module: ActionModule<I, F> | undefined,
  limits: ActionLimits,
) {
  const connected = () => {
    if (module === undefined) throw new ServiceUnavailableError(`${name} are not available yet.`);
    return module;
  };
  async function facts(input: I): Promise<F> {
    const found = await connected().facts(input);
    if (found === null) throw new NotFoundError();
    return found;
  }
  return {
    facts,
    type,
    permission: 'drafts.write' as const,
    needsApproval: true,
    limits: async (input: I): Promise<ActionLimits> => {
      const { cost } = await facts(input);
      return cost === null || cost === undefined ? limits : { ...limits, spend: cost };
    },
    check: async (input: I) => {
      const now = await facts(input);
      if (now.version !== input.version) {
        throw draftChangedConflict('This changed since you opened it. Look at it again first.');
      }
      if (now.notReadyReason !== null) {
        throw new ConflictError(now.notReadyReason, { details: { reason: 'not_ready' } });
      }
    },
    describe: async (input: I) => {
      const { title, summary, details, cost } = await facts(input);
      return {
        title,
        summary,
        details: [
          ...details,
          ...(cost === null || cost === undefined
            ? []
            : [{ label: 'Estimated cost', value: moneyText(cost) }]),
        ],
      };
    },
    onApprovalRequested: async (
      tx: TenantTransaction,
      input: I,
      approval: { approvalId: string; reason: string | null },
    ) => connected().onApprovalRequested?.(tx, input, approval),
    inTransaction: async (tx: TenantTransaction, input: I, jobId: string, allowed: Allowed) =>
      connected().onQueued?.(tx, input, jobId, allowed),
  };
}

export function moduleActions(modules: ActionModules = {}): ActionDefinition[] {
  const broadcast = (
    type: typeof WHATSAPP_BROADCAST_ACTION | typeof EMAIL_BROADCAST_ACTION,
    channel: ConsentChannel,
  ) => {
    const { facts, ...shared } = common('Broadcasts', type, modules[type], {});
    return defineAction({
      ...shared,
      input: broadcastInputSchema,
      job: moduleActionJobs[type],
      toJobPayload: (input, base) => ({ ...base, ...input }),
      recipientSnapshot: { snapshotId: (input) => input.snapshotId, channel: () => channel },
      // An Owner or Admin sees whom it reaches, what it costs and when it goes out before it is queued.
      confirmation: async (input): Promise<Omit<BroadcastSummary, 'version'>> => {
        const { cost, sendAt } = await facts(input);
        const snapshot = await segments.getSnapshot(getContext(), input.snapshotId);
        return {
          action: type,
          segmentName: snapshot.segmentName,
          recipients: snapshot.recipients,
          channel,
          estimatedCost:
            cost === null ? null : { amountMinor: cost.amountMinor, currency: cost.currency },
          sendAt: sendAt?.toISOString() ?? null,
        };
      },
    });
  };
  const plan = (
    type: typeof SOCIAL_PLAN_APPROVE_ACTION | typeof BLOG_PLAN_APPROVE_ACTION,
    kind: PlanKind,
  ) => {
    const shared = common('Plans', type, modules[type], {});
    return defineAction({
      ...shared,
      input: planApproveInputSchema,
      job: moduleActionJobs[type],
      toJobPayload: (input, base) => ({ ...base, ...input }),
      // A person approves what the AI planned, also on Autopilot.
      alwaysAsk: () => getContext().actorType !== 'user',
      describe: async (input) => {
        const { details, ...rest } = await shared.describe(input);
        return {
          ...rest,
          details: [
            ...details,
            { label: 'From', value: input.startsOn },
            { label: 'To', value: input.endsOn },
            { label: 'Items at most', value: String(input.maxItems) },
          ],
        };
      },
      inTransaction: async (tx, input, jobId, allowed) => {
        await recordApprovedPlan(getContext(), tx, kind, input, allowed);
        await shared.inTransaction(tx, input, jobId, allowed);
      },
    });
  };
  const automation = (type: typeof AUTOMATION_ACTIVATE_ACTION | typeof AUTOMATION_AI_EDIT_ACTION) =>
    defineAction({
      ...common('Automations', type, modules[type], { changesLive: true }),
      input: automationInputSchema,
      job: moduleActionJobs[type],
      toJobPayload: (input, base) => ({ ...base, ...input }),
    });

  return [
    broadcast(WHATSAPP_BROADCAST_ACTION, 'whatsapp'),
    broadcast(EMAIL_BROADCAST_ACTION, 'email'),
    defineAction({
      ...common('Posts', SOCIAL_LIVE_CHANGE_ACTION, modules[SOCIAL_LIVE_CHANGE_ACTION], {
        changesLive: true,
      }),
      input: postLiveChangeInputSchema,
      job: moduleActionJobs[SOCIAL_LIVE_CHANGE_ACTION],
      toJobPayload: (input, base) => ({ ...base, ...input }),
    }),
    plan(SOCIAL_PLAN_APPROVE_ACTION, 'social_content'),
    plan(BLOG_PLAN_APPROVE_ACTION, 'blog_topics'),
    automation(AUTOMATION_ACTIVATE_ACTION),
    automation(AUTOMATION_AI_EDIT_ACTION),
  ];
}
