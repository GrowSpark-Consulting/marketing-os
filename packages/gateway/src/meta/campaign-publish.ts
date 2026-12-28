/**
 * Publishing a campaign (Week 3 plan day 19 and its decision "a publish that fails halfway"; V1 plan 3.1
 * steps 5 and 6, 9.7; D29). Runs in the worker only.
 *
 *   images, video → campaign → ad set → creative → ad      everything made paused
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
 * - Images are waited for. A video can take an hour: the job ends, and the video's own task (ad-videos.ts)
 *   starts the campaign again when Meta has prepared it (day 22, D32).
 * - A stop is saved with its step and our words for it, logged, and told to whoever asked.
 */
import { randomUUID } from 'node:crypto';
import type { CampaignPublishStep, CampaignStatus } from '@marketing-os/contracts';
import {
  createPausedObject,
  deleteObject,
  findByReference,
  MetaApiError,
  readObjectStatus,
  readSavedAudienceTargeting,
  setAdSetStart,
  setObjectStatus,
  type AdObjectParent,
} from '@marketing-os/connector-meta';
import { AppError, ConflictError, getContext, recordActivity } from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { scheduleTask } from '@marketing-os/queue';
import { APPROVER_ROLES, notifyRoles, notifyUsers } from '../notifications.js';
import type { AdImages } from './ad-images.js';
import {
  EMPTY_AD_STEP,
  imageIdsOf,
  sendableImages,
  videoProblem,
  type StoredAdData,
} from './ad-rules.js';
import { ensureAdVideo, findAdVideo, type AdVideos } from './ad-videos.js';
import type { CampaignDrafts, LaunchPlan } from './campaign-drafts.js';
import {
  CAMPAIGN_LEASE_MS,
  createHolds,
  letGo,
  Superseded,
  type CampaignRun,
  type Hold as CampaignHold,
} from './campaign-hold.js';
import { checkSpend, publishChecks, Stop } from './campaign-last-checks.js';
import {
  checklistProblem,
  deleteProblem,
  isRetryable,
  problemOf,
  PROBLEMS,
  videoFailedProblem,
  type Problem,
} from './campaign-problems.js';
import {
  EDGE,
  fieldsFor,
  OBJECT_STEPS,
  referenceOf,
  type ObjectStep,
  type SpecInput,
} from './campaign-spec.js';
import {
  deliveryOf,
  NO_CHANGE,
  NO_HOLD,
  onHold,
  partsOf,
  reopenDraft,
  STOPPED,
  type CampaignRow,
} from './campaign-store.js';
import { ensureCampaignSync } from './campaign-sync-tasks.js';
import type { MetaConnections } from './connections.js';
import { metaCallError } from './errors.js';
import { metaCampaignDeleteJob, metaCampaignPublishJob, metaCampaignStartJob } from './jobs.js';
import { blockingItems } from './launch-checklist.js';
import { readAdMedia } from './media-read.js';
import { assertNotOnHold } from './pause-hold.js';
import type { PublishSwitch } from './publish-switch.js';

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
  videos: Pick<AdVideos, 'thumbnailHash'>;
  switchedOn: PublishSwitch;
  /** The global AI pause: a campaign the AI asked for is not switched on meanwhile. */
  aiPaused: () => Promise<boolean>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** The campaign's status after the run; `not_current`: another job has it, or nothing was left to do. */
export interface CampaignRunResult {
  outcome: CampaignStatus | 'not_current' | 'held';
}

export type { CampaignRun };

export interface CampaignPublisher {
  publish(run: CampaignRun): Promise<CampaignRunResult>;
  /** The scheduled start. Throws when the campaign was not switched on, so its task shows `failed`. */
  start(
    run: CampaignRun & { campaignId: string; scheduledTaskId: string },
  ): Promise<CampaignRunResult>;
  remove(run: CampaignRun): Promise<CampaignRunResult>;
}

interface Hold extends CampaignHold {
  /** Where a stop is noted. */
  step: CampaignPublishStep;
}

/** Its video is not ready: the campaign waits without a job. */
class WaitsForVideo extends Error {}

/** The files of the ad as Meta knows them. */
type AdFiles = Pick<SpecInput, 'imageHashes' | 'video'>;

/** Meta may or may not have done it. */
const resultUnknown = (error: unknown) =>
  error instanceof MetaApiError ? error.kind === 'unavailable' : !(error instanceof AppError);

