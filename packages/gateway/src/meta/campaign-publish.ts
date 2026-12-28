/**
 * Publishing a campaign (Week 3 plan day 19 and its decision "a publish that fails halfway"; V1 plan 3.1
 * steps 5 and 6, 9.7; D29). Runs in the worker only.
 *
 *   images → campaign → ad set → creative → ad      everything made paused
 *   → the last checks                               limit, checklist, ad account, payment, AI pause
 *   → a start still to come: a scheduled task, which does the last checks again
 *   → ad, ad set, campaign switched on              the campaign last: until then nothing can run
 *
 * What keeps it safe to stop anywhere and go on:
 * - The campaign names the one job that may work on it (`job_id`), and that job holds it with a lease it
 *   renews before every call. A job that lost it stops at the next step.
 * - Meta's ID is saved before the next step starts; a step whose ID is saved is skipped.
 * - `create_started_at` is saved before Meta is asked to make something. Found set without an ID, the
 *   result is not known: we look for our mark in the names first, and only make it when it is not there.
 * - Both switches (publish-switch.ts) are read before every step.
 * - A stop is saved with its step and our words for it, logged, and told to whoever asked.
 */
import { randomUUID } from 'node:crypto';
import type { CampaignPublishStep, CampaignStatus } from '@marketing-os/contracts';
import {
  checkAdAccount,
  createPausedObject,
  deleteObject,
  findByReference,
  MetaApiError,
  readAdAccount,
  readObjectStatus,
  readSavedAudienceTargeting,
  setAdSetStart,
  setObjectStatus,
  type AdObjectParent,
} from '@marketing-os/connector-meta';
import {
  AppError,
  ConflictError,
  getContext,
  recordActivity,
  type Logger,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { enqueueInTransaction, scheduleTask } from '@marketing-os/queue';
import { assertWithinMonthlyLimit } from '../ad-guardrails.js';
import { APPROVER_ROLES, notifyRoles, notifyUsers } from '../notifications.js';
import { GatewayRefusal } from '../refusal.js';
import type { AdImages } from './ad-images.js';
import { EMPTY_AD_STEP, sendableImages } from './ad-rules.js';
import type { CampaignDrafts, LaunchPlan } from './campaign-drafts.js';
import {
  checklistProblem,
  deleteProblem,
  isRetryable,
  problemOf,
  PROBLEMS,
  spendProblem,
  type Problem,
} from './campaign-problems.js';
import { EDGE, fieldsFor, OBJECT_STEPS, referenceOf, type ObjectStep } from './campaign-spec.js';
import {
  campaignAdAction,
  deliveryOf,
  loadCampaign,
  partsOf,
  reopenDraft,
  STOPPED,
  type CampaignRow,
} from './campaign-store.js';
import type { MetaConnections } from './connections.js';
import { metaCallError } from './errors.js';
import { metaCampaignDeleteJob, metaCampaignPublishJob, metaCampaignStartJob } from './jobs.js';
import { blockingItems } from './launch-checklist.js';
import { readAdMedia } from './media-read.js';
import type { PublishSwitch } from './publish-switch.js';

/** How long a job holds the campaign without a sign of life. Longer than any one call to Meta. */
export const CAMPAIGN_LEASE_MS = 2 * 60 * 1000;
/** Sending the images is many calls. */
const IMAGES_LEASE_MS = 10 * 60 * 1000;
/** After an unknown result: this long until Meta's lists surely show what was made. */
export const SETTLE_MS = 20 * 1000;
/** Images another job is sending: looked at again this often, this many times. */
const IMAGE_WAIT_MS = 5 * 1000;
const IMAGE_LOOKS = 12;

export interface CampaignPublisherOptions {
  connections: Pick<MetaConnections, 'withMeta'>;
  drafts: Pick<CampaignDrafts, 'launchPlan'>;
  images: AdImages;
  switchedOn: PublishSwitch;
  /** The global AI pause: a campaign the AI asked for is not switched on meanwhile. */
  aiPaused: () => Promise<boolean>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export interface CampaignRun {
  /** The job the campaign names; for a second look, the job it is for. */
  jobId: string;
  willRetry: (error: unknown) => boolean;
  logger: Logger;
}

/** The campaign's status after the run; `not_current`: another job has it, or nothing was left to do. */
export interface CampaignRunResult {
  outcome: CampaignStatus | 'not_current' | 'held';
}

export interface CampaignPublisher {
  publish(run: CampaignRun): Promise<CampaignRunResult>;
  /** The scheduled start. Throws when the campaign was not switched on, so its task shows `failed`. */
  start(
    run: CampaignRun & { campaignId: string; scheduledTaskId: string },
  ): Promise<CampaignRunResult>;
  remove(run: CampaignRun): Promise<CampaignRunResult>;
}

/** Another job took over: this one leaves everything as it is. */
class Superseded extends Error {}

/** A decision to stop here, as opposed to an error. */
class Stop extends Error {
  constructor(
    readonly status: (typeof STOPPED)[number],
    readonly problem: Problem,
  ) {
    super(problem.code);
  }
}

/** The campaign as this run holds it. */
interface Hold {
  id: string;
  jobId: string;
  token: string;
  /** Where a stop is noted. */
  step: CampaignPublishStep;
}

type CampaignData = Parameters<TenantTransaction['campaign']['updateMany']>[0]['data'];

/** Meta may or may not have done it. */
const resultUnknown = (error: unknown) =>
  error instanceof MetaApiError ? error.kind === 'unavailable' : !(error instanceof AppError);

export function createCampaignPublisher(options: CampaignPublisherOptions): CampaignPublisher {
  const now = options.now ?? (() => new Date());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms)));
  const { withMeta } = options.connections;
  const db = () => getContext().db;
  const from = (ms: number) => new Date(now().getTime() + ms);

  // ---- Holding the campaign ------------------------------------------------------------------------------

  /** Renews the lease and writes `data`; throws when another job has the campaign now. */
  async function keep(
    hold: Hold,
    data: CampaignData = {},
    tx: Pick<TenantTransaction, 'campaign'> = db(),
    leaseMs = CAMPAIGN_LEASE_MS,
  ): Promise<void> {
    const kept = await tx.campaign.updateMany({
      where: { id: hold.id, jobId: hold.jobId, leaseToken: hold.token },
      data: { leaseUntil: from(leaseMs), ...data },
    });
    if (kept.count !== 1) throw new Superseded();
  }
  const letGo = { leaseToken: null, leaseUntil: null };

  /** Before every step that makes or switches on something. */
  async function guard(hold: Hold): Promise<void> {
    await keep(hold);
    if (!(await options.switchedOn())) throw new Stop('publishing_off', PROBLEMS.switchedOff);
  }

  async function current(hold: Hold): Promise<CampaignRow> {
    const row = await loadCampaign(hold.id);
    if (row === null) throw new Superseded();
    return row;
  }

  /** Takes the campaign that names this job. Held by another run of the same job: a second look later. */
  async function take(
    jobId: string,
    statuses: readonly CampaignStatus[],
    /** The publish or the delete job: both carry the same. */
    again: typeof metaCampaignPublishJob,
  ): Promise<Hold | CampaignRunResult> {
    const ctx = getContext();
    const row = await ctx.db.campaign.findFirst({
      where: { jobId, status: { in: [...statuses] } },
      select: { id: true, leaseUntil: true },
    });
    if (row === null) return { outcome: 'not_current' };
    const token = randomUUID();
    const at = now();
    const taken = await ctx.db.campaign.updateMany({
      where: { id: row.id, jobId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: at } }] },
      data: { leaseToken: token, leaseUntil: from(CAMPAIGN_LEASE_MS) },
    });
    if (taken.count === 1) return { id: row.id, jobId, token, step: 'images' };
    await enqueueInTransaction(
      ctx.db,
      again,
      {
        businessId: ctx.requireBusinessId(),
        correlationId: ctx.correlationId,
        ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
        forJobId: jobId,
      },
      { runAt: new Date((row.leaseUntil ?? at).getTime() + 5000) },
    );
    return { outcome: 'held' };
  }

  // ---- Stopping ------------------------------------------------------------------------------------------

  async function tellRequester(
    tx: TenantTransaction,
    row: CampaignRow,
    notification: { type: string; title: string; body: string },
  ): Promise<void> {
    const full = {
      ...notification,
      path: `/ads/campaigns/${row.id}`,
      entity: { type: 'campaign', id: row.id },
    };
    // The AI and the system ask for someone: that member, else the people who look after the business.
    if (row.requestedByUserId === null) await notifyRoles(APPROVER_ROLES, full, tx);
    else await notifyUsers([row.requestedByUserId], full, tx);
  }

  /** Saves where and why it stopped, once, and lets go of the campaign. */
  async function stop(
    hold: Hold,
    status: (typeof STOPPED)[number],
    problem: Problem,
    error: unknown,
  ): Promise<void> {
    const row = await current(hold);
    let { nextStep } = problem;
    const pausedAgain = hold.step === 'activate' ? await pauseAgain(row) : null;
    if (pausedAgain === false) {
      nextStep = `Check in Ads Manager that the campaign is off. ${nextStep}`;
    }
    await db().$transaction(async (tx) => {
      await keep(
        hold,
        {
          status,
          failedStep: hold.step,
          problemCode: problem.code,
          problemMessage: problem.message.slice(0, 1000),
          problemNextStep: nextStep.slice(0, 500),
          ...(pausedAgain === true ? { metaState: 'paused' } : {}),
          ...letGo,
        },
        tx,
      );
      const info = error instanceof MetaApiError ? error.info : null;
      await recordActivity(
        'campaign.publish_stopped',
        { type: 'campaign', id: hold.id },
        null,
        {
          status,
          step: hold.step,
          problem: problem.code,
          ...(info === null
            ? {}
            : { metaCode: info.code, metaSubcode: info.subcode, metaTraceId: info.fbtraceId }),
        },
        tx,
      );
      await tellRequester(tx, row, {
        type: 'campaign.needs_attention',
        title: `Your campaign is not running yet: ${row.name}`,
        body: `${problem.message} ${nextStep}`,
      });
    });
  }

  /**
   * The campaign is switched on last, so with its ad set still paused it cannot be running. After that,
   * Meta may have switched it on without telling us: it is paused again to be sure. Null: no need.
   */
  async function pauseAgain(row: CampaignRow): Promise<boolean | null> {
    if (partsOf(row).adSet.metaState !== 'active' || row.metaCampaignId === null) return null;
    const id = row.metaCampaignId;
    return withMeta((token, client) =>
      setObjectStatus(client, token, row.adAccountExternalId, id, 'PAUSED'),
    ).then(
      () => true,
      () => false,
    );
  }

  /** Runs the work; an error worth another try goes back to the queue, everything else is a stop. */
  async function working(
    hold: Hold,
    run: CampaignRun,
    work: () => Promise<CampaignStatus>,
    describe: (problem: Problem) => Problem = (problem) => problem,
  ): Promise<CampaignRunResult> {
    try {
      return { outcome: await work() };
    } catch (error) {
      if (error instanceof Superseded) return { outcome: 'not_current' };
      try {
        if (error instanceof Stop) {
          await stop(hold, error.status, error.problem, error);
          return { outcome: error.status };
        }
        const outward = metaCallError(error);
        if (isRetryable(error) && run.willRetry(outward)) {
          await keep(hold, letGo);
          throw outward;
        }
        const problem = describe(problemOf(error));
        run.logger.warn(
          { campaignId: hold.id, step: hold.step, problem: problem.code },
          'campaign publish stopped',
        );
        await stop(hold, 'failed', problem, error);
        // A fault of ours must reach the error reporter.
        if (problem.code === 'internal') throw error;
        return { outcome: 'failed' };
      } catch (second) {
        if (second instanceof Superseded) return { outcome: 'not_current' };
        throw second;
      }
    }
  }

  /** The monthly limit (D27) as it is now, which the checklist would only name as "not ready". */
  async function checkSpend(row: CampaignRow, status: (typeof STOPPED)[number]): Promise<void> {
    const at = now();
    try {
      await assertWithinMonthlyLimit(campaignAdAction(row, at), at);
    } catch (error) {
      if (!(error instanceof GatewayRefusal)) throw error;
      throw new Stop(status, spendProblem(error.error.message));
    }
  }

  // ---- Making it, paused ---------------------------------------------------------------------------------

  /** Every image at Meta, by asset ID. Waits for images another job is sending. */
  async function sendImages(
    hold: Hold,
    run: CampaignRun,
    row: CampaignRow,
    plan: LaunchPlan,
  ): Promise<Map<string, string>> {
    const ad = plan.steps.ad?.data ?? EMPTY_AD_STEP;
    const ids = [...new Set(ad.cards.map((card) => card.mediaId))];
    for (let look = 0; ; look += 1) {
      const images = await db().metaAdImage.findMany({
        where: { adAccountExternalId: row.adAccountExternalId, mediaAssetId: { in: ids } },
        select: { mediaAssetId: true, status: true, imageHash: true },
      });
      const hashes = new Map(
        images.flatMap((i): [string, string][] =>
          i.status === 'sent' && i.imageHash !== null ? [[i.mediaAssetId, i.imageHash]] : [],
        ),
      );
      if (hashes.size === ids.length) return hashes;
      if (images.some((i) => i.status === 'refused')) {
        throw new Stop('failed', PROBLEMS.imageRefused);
      }
      const missing = ids.filter((id) => !hashes.has(id));
      const sendable = sendableImages(ad, await readAdMedia(missing));
      if (missing.some((id) => !sendable.includes(id))) {
        throw new Stop('failed', PROBLEMS.imageMissing);
      }
      if (look >= IMAGE_LOOKS) throw metaStillBusy();
      await guard(hold);
      await keep(hold, { status: 'waiting_for_images' }, db(), IMAGES_LEASE_MS);
      const known = new Set(images.map((i) => i.mediaAssetId));
      await db().metaAdImage.createMany({
        data: missing
          .filter((id) => !known.has(id))
          .map((mediaAssetId) => ({
            businessId: getContext().requireBusinessId(),
            adAccountExternalId: row.adAccountExternalId,
            mediaAssetId,
          })),
        skipDuplicates: true,
      });
      const { sent, refused } = await options.images.sendForDraft({
        draftId: row.draftId,
        jobId: run.jobId,
        logger: run.logger,
      });
      if (sent + refused === 0) await sleep(IMAGE_WAIT_MS);
    }
  }

  /** The three things kept of each object at Meta, whichever table it is in. */
  function objectOf(row: CampaignRow, step: ObjectStep) {
    const { adSet, creative, ad } = partsOf(row);
    switch (step) {
      case 'campaign':
        return { rowId: row.id, metaId: row.metaCampaignId, startedAt: row.createStartedAt };
      case 'ad_set':
        return { rowId: adSet.id, metaId: adSet.metaAdSetId, startedAt: adSet.createStartedAt };
      case 'creative':
        return {
          rowId: creative.id,
          metaId: creative.metaCreativeId,
          startedAt: creative.createStartedAt,
        };
      case 'ad':
        return { rowId: ad.id, metaId: ad.metaAdId, startedAt: ad.createStartedAt };
    }
  }

  type ObjectChange = {
    metaId?: string;
    metaState?: 'paused' | 'active' | 'deleted';
    createStartedAt?: Date | null;
    metaStartsAt?: Date | null;
  };
  async function saveObject(
    tx: TenantTransaction,
    row: CampaignRow,
    step: ObjectStep,
    { metaId, metaStartsAt, ...data }: ObjectChange,
  ): Promise<void> {
    const where = { id: objectOf(row, step).rowId };
    const id = <K extends string>(key: K) =>
      (metaId === undefined ? {} : { [key]: metaId }) as Partial<Record<K, string>>;
    switch (step) {
      case 'campaign':
        await tx.campaign.update({ where, data: { ...data, ...id('metaCampaignId') } });
        return;
      case 'ad_set':
        await tx.adSet.update({
          where,
          data: {
            ...data,
            ...id('metaAdSetId'),
            ...(metaStartsAt === undefined ? {} : { metaStartsAt }),
          },
        });
        return;
      case 'creative':
        await tx.adCreative.update({ where, data: { ...data, ...id('metaCreativeId') } });
        return;
      case 'ad':
        await tx.ad.update({ where, data: { ...data, ...id('metaAdId') } });
    }
  }
  const change = (hold: Hold, row: CampaignRow, step: ObjectStep, data: ObjectChange) =>
    db().$transaction(async (tx) => {
      await keep(hold, {}, tx);
      await saveObject(tx, row, step, data);
    });

  function parentOf(row: CampaignRow, step: ObjectStep): AdObjectParent {
    const { adSet } = partsOf(row);
    const above = step === 'ad_set' ? row.metaCampaignId : step === 'ad' ? adSet.metaAdSetId : null;
    return above === null ? { adAccount: true } : { objectId: above };
  }

  /** What a create whose result we never got made; null: nothing. */
  async function lookFor(
    hold: Hold,
    row: CampaignRow,
    step: ObjectStep,
    startedAt: Date,
  ): Promise<string | null> {
    const waited = now().getTime() - startedAt.getTime();
    if (waited < SETTLE_MS) await sleep(SETTLE_MS - Math.max(0, waited));
    await keep(hold);
    return withMeta((token, client) =>
      findByReference(
        client,
        token,
        row.adAccountExternalId,
        EDGE[step],
        parentOf(row, step),
        referenceOf(objectOf(row, step).rowId),
      ),
    );
  }

  async function make(
    hold: Hold,
    step: ObjectStep,
    fields: (row: CampaignRow) => Record<string, unknown>,
  ): Promise<void> {
    hold.step = step;
    const row = await current(hold);
    const { metaId, startedAt } = objectOf(row, step);
    if (metaId !== null) return;
    await guard(hold);
    const made = async (id: string, found: boolean) => {
      await db().$transaction(async (tx) => {
        await keep(hold, { publishStep: step }, tx);
        await saveObject(tx, row, step, {
          metaId: id,
          metaState: 'paused',
          ...(step === 'ad_set' ? { metaStartsAt: row.startsAt } : {}),
        });
        await recordActivity(
          'campaign.step_created',
          { type: 'campaign', id: row.id },
          null,
          { step, metaObjectId: id, found },
          tx,
        );
      });
    };
    if (startedAt !== null) {
      const id = await lookFor(hold, row, step, startedAt);
      if (id !== null) {
        await made(id, true);
        return;
      }
      await guard(hold);
    }
    const wanted = fields(row);
    await change(hold, row, step, { createStartedAt: now() });
    let id: string;
    try {
      id = await withMeta((token, client) =>
        createPausedObject(client, token, row.adAccountExternalId, EDGE[step], wanted),
      );
    } catch (error) {
      // Refused: nothing was made, so the next try need not look for it.
      if (!resultUnknown(error)) await change(hold, row, step, { createStartedAt: null });
      throw error;
    }
    await made(id, false);
  }

  async function build(hold: Hold, run: CampaignRun): Promise<void> {
    const row = await current(hold);
    if (OBJECT_STEPS.every((step) => objectOf(row, step).metaId !== null)) return;
    hold.step = OBJECT_STEPS.find((step) => objectOf(row, step).metaId === null) ?? 'campaign';
    if (row.publishStep === null) hold.step = 'images';
    await guard(hold);
    await checkSpend(row, 'failed');
    const plan = await options.drafts.launchPlan(row.draftId, {
      openPage: false,
      startsAt: row.startsAt,
    });
    const failing = blockingItems(plan.checklist.items);
    if (failing.length > 0) throw new Stop('failed', checklistProblem(failing));
    const creativeMade = objectOf(row, 'creative').metaId !== null;
    const imageHashes = creativeMade ? new Map() : await sendImages(hold, run, row, plan);
    await keep(hold, {
      status: 'publishing',
      ...(row.publishStep === null ? { publishStep: 'images' } : {}),
    });
    const audienceId = plan.adSet.savedAudience?.id ?? null;
    if (objectOf(row, 'ad_set').metaId === null)
      hold.step = row.metaCampaignId === null ? 'campaign' : 'ad_set';
    const savedAudienceTargeting =
      audienceId === null || objectOf(row, 'ad_set').metaId !== null
        ? null
        : await withMeta((token, client) =>
            readSavedAudienceTargeting(client, token, row.adAccountExternalId, audienceId),
          );
    for (const step of OBJECT_STEPS) {
      await make(hold, step, (latest) =>
        fieldsFor(step, {
          row: latest,
          steps: plan.steps,
          adSet: plan.adSet,
          ad: plan.steps.ad?.data ?? EMPTY_AD_STEP,
          pageExternalId: plan.pageExternalId,
          pixelExternalId: plan.pixelExternalId,
          leadFormExternalId: plan.leadFormExternalId,
          imageHashes,
          savedAudienceTargeting,
          now: now(),
        }),
      );
    }
  }

  // ---- Switching it on -----------------------------------------------------------------------------------

  /** Everything that has to be true at the moment the campaign is switched on (or its start is planned). */
  async function lastChecks(row: CampaignRow, startsLater: boolean): Promise<void> {
    const at = now();
    if (row.approvedAt === null) throw new Error(`Campaign ${row.id} was never approved.`);
    if (row.endsAt !== null && row.endsAt <= at) throw new Stop('blocked', PROBLEMS.endPassed);
    await checkSpend(row, 'blocked');
    const plan = await options.drafts.launchPlan(row.draftId, {
      openPage: true,
      startsAt: row.startsAt,
    });
    const failing = blockingItems(plan.checklist.items);
    if (failing.length > 0) throw new Stop('blocked', checklistProblem(failing));
    const account = checkAdAccount(
      await withMeta((token, client) => readAdAccount(client, token, row.adAccountExternalId)),
    );
    if (account.cannotRunReason !== null && account.cannotRunReason !== 'no_payment_method') {
      throw new Stop('blocked', {
        code: 'ad_account_cannot_run',
        message: account.metaReasonText ?? 'Facebook does not let this ad account run ads.',
        nextStep: `${account.nextStep ?? 'Check the ad account in Ads Manager.'} Then retry.`,
      });
    }
    if (account.hasPaymentMethod === false) {
      throw new Stop('needs_payment_method', PROBLEMS.noPaymentMethod);
    }
    if (!startsLater && row.requestedByType === 'ai' && (await options.aiPaused())) {
      throw new Stop('blocked', PROBLEMS.aiPaused);
    }
  }

  /** Complete and paused until its start: the start is a task in the registry (Module 6). */
  async function planStart(hold: Hold, row: CampaignRow, startsAt: Date): Promise<CampaignStatus> {
    const ctx = getContext();
    await ctx.db.$transaction(async (tx) => {
      const { taskId } = await scheduleTask(
        tx,
        metaCampaignStartJob,
        {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          ...(row.requestedByUserId === null ? {} : { userId: row.requestedByUserId }),
          campaignId: row.id,
        },
        {
          runAt: startsAt,
          module: 'meta_ads',
          title: `Start campaign: ${row.name}`.slice(0, 200),
          ...(row.approvalId === null ? {} : { approvalId: row.approvalId }),
        },
      );
      await keep(hold, { status: 'scheduled', scheduledTaskId: taskId, ...letGo }, tx);
      await recordActivity(
        'campaign.scheduled',
        { type: 'campaign', id: row.id },
        null,
        { startsAt: startsAt.toISOString(), scheduledTaskId: taskId },
        tx,
      );
    });
    return 'scheduled';
  }

  async function activate(hold: Hold, atStart: boolean): Promise<CampaignStatus> {
    hold.step = 'activate';
    let row = await current(hold);
    // Already on, and we stopped before writing the rest down: only that is left.
    if (row.metaState !== 'active') {
      await guard(hold);
      const startsLater = !atStart && row.startsAt !== null && row.startsAt > now();
      await lastChecks(row, startsLater);
      if (startsLater && row.startsAt !== null) return planStart(hold, row, row.startsAt);
      const { adSet } = partsOf(row);
      const adSetId = adSet.metaAdSetId;
      if (adSetId !== null && adSet.metaStartsAt !== null && adSet.metaStartsAt > now()) {
        // Started earlier than Meta was told.
        await guard(hold);
        const start = now();
        const account = row.adAccountExternalId;
        await withMeta((token, client) => setAdSetStart(client, token, account, adSetId, start));
        await change(hold, row, 'ad_set', { metaStartsAt: start });
      }
      for (const step of ['ad', 'ad_set', 'campaign'] as const) {
        row = await current(hold);
        const { metaId } = objectOf(row, step);
        const { adSet: set, ad } = partsOf(row);
        const state = { ad: ad.metaState, ad_set: set.metaState, campaign: row.metaState }[step];
        if (metaId === null) throw new Error(`Campaign ${row.id} is not complete.`);
        if (state === 'active') continue;
        await guard(hold);
        const account = row.adAccountExternalId;
        await withMeta((token, client) =>
          setObjectStatus(client, token, account, metaId, 'ACTIVE'),
        );
        await change(hold, row, step, { metaState: 'active' });
      }
      row = await current(hold);
    }
    await finish(hold, row);
    return 'active';
  }

  async function finish(hold: Hold, row: CampaignRow): Promise<void> {
    const { ad } = partsOf(row);
    const { metaAdId } = ad;
    // Only a look at Meta's review: the campaign is on, whatever comes of it.
    const status =
      metaAdId === null
        ? null
        : await withMeta((token, client) =>
            readObjectStatus(client, token, row.adAccountExternalId, metaAdId),
          ).then(
            (answer) => answer.effectiveStatus,
            () => null,
          );
    const at = now();
    const delivery = status === null ? null : deliveryOf(status);
    await db().$transaction(async (tx) => {
      await keep(
        hold,
        {
          status: 'active',
          publishStep: 'activate',
          activatedAt: at,
          ...(status === null
            ? {}
            : { deliveryStatus: status.slice(0, 40), deliveryCheckedAt: at }),
          ...letGo,
        },
        tx,
      );
      await recordActivity(
        'campaign.activated',
        { type: 'campaign', id: row.id },
        row.reason,
        {
          ...(row.approvalId === null ? {} : { approvalId: row.approvalId }),
          approvedByUserId: row.approvedByUserId,
          delivery,
        },
        tx,
      );
      await tellRequester(tx, row, {
        type: 'campaign.live',
        title: `Your campaign is switched on: ${row.name}`,
        body:
          delivery === 'running'
            ? 'Facebook is showing the ad.'
            : 'Facebook reviews the ad first, usually within a day. Then it starts.',
      });
    });
  }

  // ---- The three jobs ------------------------------------------------------------------------------------

  return {
    async publish(run) {
      const hold = await take(
        run.jobId,
        ['publishing', 'waiting_for_images'],
        metaCampaignPublishJob,
      );
      if ('outcome' in hold) return hold;
      return working(hold, run, async () => {
        await build(hold, run);
        return activate(hold, false);
      });
    },

    async start(run) {
      const { campaignId, scheduledTaskId } = run;
      const token = randomUUID();
      // A run of this job that disappeared may still hold it: its lease is waited out.
      const held = await db().campaign.findFirst({
        where: { id: campaignId, status: 'publishing', jobId: run.jobId },
        select: { leaseUntil: true },
      });
      const left = (held?.leaseUntil?.getTime() ?? 0) - now().getTime();
      if (left > 0) await sleep(left + 1000);
      const at = now();
      const free = { OR: [{ leaseUntil: null }, { leaseUntil: { lt: at } }] };
      const taken = await db().campaign.updateMany({
        where: {
          id: campaignId,
          scheduledTaskId,
          AND: [
            free,
            {
              OR: [
                // Waiting for its start, or stopped at an earlier try of this same task.
                { status: 'scheduled' },
                { status: { in: [...STOPPED] }, publishStep: 'ad' },
                // This job again, after a pause or a crash.
                { status: 'publishing', jobId: run.jobId },
              ],
            },
          ],
        },
        data: {
          status: 'publishing',
          jobId: run.jobId,
          leaseToken: token,
          leaseUntil: from(CAMPAIGN_LEASE_MS),
          failedStep: null,
          problemCode: null,
          problemMessage: null,
          problemNextStep: null,
        },
      });
      // Deleted, switched on already, or tried again from the campaign itself.
      if (taken.count !== 1) return { outcome: 'not_current' };
      const hold: Hold = { id: campaignId, jobId: run.jobId, token, step: 'activate' };
      const result = await working(hold, run, () => activate(hold, true));
      if (result.outcome !== 'active' && result.outcome !== 'not_current') {
        throw new ConflictError('The campaign was not switched on.', {
          details: { reason: 'campaign_state', status: result.outcome },
        });
      }
      return result;
    },

    async remove(run) {
      const hold = await take(run.jobId, ['deleting'], metaCampaignDeleteJob);
      if ('outcome' in hold) return hold;
      const before = await current(hold);
      hold.step = before.publishStep ?? 'images';
      return working(
        hold,
        run,
        async () => {
          let deleted = 0;
          // The campaign first: with it go its ad set and ad. A create we never heard back from may have
          // made one, so it is looked for as well.
          for (const step of ['campaign', 'creative'] as const) {
            const row = await current(hold);
            const { metaId, startedAt } = objectOf(row, step);
            const state = step === 'campaign' ? row.metaState : partsOf(row).creative.metaState;
            if (state === 'deleted') continue;
            const id =
              metaId ?? (startedAt === null ? null : await lookFor(hold, row, step, startedAt));
            if (id === null) continue;
            await keep(hold);
            try {
              await withMeta((token, client) =>
                deleteObject(client, token, row.adAccountExternalId, id),
              );
            } catch (error) {
              // A creative alone shows nothing and costs nothing: Meta keeping it stops nobody.
              if (step === 'campaign' || resultUnknown(error)) throw error;
              run.logger.warn(
                { campaignId: row.id },
                'meta kept the creative of a deleted campaign',
              );
              continue;
            }
            deleted += 1;
            await change(hold, row, step, { metaId: id, metaState: 'deleted' });
          }
          const row = await current(hold);
          await db().$transaction(async (tx) => {
            for (const step of ['ad_set', 'ad'] as const) {
              if (objectOf(row, step).metaId === null) continue;
              await saveObject(tx, row, step, { metaState: 'deleted' });
              deleted += 1;
            }
            await keep(hold, { status: 'deleted', ...letGo }, tx);
            await reopenDraft(tx, row.draftId);
            await recordActivity(
              'campaign.deleted',
              { type: 'campaign', id: row.id },
              null,
              { draftId: row.draftId, deleted },
              tx,
            );
          });
          return 'deleted';
        },
        deleteProblem,
      );
    },
  };
}

const metaStillBusy = () =>
  metaCallError(
    new MetaApiError({
      kind: 'unavailable',
      httpStatus: null,
      code: null,
      subcode: null,
      fbtraceId: null,
      tokenProblem: null,
      retryAfterSeconds: null,
    }),
  );