export function createCampaignPublisher(options: CampaignPublisherOptions): CampaignPublisher {
  const now = options.now ?? (() => new Date());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms)));
  const { withMeta } = options.connections;
  const db = () => getContext().db;
  const lastChecks = { ...options, now };
  const from = (ms: number) => new Date(now().getTime() + ms);
  const { keep, take, current } = createHolds(now);

  // ---- Holding the campaign ------------------------------------------------------------------------------

  /** Before every step that makes or switches on something. */
  async function guard(hold: Hold): Promise<void> {
    await keep(hold);
    if (!(await options.switchedOn())) throw new Stop('publishing_off', PROBLEMS.switchedOff);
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
    const paused = hold.step === 'activate' ? await pauseAgain(row) : null;
    if (paused !== null && !paused.includes('campaign')) {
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
          ...letGo,
        },
        tx,
      );
      if (paused !== null) {
        for (const step of paused) await saveObject(tx, row, step, { metaState: 'paused' });
        // Perhaps on, perhaps not: until we know, it counts as on and cannot be deleted here.
        if (!paused.includes('campaign'))
          await saveObject(tx, row, 'campaign', { metaState: 'active' });
      }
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
   * Switches off again what this publish may have switched on, the campaign first. The campaign is switched
   * on last, so with its ad set still paused it cannot be running; after that, Meta may have switched it on
   * without telling us. Returns what is surely paused now; null: nothing was on.
   */
  async function pauseAgain(row: CampaignRow): Promise<ObjectStep[] | null> {
    const { adSet, ad } = partsOf(row);
    const campaignMayBeOn = adSet.metaState === 'active' || row.metaState === 'active';
    const on: [ObjectStep, string | null][] = [
      ['campaign', campaignMayBeOn ? row.metaCampaignId : null],
      ['ad_set', adSet.metaState === 'active' ? adSet.metaAdSetId : null],
      ['ad', ad.metaState === 'active' ? ad.metaAdId : null],
    ];
    // The ad alone is on: nothing can run, and the campaign was never touched.
    const paused: ObjectStep[] = campaignMayBeOn ? [] : ['campaign'];
    let any = false;
    for (const [step, id] of on) {
      if (id === null) continue;
      any = true;
      const done = await withMeta((token, client) =>
        setObjectStatus(client, token, row.adAccountExternalId, id, 'PAUSED'),
      ).then(
        () => true,
        () => false,
      );
      if (done) paused.push(step);
    }
    return any ? paused : null;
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
      if (error instanceof WaitsForVideo) return { outcome: 'waiting_for_images' };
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

  // ---- Making it, paused ---------------------------------------------------------------------------------

  /** Every image at Meta, by asset ID. Waits for images another job is sending. */
  async function sendImages(
    hold: Hold,
    run: CampaignRun,
    row: CampaignRow,
    plan: LaunchPlan,
  ): Promise<Map<string, string>> {
    const ad = plan.steps.ad?.data ?? EMPTY_AD_STEP;
    const ids = imageIdsOf(ad);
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

  /** Meta's video of the ad once it is ready; until then the campaign lets go and waits. */
  async function readyVideo(hold: Hold, row: CampaignRow, mediaId: string) {
    const account = row.adAccountExternalId;
    for (;;) {
      const video = await findAdVideo(account, mediaId);
      if (video?.status === 'failed') {
        throw new Stop('failed', videoFailedProblem(video.failureReason));
      }
      const { status, metaVideoId } = video ?? { status: null, metaVideoId: null };
      if (video !== null && status === 'ready' && metaVideoId !== null) {
        return { video, metaVideoId };
      }
      // Usually on its way since the draft was saved. If not, the file must still be there.
      const missing =
        video === null && videoProblem((await readAdMedia([mediaId])).get(mediaId)) !== null;
      if (missing) throw new Stop('failed', PROBLEMS.videoMissing);
      await guard(hold);
      const waits = await db().$transaction(async (tx) => {
        await ensureAdVideo(tx, account, mediaId, now());
        // Writing its row makes this and "it is ready" come one after the other: whichever is second sees the
        // first, so nobody waits for a video that is ready.
        const open = await tx.metaAdVideo.updateMany({
          where: {
            adAccountExternalId: account,
            mediaAssetId: mediaId,
            status: { in: ['waiting', 'uploading', 'processing'] },
          },
          data: { updatedAt: now() },
        });
        if (open.count === 0) return false;
        await keep(hold, { status: 'waiting_for_images', ...letGo }, tx);
        return true;
      });
      if (waits) throw new WaitsForVideo();
    }
  }

  async function adFiles(
    hold: Hold,
    run: CampaignRun,
    row: CampaignRow,
    plan: LaunchPlan,
    ad: StoredAdData,
  ): Promise<AdFiles> {
    if (ad.format !== 'single_video' || ad.video === null) {
      return { imageHashes: await sendImages(hold, run, row, plan), video: null };
    }
    const { video, metaVideoId } = await readyVideo(hold, row, ad.video.mediaId);
    const imageHashes = await sendImages(hold, run, row, plan);
    const { thumbnail } = ad.video;
    let thumbnailHash: string | null = null;
    if (thumbnail?.source === 'media') thumbnailHash = imageHashes.get(thumbnail.mediaId) ?? null;
    else if (thumbnail !== null) {
      await guard(hold);
      thumbnailHash = await options.videos.thumbnailHash(video, thumbnail.id);
    }
    if (thumbnailHash === null) throw new Stop('failed', PROBLEMS.thumbnailGone);
    return { imageHashes, video: { metaVideoId, thumbnailHash } };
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
    await checkSpend(row, now(), 'failed');
    const plan = await options.drafts.launchPlan(row.draftId, {
      openPage: false,
      startsAt: row.startsAt,
    });
    const ad = plan.steps.ad?.data ?? EMPTY_AD_STEP;
    const creativeMade = objectOf(row, 'creative').metaId !== null;
    if (!creativeMade && ad.format === 'single_video' && ad.video !== null) {
      // Before the checklist, which would only say that a step is not finished.
      const video = await findAdVideo(row.adAccountExternalId, ad.video.mediaId);
      if (video?.status === 'failed') {
        throw new Stop('failed', videoFailedProblem(video.failureReason));
      }
    }
    const failing = blockingItems(plan.checklist.items);
    if (failing.length > 0) throw new Stop('failed', checklistProblem(failing));
    const files: AdFiles = creativeMade
      ? { imageHashes: new Map(), video: null }
      : await adFiles(hold, run, row, plan, ad);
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
          ad,
          pageExternalId: plan.pageExternalId,
          pixelExternalId: plan.pixelExternalId,
          leadFormExternalId: plan.leadFormExternalId,
          ...files,
          savedAudienceTargeting,
          now: now(),
        }),
      );
    }
  }

  // ---- Switching it on -----------------------------------------------------------------------------------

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
      await keep(hold, { status: 'scheduled', scheduledTaskId: taskId, ...NO_HOLD, ...letGo }, tx);
      await recordActivity(
        'campaign.scheduled',
        { type: 'campaign', id: row.id },
        null,
        {
          startsAt: startsAt.toISOString(),
          scheduledTaskId: taskId,
          ...(onHold(row) ? { holdLifted: row.holdKind } : {}),
        },
        tx,
      );
    });
    return 'scheduled';
  }

  async function activate(hold: Hold, atStart: boolean): Promise<CampaignStatus> {
    hold.step = 'activate';
    let row = await current(hold);
    // Also when we think it is on already (an earlier run stopped before or after a pause we never heard back
    // from): a retry may come days later, so nothing counts as checked. A check that fails pauses it again.
    await guard(hold);
    const startsLater = !atStart && row.startsAt !== null && row.startsAt > now();
    await publishChecks(lastChecks, row, startsLater);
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
      const state = { ad: ad.metaState, ad_set: set.metaState, campaign: null }[step];
      if (metaId === null) throw new Error(`Campaign ${row.id} is not complete.`);
      // The campaign is always told again: it is the one that decides whether anything runs.
      if (state === 'active') continue;
      await guard(hold);
      const account = row.adAccountExternalId;
      await withMeta((token, client) => setObjectStatus(client, token, account, metaId, 'ACTIVE'));
      await change(hold, row, step, { metaState: 'active' });
    }
    row = await current(hold);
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
          runningSince: at,
          ...NO_CHANGE,
          ...NO_HOLD,
          ...(status === null
            ? {}
            : { deliveryStatus: status.slice(0, 40), deliveryCheckedAt: at }),
          ...letGo,
        },
        tx,
      );
      await ensureCampaignSync(tx, at);
      await recordActivity(
        'campaign.activated',
        { type: 'campaign', id: row.id },
        row.reason,
        {
          ...(row.approvalId === null ? {} : { approvalId: row.approvalId }),
          approvedByUserId: row.approvedByUserId,
          delivery,
          ...(onHold(row) ? { holdLifted: row.holdKind } : {}),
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
      const taken = await take(
        run.jobId,
        { status: { in: ['publishing', 'waiting_for_images'] } },
        metaCampaignPublishJob,
      );
      if ('outcome' in taken) return taken;
      const hold: Hold = { ...taken, step: 'images' };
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
          // Everything was paused just now: only an Owner or Admin starts it again (D31).
          holdKind: null,
          AND: [
            free,
            {
              OR: [
                // Waiting for its start, or stopped at an earlier try of this same task.
                { status: 'scheduled' },
                {
                  status: { in: [...STOPPED] },
                  publishStep: 'ad',
                },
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
      if (taken.count !== 1) {
        const row = await db().campaign.findFirst({ where: { id: campaignId, scheduledTaskId } });
        // Its task must not look as if the campaign had started.
        if (row !== null) assertNotOnHold(row);
        // Deleted, switched on already, or tried again from the campaign itself.
        return { outcome: 'not_current' };
      }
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
      const taken = await take(run.jobId, { status: 'deleting' }, metaCampaignDeleteJob);
      if ('outcome' in taken) return taken;
      const hold: Hold = { ...taken, step: 'images' };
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
