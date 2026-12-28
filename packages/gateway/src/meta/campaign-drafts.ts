/**
 * The campaign wizard's drafts, steps 1 to 4, and the targeting search (Week 3 plan days 17 and 18; V1
 * plan 3.1; D26, D27, D28). Contract: packages/contracts/src/shared/campaign-drafts.ts and
 * campaign-ad-steps.ts. Works on the business of the current request; the API routes check the role first
 * (route registry).
 *
 * - Drafts only: every Meta call here is a read. A submitted draft is published by campaign-publish.ts
 *   (day 19), which asks for `launchPlan`; the images of step 3 go to the ad account's image library in a
 *   job (ad-images.ts).
 * - A save merges the fields sent into the step, checks every step again (campaign-rules.ts, ad-rules.ts)
 *   and stores data and problems together. Rules broken are saved and listed; what does not exist (a
 *   location, interest or audience at Meta, an image or lead form here) is refused.
 * - Meta is asked before the transaction, never inside it. The write then only wins when nobody saved
 *   in between (`version`); otherwise it is merged into the newer draft and tried again.
 * - Meta being down never blocks a save that needs no look-up: the minimum budget is then unknown (a
 *   warning), and the estimate says `unavailable`.
 */
import {
  CAMPAIGN_DRAFT_SCHEMA_VERSION,
  CAMPAIGN_GOALS,
  SEARCHABLE_LOCATION_TYPES,
  type AdPolicyFlag,
  type AdVideoThumbnailList,
  type AudienceEstimate,
  type CampaignDraft as CampaignDraftView,
  type CampaignDraftSummary,
  type CampaignStep,
  type CampaignStepData,
  type CreateCampaignDraftRequest,
  type LaunchChecklist,
  type DraftLocation,
  type InterestSearchResult,
  type LocationSearchResult,
  type SaveAdSetStepRequest,
  type SaveAdStepRequest,
  type SaveCampaignStepRequest,
  type SaveLeadCollectionStepRequest,
  type SavedAudienceList,
  type SearchLocationsQuery,
} from '@marketing-os/contracts';
import {
  MetaApiError,
  readInterests,
  readLocations,
  readMinimumBudget,
  readReachEstimate,
  readSavedAudiences,
  searchInterests,
  searchLocations,
  targetingSpecOf,
  type MetaLocation,
  type MetaSavedAudience,
} from '@marketing-os/connector-meta';
import {
  ConflictError,
  getContext,
  isTimeZone,
  localDateTime,
  NotFoundError,
  readStoredBrainFields,
  recordActivity,
  ServiceUnavailableError,
  ValidationError,
} from '@marketing-os/core';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import type { CampaignDraft, ConnectedAsset } from '@marketing-os/db';
import { z } from 'zod';
import { userNames } from '../approvals.js';
import { readMonthlyLimit } from '../ad-guardrails.js';
import { queueAdImages, readAdImageStatuses } from './ad-images.js';
import { findAdVideo, queueAdVideo, readAdVideo, suggestedThumbnails } from './ad-videos.js';
import {
  adTextsHash,
  buttonsFor,
  checkAdStep,
  checkLeadCollectionStep,
  currentPolicyCheck,
  EMPTY_AD_STEP,
  EMPTY_LEAD_COLLECTION_STEP,
  leadMethodsFor,
  type AdFacts,
  type LeadFormFacts,
  type StoredAdData,
  type StoredLeadCollectionData,
  type AdTexts,
} from './ad-rules.js';
import { enabledCampaignGoals } from './campaign-goals.js';
import {
  audienceIsReady,
  checkAdSetStep,
  checkCampaignStep,
  EMPTY_AD_SET_STEP,
  EMPTY_CAMPAIGN_STEP,
  NOT_STARTED,
  scheduleOf,
  targetingRulesOf,
  type DraftFacts,
  type StepCheck,
  type StoredAdSetData,
} from './campaign-rules.js';
import { readMonthSpend } from './ad-metrics.js';
import type { MetaConnections } from './connections.js';
import { openLandingPage, type LandingPageCheck } from './landing-page.js';
import { liveCampaignOf } from './campaign-store.js';
import { launchChecklist } from './launch-checklist.js';
import { readAdMedia } from './media-read.js';
import {
  storedStepsSchema,
  storedValidationSchema,
  submittedBudgets,
  type StoredMinimum,
  type StoredSteps,
  type StoredValidation,
} from './draft-store.js';
import { connectionNotActive, metaCallError, metaNotConfigured } from './errors.js';
import { createTtlCache } from './ttl-cache.js';
import { adAccountDetailsSchema, pixelDetailsSchema } from './views.js';

/** Meta's minimum budgets change rarely; read again after this long. */
export const MINIMUM_BUDGET_KEPT_MS = 24 * 60 * 60 * 1000;
/** The same search or estimate again within this time is answered from memory. */
export const TARGETING_CACHE_MS = 10 * 60 * 1000;
const FOUND_KEPT_MS = 60 * 60 * 1000;
/** Meta could not give the minimum budget: do not make every save wait for it again. */
export const MINIMUM_BUDGET_RETRY_MS = 60 * 1000;
/** Saves that lost to another save are merged and tried again this often. */
const SAVE_ATTEMPTS = 4;

export interface CampaignDraftsOptions {
  /** Null on a server without a Meta app: drafts work, anything that needs Meta answers 503. */
  connections: Pick<MetaConnections, 'withMeta'> | null;
  /** The safe fetcher (packages/core/fetch), to see whether a landing page opens. Null: never checked. */
  pages?: Pick<SafeFetcher, 'fetch'> | null;
  now?: () => Date;
}

export interface CampaignDraftListQuery {
  cursor?: string | undefined;
  limit: number;
  status?: 'draft' | 'submitted' | undefined;
}

/** A step of the wizard that can be saved today, with its input. */
export type CampaignStepSave =
  | { step: 'campaign'; input: SaveCampaignStepRequest }
  | { step: 'ad_set'; input: SaveAdSetStepRequest }
  | { step: 'ad'; input: SaveAdStepRequest }
  | { step: 'lead_collection'; input: SaveLeadCollectionStepRequest };

/** The steps that can be saved today; payment and review follow on day 19. */
const OPEN_STEPS: readonly CampaignStep[] = ['campaign', 'ad_set', 'ad', 'lead_collection'];

/** Everything the checks of a draft need to know besides its own data. */
interface Facts extends DraftFacts {
  ad: AdFacts;
  leadForm: (LeadFormFacts & { madeHere: boolean; metaFormId: string }) | null;
}

/** A draft as it would be published now (day 19). */
export interface LaunchPlan {
  draft: CampaignDraft;
  steps: StoredSteps;
  /** Step 2 with the business's address as it is now. */
  adSet: StoredAdSetData;
  checklist: LaunchChecklist;
  /** The Page the ad is shown as. */
  pageExternalId: string | null;
  /** The Pixel that counts the leads of a landing page. */
  pixelExternalId: string | null;
  /** The chosen instant form at Meta. */
  leadFormExternalId: string | null;
  /** What is wrong with step 4 now, e.g. the form was archived (day 20: asked before a resume). */
  leadIssues: readonly { message: string }[];
}

export interface LaunchPlanOptions {
  /** Opens the landing page again; otherwise the last look counts. Nothing is written to the draft. */
  openPage: boolean;
  /** The campaign's own start, which may have been moved after the submit. */
  startsAt?: Date | null;
}

export interface CampaignDrafts {
  list(
    query: CampaignDraftListQuery,
  ): Promise<{ data: CampaignDraftSummary[]; nextCursor: string | null }>;
  get(draftId: string): Promise<CampaignDraftView>;
  create(input: CreateCampaignDraftRequest): Promise<CampaignDraftView>;
  /** 404 when the draft is not this business's: checked before the query is read. */
  assertExists(draftId: string): Promise<void>;
  /** 404, or 409 `draft_submitted` / `step_not_available`: checked before the input is read. */
  assertStepOpen(draftId: string, step: CampaignStep): Promise<void>;
  saveStep(draftId: string, save: CampaignStepSave): Promise<CampaignDraftView>;
  /** Keeps the AI's check of the ad's texts with the draft; shown while the texts stay the same. */
  keepPolicyCheck(
    draftId: string,
    check: { texts: AdTexts; flags: AdPolicyFlag[]; checkedAt: string },
  ): Promise<void>;
  /** Opens the landing page again and answers with the draft and its checklist. */
  recheck(draftId: string): Promise<CampaignDraftView>;
  /** Day 19: what would be published now, with the checklist worked out again. 404 when there is none. */
  launchPlan(draftId: string, options: LaunchPlanOptions): Promise<LaunchPlan>;
  remove(draftId: string): Promise<void>;
  searchLocations(draftId: string, query: SearchLocationsQuery): Promise<LocationSearchResult>;
  searchInterests(draftId: string, q: string): Promise<InterestSearchResult>;
  savedAudiences(draftId: string): Promise<SavedAudienceList>;
  estimate(draftId: string): Promise<AudienceEstimate>;
  /** Day 22: the still pictures Meta suggests for the draft's video; 409 `video_not_ready` before it is ready. */
  videoThumbnails(draftId: string): Promise<AdVideoThumbnailList>;
}

// ---- Refusals ------------------------------------------------------------------------------------------

function refuse(issues: { path: string; code: string; message: string }[]): ValidationError {
  return new ValidationError('The campaign draft is invalid.', { details: { issues } });
}
const conflict = (reason: string, message: string) =>
  new ConflictError(message, { details: { reason } });
const draftChanged = () =>
  conflict(
    'draft_changed',
    'Someone else is changing this campaign right now. Reload it and try again.',
  );

/** An answer that Meta cannot give now (an outage, no connection), as opposed to a bug of ours. */
const isMetaTrouble = (error: unknown) =>
  error instanceof MetaApiError ||
  error instanceof ConflictError ||
  error instanceof ServiceUnavailableError;

export function createCampaignDrafts(options: CampaignDraftsOptions): CampaignDrafts {
  const now = options.now ?? (() => new Date());
  const db = () => getContext().db;

  const locationSearches = createTtlCache<LocationSearchResult['data']>({
    ttlMs: TARGETING_CACHE_MS,
    maxEntries: 500,
    now,
  });
  const interestSearches = createTtlCache<InterestSearchResult['data']>({
    ttlMs: TARGETING_CACHE_MS,
    maxEntries: 500,
    now,
  });
  const audienceLists = createTtlCache<MetaSavedAudience[]>({
    ttlMs: TARGETING_CACHE_MS,
    maxEntries: 200,
    now,
  });
  const estimates = createTtlCache<AudienceEstimate>({
    ttlMs: TARGETING_CACHE_MS,
    maxEntries: 500,
    now,
  });
  /** By Meta's video ID. The addresses in it expire, but not within minutes. */
  const thumbnails = createTtlCache<AdVideoThumbnailList['data']>({
    ttlMs: TARGETING_CACHE_MS,
    maxEntries: 500,
    now,
  });
  /** What a search showed: picking it needs no second look-up. */
  const foundLocations = createTtlCache<MetaLocation>({
    ttlMs: FOUND_KEPT_MS,
    maxEntries: 5000,
    now,
  });
  const foundInterests = createTtlCache<{ id: string; name: string }>({
    ttlMs: FOUND_KEPT_MS,
    maxEntries: 5000,
    now,
  });
  const minimums = createTtlCache<StoredMinimum>({
    ttlMs: MINIMUM_BUDGET_KEPT_MS,
    maxEntries: 1000,
    now,
  });

  const minimumMissing = createTtlCache<true>({
    ttlMs: MINIMUM_BUDGET_RETRY_MS,
    maxEntries: 1000,
    now,
  });

  const withMeta: MetaConnections['withMeta'] = (fn) => {
    if (options.connections === null) return Promise.reject(metaNotConfigured());
    return options.connections.withMeta(fn);
  };

  /** Every cache key starts with the business and the ad account: nothing is shared between them. */
  const scope = (row: CampaignDraft) =>
    `${getContext().requireBusinessId()}|${row.adAccountExternalId}|`;

  async function findDraft(draftId: string): Promise<CampaignDraft> {
    const row = await db().campaignDraft.findFirst({ where: { id: draftId, deletedAt: null } });
    if (row === null) throw new NotFoundError();
    return row;
  }

  function assertOpen(row: CampaignDraft) {
    if (row.status === 'submitted') {
      throw conflict('draft_submitted', 'This campaign was already submitted.');
    }
  }

  const stepsOf = (row: CampaignDraft): StoredSteps => storedStepsSchema.parse(row.steps);
  const validationOf = (row: CampaignDraft) => {
    const parsed = storedValidationSchema.safeParse(row.validation);
    return parsed.success ? parsed.data : {};
  };

  async function businessAddress(): Promise<string | null> {
    const brain = await db().businessBrain.findFirst({ select: { fields: true } });
    const value = readStoredBrainFields(brain?.fields)['locations.address']?.value;
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  }

  const usable = (asset: Pick<ConnectedAsset, 'selected' | 'problems'>) =>
    asset.selected && asset.problems.length === 0;

  /** The chosen lead form, and whether its Page can still be used; null when it is gone. */
  async function leadFormFacts(id: string | null): Promise<Facts['leadForm']> {
    if (id === null) return null;
    const form = await db().leadForm.findFirst({
      where: { id },
      select: {
        id: true,
        name: true,
        status: true,
        origin: true,
        pageExternalId: true,
        privacyPolicy: true,
        metaFormId: true,
      },
    });
    if (form === null) return null;
    const page = await db().connectedAsset.findFirst({
      where: { kind: 'page', externalId: form.pageExternalId },
      select: { selected: true, problems: true },
    });
    const policy = z.object({ url: z.string() }).safeParse(form.privacyPolicy);
    return {
      id: form.id,
      name: form.name,
      status: form.status,
      pageExternalId: form.pageExternalId,
      privacyPolicyUrl: policy.success ? policy.data.url : null,
      pageUsable: page !== null && usable(page),
      madeHere: form.origin === 'marketing_os',
      metaFormId: form.metaFormId,
    };
  }

  async function factsFor(
    row: CampaignDraft,
    steps: StoredSteps,
    minimum: StoredMinimum | null,
    goals?: DraftFacts['goals'],
    at: Date = now(),
  ): Promise<Facts> {
    const ad = steps.ad?.data ?? EMPTY_AD_STEP;
    const { thumbnail, mediaId: videoId } = ad.video ?? { thumbnail: null, mediaId: undefined };
    const imageIds = [
      ...ad.cards.map((card) => card.mediaId),
      ...(thumbnail?.source === 'media' ? [thumbnail.mediaId] : []),
    ];
    const real = now();
    const [enabled, cap, otherBudgets, actual, address, media, images, video, leadForm] =
      await Promise.all([
        goals ?? enabledCampaignGoals(),
        readMonthlyLimit(row.adAccountExternalId),
        submittedBudgets(db(), row.adAccountExternalId, row.id),
        readMonthSpend(db(), row.adAccountExternalId, row.adAccountTimezone, real),
        businessAddress(),
        readAdMedia([...imageIds, ...(videoId === undefined ? [] : [videoId])]),
        readAdImageStatuses(row.adAccountExternalId, imageIds),
        readAdVideo(row.adAccountExternalId, videoId),
        leadFormFacts(steps.lead_collection?.data.leadFormId ?? null),
      ]);
    return {
      now: at,
      timezone: row.adAccountTimezone,
      currency: row.adAccountCurrency,
      goals: enabled,
      minimum,
      monthlyCap: cap === null ? null : { amountMinor: cap.amountMinor, currency: cap.currency },
      otherBudgets,
      spend: { at: real, actual },
      businessAddress: address,
      ad: { media, images, video },
      leadForm,
    };
  }

  /** A chosen "our address" follows the address in the Business Brain. */
  function withCurrentAddress(data: StoredAdSetData, address: string | null): StoredAdSetData {
    if (address === null) return data;
    return {
      ...data,
      locations: data.locations.map((l) =>
        l.type === 'business_address' ? { ...l, name: address } : l,
      ),
    };
  }

  function checkSteps(steps: StoredSteps, facts: Facts) {
    const campaign = steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP;
    const methods = leadMethodsFor(campaign.goal, facts.goals);
    const callToActions = buttonsFor(steps.lead_collection?.data.method ?? null, methods);
    return {
      methods,
      callToActions,
      campaign:
        steps.campaign === undefined ? NOT_STARTED : checkCampaignStep(steps.campaign.data, facts),
      adSet:
        steps.ad_set === undefined
          ? NOT_STARTED
          : checkAdSetStep(steps.ad_set.data, campaign, facts),
      ad:
        steps.ad === undefined ? NOT_STARTED : checkAdStep(steps.ad.data, facts.ad, callToActions),
      leadCollection:
        steps.lead_collection === undefined
          ? NOT_STARTED
          : checkLeadCollectionStep(steps.lead_collection.data, methods, facts.leadForm),
    };
  }

  /** What the last sync says about the ad account, its Pixels and the Page an ad is shown as. */
  async function connectionFacts(row: CampaignDraft) {
    const [connection, assets] = await Promise.all([
      db().connectedAccount.findFirst({ where: { provider: 'meta' } }),
      db().connectedAsset.findMany({
        where: {
          OR: [
            { kind: 'ad_account', externalId: row.adAccountExternalId },
            { kind: { in: ['pixel', 'page'] }, selected: true },
          ],
        },
      }),
    ]);
    const connected = connection?.status === 'active' || connection?.status === 'expiring';
    const account = assets.find((a) => a.kind === 'ad_account') ?? null;
    const details = account === null ? null : adAccountDetailsSchema.parse(account.details);
    const pages = assets.filter((a) => a.kind === 'page');
    const page =
      pages.find((p) => p.id === connection?.defaultPageId) ??
      (pages.length === 1 ? pages[0] : undefined);
    return {
      assetId: account?.id ?? null,
      adAccount:
        !connected || account === null || details === null
          ? null
          : {
              selected: account.selected,
              problems: account.problems,
              canRunAds: details.canRunAds,
              cannotRunReason: details.cannotRunReason,
              reasonText: details.metaReasonText,
              nextStep: details.nextStep,
              hasPaymentMethod: details.hasPaymentMethod,
              spendCap:
                account.spendCapMinor === null
                  ? null
                  : {
                      amountMinor: Number(account.spendCapMinor),
                      currency: account.currency ?? row.adAccountCurrency,
                    },
            },
      pageNames: new Map(pages.map((p) => [p.externalId, p.name])),
      defaultPage:
        page === undefined
          ? null
          : { name: page.name, usable: usable(page), externalId: page.externalId },
      pixels: assets
        .filter(
          (a) =>
            a.kind === 'pixel' &&
            usable(a) &&
            pixelDetailsSchema
              .parse(a.details)
              .adAccountExternalIds.includes(row.adAccountExternalId),
        )
        .map((a) => ({
          externalId: a.externalId,
          receivesEvents: !a.warnings.includes('pixel_not_receiving_events'),
        })),
    };
  }

  /** Everything worked out from the draft and the facts of the moment, the checklist included. */
  async function evaluate(
    row: CampaignDraft,
    /** Another start than the draft's, the moment to check for, and a look at the page just now. */
    other: { startsAt?: Date | null; at?: Date; landingPage?: LandingPageCheck } = {},
  ) {
    const steps = stepsOf(row);
    const stored = validationOf(row);
    if (steps.ad_set !== undefined && other.startsAt !== undefined && other.startsAt !== null) {
      steps.ad_set.data.startsAt = localDateTime(other.startsAt, row.adAccountTimezone).replace(
        ' ',
        'T',
      );
    }
    const [facts, connection] = await Promise.all([
      factsFor(row, steps, stored.minimumBudget ?? null, undefined, other.at),
      connectionFacts(row),
    ]);
    const campaign = steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP;
    const adSet = withCurrentAddress(
      steps.ad_set?.data ?? EMPTY_AD_SET_STEP,
      facts.businessAddress,
    );
    const checks = checkSteps(steps, facts);
    const ad = steps.ad?.data ?? EMPTY_AD_STEP;
    const leads = steps.lead_collection?.data ?? EMPTY_LEAD_COLLECTION_STEP;
    const policyCheck = currentPolicyCheck(stored.policyCheck, ad);
    const { leadForm } = facts;
    const lastLook = other.landingPage ?? stored.landingPage ?? null;
    const checklist = launchChecklist({
      steps: checks,
      campaign,
      ad,
      videoStatus: facts.ad.video?.status ?? null,
      method: leads.method,
      leadForm,
      adAccount: connection.adAccount,
      // An instant form belongs to a Page, and its ad is shown as that Page.
      page:
        leads.method === 'instant_form' && leadForm !== null
          ? {
              name: connection.pageNames.get(leadForm.pageExternalId) ?? 'The form’s Page',
              usable: leadForm.pageUsable,
            }
          : connection.defaultPage,
      pixels: connection.pixels,
      spendLimit: facts.monthlyCap,
      currency: row.adAccountCurrency,
      landingPage: lastLook?.url === leads.landingPageUrl ? lastLook : null,
      policyFlags: policyCheck?.flags.length ?? null,
    });
    return { steps, facts, connection, campaign, adSet, checks, ad, leads, policyCheck, checklist };
  }

  async function toView(row: CampaignDraft): Promise<CampaignDraftView> {
    const [evaluated, business, names, submitted] = await Promise.all([
      evaluate(row),
      db().business.findFirst({ select: { currency: true, timezone: true } }),
      userNames(row.createdByUserId === null ? [] : [row.createdByUserId]),
      row.status === 'submitted' ? liveCampaignOf(row.id) : null,
    ]);
    const { steps, facts, connection, campaign, adSet, checks, ad, leads, policyCheck, checklist } =
      evaluated;
    const { leadForm } = facts;
    const { start, end } = scheduleOf(adSet, row.adAccountTimezone);
    const later = { ...NOT_STARTED, savedAt: null, available: false, data: null };
    const warnings: CampaignDraftView['adAccount']['warnings'] = [];
    if (business !== null && business.currency !== row.adAccountCurrency) {
      warnings.push('currency_mismatch');
    }
    if (business !== null && business.timezone !== row.adAccountTimezone) {
      warnings.push('timezone_mismatch');
    }
    return {
      id: row.id,
      status: row.status,
      schemaVersion: row.schemaVersion,
      version: row.contentVersion,
      adAccount: {
        assetId: connection.assetId,
        externalId: row.adAccountExternalId,
        name: row.adAccountName,
        currency: row.adAccountCurrency,
        timezone: row.adAccountTimezone,
        warnings,
      },
      goals: CAMPAIGN_GOALS.map((goal) => ({ goal, available: facts.goals.has(goal) })),
      targetingRules: targetingRulesOf(campaign),
      steps: {
        campaign: { ...checks.campaign, savedAt: steps.campaign?.savedAt ?? null, data: campaign },
        adSet: {
          ...checks.adSet,
          savedAt: steps.ad_set?.savedAt ?? null,
          data: {
            ...adSet,
            startsAtUtc: start?.toISOString() ?? null,
            endsAtUtc: end?.toISOString() ?? null,
          },
        },
        ad: {
          ...checks.ad,
          savedAt: steps.ad?.savedAt ?? null,
          available: true,
          data: {
            ...ad,
            cards: ad.cards.map((card) => ({
              ...card,
              imageStatus: facts.ad.images.get(card.mediaId) ?? 'waiting',
            })),
            video:
              ad.video === null
                ? null
                : {
                    ...ad.video,
                    videoStatus: facts.ad.video?.status ?? 'waiting',
                    reason: facts.ad.video?.reason ?? null,
                    durationMs: facts.ad.video?.durationMs ?? null,
                    width: facts.ad.video?.width ?? null,
                    height: facts.ad.video?.height ?? null,
                  },
          },
          callToActions: checks.callToActions,
          policyCheck,
        },
        leadCollection: {
          ...checks.leadCollection,
          savedAt: steps.lead_collection?.savedAt ?? null,
          available: true,
          data: {
            method: leads.method,
            leadForm:
              leadForm === null
                ? null
                : {
                    id: leadForm.id,
                    name: leadForm.name,
                    pageExternalId: leadForm.pageExternalId,
                    privacyPolicyUrl: leadForm.privacyPolicyUrl,
                  },
            landingPageUrl: leads.landingPageUrl,
          },
          methods: checks.methods,
        },
        payment: later,
        review: later,
      },
      checklist,
      campaignId: submitted?.id ?? null,
      createdBy: {
        type: row.createdByType,
        userId: row.createdByUserId,
        name: row.createdByUserId === null ? null : (names.get(row.createdByUserId) ?? null),
      },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** The ad account of a new draft: the one asked for, the default one, or the only one selected. */
  async function chooseAdAccount(assetId: string | undefined): Promise<ConnectedAsset> {
    const connection = await db().connectedAccount.findFirst({ where: { provider: 'meta' } });
    if (
      connection === null ||
      (connection.status !== 'active' && connection.status !== 'expiring')
    ) {
      throw connectionNotActive();
    }
    const ready = (row: ConnectedAsset | null): row is ConnectedAsset =>
      row !== null && row.selected && row.problems.length === 0 && row.currency !== null;
    const find = (id: string) =>
      db().connectedAsset.findFirst({ where: { id, kind: 'ad_account' } });
    if (assetId !== undefined) {
      const row = await find(assetId);
      if (row === null) {
        throw refuse([
          { path: 'adAccountId', code: 'unknown_asset', message: 'Unknown ad account.' },
        ]);
      }
      if (!ready(row)) throw adAccountNotSelected();
      return row;
    }
    if (connection.defaultAdAccountId !== null) {
      const row = await find(connection.defaultAdAccountId);
      if (ready(row)) return row;
    }
    const selected = (
      await db().connectedAsset.findMany({ where: { kind: 'ad_account', selected: true } })
    ).filter(ready);
    const [only] = selected;
    if (only === undefined || selected.length > 1) throw adAccountNotSelected();
    return only;
  }

  function adAccountNotSelected(): ConflictError {
    return conflict(
      'ad_account_not_selected',
      'Choose an ad account that works in Connected Accounts first.',
    );
  }

  // ---- Look-ups: only what the draft does not hold yet ---------------------------------------------------

  async function resolveLocations(
    row: CampaignDraft,
    saved: readonly DraftLocation[],
    wanted: NonNullable<SaveAdSetStepRequest['locations']>,
    address: string | null,
  ): Promise<DraftLocation[]> {
    const id = (l: { type: string; key: string | null }) => `${l.type}:${l.key ?? ''}`;
    const known = new Map<string, Omit<DraftLocation, 'radiusKm'>>();
    for (const l of saved) known.set(id(l), l);
    const missing: { type: MetaLocation['type']; key: string }[] = [];
    for (const l of wanted) {
      if (l.type === 'business_address' || known.has(id(l))) continue;
      const found = foundLocations.get(scope(row) + id(l));
      if (found === undefined) missing.push({ type: l.type, key: l.key });
      else known.set(id(l), found);
    }
    if (missing.length > 0) {
      const read = await withMeta((token, client) =>
        readLocations(client, token, row.adAccountExternalId, missing),
      ).catch((error: unknown) => {
        throw metaCallError(error);
      });
      for (const l of read) {
        known.set(id(l), l);
        foundLocations.set(scope(row) + id(l), l);
      }
    }
    const business = wanted.some((l) => l.type === 'business_address')
      ? await db().business.findFirst({ select: { country: true } })
      : null;
    const unknown: number[] = [];
    const out = wanted.map((l, i): DraftLocation => {
      if (l.type === 'business_address') {
        return {
          type: l.type,
          key: null,
          name: address ?? '',
          region: null,
          countryCode: business?.country ?? null,
          radiusKm: l.radiusKm,
        };
      }
      const place = known.get(id(l));
      if (place === undefined) unknown.push(i);
      return {
        type: l.type,
        key: l.key,
        name: place?.name ?? l.key,
        region: place?.region ?? null,
        countryCode: place?.countryCode ?? null,
        radiusKm: l.type === 'city' ? (l.radiusKm ?? null) : null,
      };
    });
    if (unknown.length > 0) {
      throw refuse(
        unknown.map((i) => ({
          path: `locations.${String(i)}`,
          code: 'unknown_location',
          message: 'Facebook does not know this place. Pick it from the search.',
        })),
      );
    }
    return out;
  }

  async function resolveInterests(
    row: CampaignDraft,
    saved: StoredAdSetData['interests'],
    wanted: NonNullable<SaveAdSetStepRequest['interests']>,
  ): Promise<StoredAdSetData['interests']> {
    const known = new Map(saved.map((interest) => [interest.id, interest.name]));
    const missing: string[] = [];
    for (const { id } of wanted) {
      if (known.has(id)) continue;
      const found = foundInterests.get(scope(row) + id);
      if (found === undefined) missing.push(id);
      else known.set(id, found.name);
    }
    if (missing.length > 0) {
      const read = await withMeta((token, client) =>
        readInterests(client, token, row.adAccountExternalId, missing),
      ).catch((error: unknown) => {
        throw metaCallError(error);
      });
      for (const interest of read) {
        known.set(interest.id, interest.name);
        foundInterests.set(scope(row) + interest.id, interest);
      }
    }
    const unknown = wanted.flatMap(({ id }, i) => (known.has(id) ? [] : [i]));
    if (unknown.length > 0) {
      throw refuse(
        unknown.map((i) => ({
          path: `interests.${String(i)}.id`,
          code: 'unknown_interest',
          message: 'Facebook does not know this interest any more. Pick it from the search.',
        })),
      );
    }
    return wanted.map(({ id }) => ({ id, name: known.get(id) ?? id }));
  }

  async function audiencesOf(row: CampaignDraft): Promise<MetaSavedAudience[]> {
    const cached = audienceLists.get(scope(row));
    if (cached !== undefined) return cached;
    const list = await withMeta((token, client) =>
      readSavedAudiences(client, token, row.adAccountExternalId),
    );
    audienceLists.set(scope(row), list);
    return list;
  }

  async function resolveSavedAudience(
    row: CampaignDraft,
    saved: StoredAdSetData['savedAudience'],
    id: string,
  ): Promise<{ id: string; name: string }> {
    if (saved?.id === id) return saved;
    const list = await audiencesOf(row).catch((error: unknown) => {
      throw metaCallError(error);
    });
    const found = list.find((audience) => audience.id === id);
    if (found === undefined) {
      throw refuse([
        {
          path: 'savedAudience.id',
          code: 'unknown_saved_audience',
          message: 'This saved audience is not in the ad account. Pick one from the list.',
        },
      ]);
    }
    return { id: found.id, name: found.name };
  }

  /** Meta's minimum budgets: from memory, the draft or Meta; null when Meta cannot say now. */
  async function minimumFor(row: CampaignDraft): Promise<StoredMinimum | null> {
    const cached = minimums.get(scope(row));
    if (cached !== undefined) return cached;
    const stored = validationOf(row).minimumBudget ?? null;
    if (
      stored !== null &&
      Date.parse(stored.checkedAt) > now().getTime() - MINIMUM_BUDGET_KEPT_MS
    ) {
      return stored;
    }
    if (minimumMissing.get(scope(row)) === true) return stored;
    try {
      const read = await withMeta((token, client) =>
        readMinimumBudget(client, token, row.adAccountExternalId, row.adAccountCurrency),
      );
      if (read === null) {
        minimumMissing.set(scope(row), true);
        return stored;
      }
      const minimum: StoredMinimum = {
        impressionsMinor: read.impressionsMinor,
        highFrequencyMinor: read.highFrequencyMinor,
        checkedAt: now().toISOString(),
      };
      minimums.set(scope(row), minimum);
      return minimum;
    } catch (error) {
      // Never blocks a save: yesterday's minimum, or a warning.
      if (!isMetaTrouble(error)) throw error;
      minimumMissing.set(scope(row), true);
      return stored;
    }
  }

  // ---- Saving a step ---------------------------------------------------------------------------------------

  function mergeCampaign(
    data: CampaignStepData,
    input: SaveCampaignStepRequest,
    goals: DraftFacts['goals'],
  ): CampaignStepData {
    // A goal chosen now must be on. One chosen before it was switched off stays, as an issue.
    if (input.goal !== undefined && input.goal !== null && !goals.has(input.goal)) {
      throw refuse([
        {
          path: 'goal',
          code: 'goal_not_available',
          message: 'This goal is not available yet. Choose another one.',
        },
      ]);
    }
    return {
      name: input.name === undefined ? data.name : input.name,
      goal: input.goal === undefined ? data.goal : input.goal,
      specialAdCategories:
        input.specialAdCategories === undefined
          ? data.specialAdCategories
          : input.specialAdCategories,
      budgetType: input.budgetType === undefined ? data.budgetType : input.budgetType,
      budgetLevel: input.budgetLevel ?? data.budgetLevel,
    };
  }

  async function mergeAdSet(
    row: CampaignDraft,
    data: StoredAdSetData,
    input: SaveAdSetStepRequest,
  ): Promise<StoredAdSetData> {
    const next: StoredAdSetData = {
      ...data,
      ageMin: input.ageMin ?? data.ageMin,
      ageMax: input.ageMax ?? data.ageMax,
      gender: input.gender ?? data.gender,
      placements: input.placements ?? data.placements,
      budget: input.budget === undefined ? data.budget : input.budget,
      startsAt: input.startsAt === undefined ? data.startsAt : input.startsAt,
      endsAt: input.endsAt === undefined ? data.endsAt : input.endsAt,
    };
    if (input.locations !== undefined) {
      next.locations = await resolveLocations(
        row,
        data.locations,
        input.locations ?? [],
        await businessAddress(),
      );
    }
    if (input.interests !== undefined) {
      next.interests = await resolveInterests(row, data.interests, input.interests ?? []);
    }
    if (input.savedAudience !== undefined) {
      next.savedAudience =
        input.savedAudience === null
          ? null
          : await resolveSavedAudience(row, data.savedAudience, input.savedAudience.id);
    }
    return next;
  }

  const unknownMedia = (path: string, what: string) =>
    refuse([
      {
        path,
        code: 'unknown_media',
        message: `This ${what} is not in your media library. Choose another one.`,
      },
    ]);

  /** Meta's suggested pictures of this video in the draft's ad account; null: it is not ready. */
  async function thumbnailsOf(
    row: CampaignDraft,
    mediaId: string,
  ): Promise<AdVideoThumbnailList['data'] | null> {
    const video = await findAdVideo(row.adAccountExternalId, mediaId);
    if (video?.status !== 'ready' || video.metaVideoId === null) return null;
    const { adAccountExternalId, metaVideoId } = video;
    const cached = thumbnails.get(scope(row) + metaVideoId);
    if (cached !== undefined) return cached;
    const found = await suggestedThumbnails(withMeta, { adAccountExternalId, metaVideoId });
    // Meta makes them a moment after the video: an empty list is asked for again.
    if (found.length > 0) thumbnails.set(scope(row) + metaVideoId, found);
    return found;
  }

  /** As for images: what is chosen now must exist; what was chosen before and is gone stays, as an issue. */
  async function mergeVideo(
    row: CampaignDraft,
    saved: StoredAdData['video'],
    input: SaveAdStepRequest['video'],
  ): Promise<StoredAdData['video']> {
    if (input === undefined) return saved;
    if (input === null) return null;
    const { mediaId, thumbnail } = input;
    const before = saved?.mediaId === mediaId ? saved : null;
    if (before === null && !(await readAdMedia([mediaId])).has(mediaId)) {
      throw unknownMedia('video.mediaId', 'video');
    }
    if (thumbnail === undefined) return { mediaId, thumbnail: before?.thumbnail ?? null };
    const same = JSON.stringify(thumbnail) === JSON.stringify(before?.thumbnail);
    if (thumbnail === null || same) return { mediaId, thumbnail };
    if (thumbnail.source === 'media') {
      if (!(await readAdMedia([thumbnail.mediaId])).has(thumbnail.mediaId)) {
        throw unknownMedia('video.thumbnail.mediaId', 'image');
      }
    } else if (!((await thumbnailsOf(row, mediaId)) ?? []).some(({ id }) => id === thumbnail.id)) {
      throw refuse([
        {
          path: 'video.thumbnail.id',
          code: 'unknown_thumbnail',
          message: 'Facebook does not offer this picture for the video. Load the list again.',
        },
      ]);
    }
    return { mediaId, thumbnail };
  }

  async function mergeAd(
    row: CampaignDraft,
    data: StoredAdData,
    input: SaveAdStepRequest,
  ): Promise<StoredAdData> {
    const pick = <T>(sent: T | undefined, saved: T): T => (sent === undefined ? saved : sent);
    const next: StoredAdData = {
      format: pick(input.format, data.format),
      cards: data.cards,
      video: await mergeVideo(row, data.video, input.video),
      primaryText: pick(input.primaryText, data.primaryText),
      headline: pick(input.headline, data.headline),
      description: pick(input.description, data.description),
      callToAction: pick(input.callToAction, data.callToAction),
    };
    if (input.cards === undefined) return next;
    const cards = input.cards ?? [];
    // An image chosen now must be in the library. One deleted after it was chosen stays, as an issue.
    const saved = new Set(data.cards.map((card) => card.mediaId));
    const known = await readAdMedia(cards.map((card) => card.mediaId));
    const unknown = cards.flatMap(({ mediaId }, i) =>
      known.has(mediaId) || saved.has(mediaId) ? [] : [i],
    );
    if (unknown.length > 0) {
      throw refuse(
        unknown.map((i) => ({
          path: `cards.${String(i)}.mediaId`,
          code: 'unknown_media',
          message: 'This image is not in your media library. Choose another one.',
        })),
      );
    }
    next.cards = cards.map((card) => ({
      mediaId: card.mediaId,
      headline: card.headline ?? null,
      description: card.description ?? null,
    }));
    return next;
  }

  async function mergeLeadCollection(
    data: StoredLeadCollectionData,
    input: SaveLeadCollectionStepRequest,
    goal: CampaignStepData['goal'],
    goals: DraftFacts['goals'],
  ): Promise<StoredLeadCollectionData> {
    const { method, leadFormId, landingPageUrl } = input;
    if (
      method !== undefined &&
      method !== null &&
      leadMethodsFor(goal, goals).find((m) => m.method === method)?.available !== true
    ) {
      throw refuse([
        {
          path: 'method',
          code: 'method_not_available',
          message: 'This way of collecting leads is not available for this campaign.',
        },
      ]);
    }
    if (leadFormId !== undefined && leadFormId !== null && leadFormId !== data.leadFormId) {
      if ((await leadFormFacts(leadFormId)) === null) {
        throw refuse([
          {
            path: 'leadFormId',
            code: 'unknown_lead_form',
            message: 'Unknown lead form. Choose one from the list, or make one.',
          },
        ]);
      }
    }
    return {
      method: method === undefined ? data.method : method,
      leadFormId: leadFormId === undefined ? data.leadFormId : leadFormId,
      landingPageUrl: landingPageUrl === undefined ? data.landingPageUrl : landingPageUrl,
    };
  }

  /** The landing page of step 4 as it is now; undefined while leads are collected another way. */
  const landingPageOf = (steps: StoredSteps): string | undefined => {
    const { method, landingPageUrl } = steps.lead_collection?.data ?? EMPTY_LEAD_COLLECTION_STEP;
    return method === 'landing_page' ? (landingPageUrl ?? undefined) : undefined;
  };

  const openPage = (url: string) => openLandingPage(options.pages ?? null, url, now());

  /** Data and check of every step, ready to store. */
  async function prepare(
    row: CampaignDraft,
    save: CampaignStepSave,
    /** Opens a page at most once for this save, however often it is tried. */
    open: (url: string) => Promise<LandingPageCheck>,
  ): Promise<{ steps: StoredSteps; validation: StoredValidation; media: AdFacts['media'] }> {
    const steps = stepsOf(row);
    const savedAt = now().toISOString();
    const goals = await enabledCampaignGoals();
    if (save.step === 'campaign') {
      const data = mergeCampaign(steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP, save.input, goals);
      steps.campaign = { data, savedAt };
    } else if (save.step === 'ad_set') {
      const data = await mergeAdSet(row, steps.ad_set?.data ?? EMPTY_AD_SET_STEP, save.input);
      steps.ad_set = { data, savedAt };
    } else if (save.step === 'ad') {
      const data = await mergeAd(row, steps.ad?.data ?? EMPTY_AD_STEP, save.input);
      steps.ad = { data, savedAt };
    } else {
      const data = await mergeLeadCollection(
        steps.lead_collection?.data ?? EMPTY_LEAD_COLLECTION_STEP,
        save.input,
        steps.campaign?.data.goal ?? null,
        goals,
      );
      steps.lead_collection = { data, savedAt };
    }
    const minimum =
      steps.ad_set === undefined || steps.ad_set.data.budget === null
        ? (validationOf(row).minimumBudget ?? null)
        : await minimumFor(row);
    const facts = await factsFor(row, steps, minimum, goals);
    const checks = checkSteps(steps, facts);
    const pageUrl = landingPageOf(steps);
    const landingPage =
      save.step === 'lead_collection' && pageUrl !== undefined
        ? await open(pageUrl)
        : (validationOf(row).landingPage ?? null);
    return {
      steps,
      validation: {
        campaign: checks.campaign,
        ad_set: checks.adSet,
        ad: checks.ad,
        lead_collection: checks.leadCollection,
        minimumBudget: minimum,
        // Kept while the texts are the ones it read; shown only then (currentPolicyCheck).
        policyCheck: validationOf(row).policyCheck ?? null,
        landingPage,
      },
      media: facts.ad.media,
    };
  }

  /** Keeps the result of a check with the draft. A save at the same moment wins or is waited out. */
  async function keepResult(
    draftId: string,
    result: Pick<StoredValidation, 'policyCheck' | 'landingPage'>,
    log: { action: string; metadata: Record<string, string | number | null> },
  ): Promise<void> {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
      const row = await findDraft(draftId);
      assertOpen(row);
      const kept = await db().$transaction(async (tx) => {
        const written = await tx.campaignDraft.updateMany({
          where: { id: row.id, version: row.version, status: 'draft', deletedAt: null },
          data: { validation: { ...validationOf(row), ...result }, version: { increment: 1 } },
        });
        if (written.count !== 1) return false;
        await recordActivity(
          log.action,
          { type: 'campaign_draft', id: row.id },
          null,
          log.metadata,
          tx,
        );
        return true;
      });
      if (kept) return;
    }
    throw draftChanged();
  }

  const statusOf = (check: StepCheck | undefined) => check?.status ?? 'not_started';

  const service: CampaignDrafts = {
    async list(query) {
      const rows = await db().campaignDraft.findMany({
        where: {
          deletedAt: null,
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const names = await userNames(
        page.flatMap((row) => (row.createdByUserId === null ? [] : [row.createdByUserId])),
      );
      return {
        data: page.map((row) => {
          const { campaign } = stepsOf(row);
          const checks = validationOf(row);
          return {
            id: row.id,
            status: row.status,
            name: campaign?.data.name ?? null,
            goal: campaign?.data.goal ?? null,
            adAccount: { externalId: row.adAccountExternalId, name: row.adAccountName },
            stepStatuses: {
              campaign: statusOf(checks.campaign),
              adSet: statusOf(checks.ad_set),
              ad: statusOf(checks.ad),
              leadCollection: statusOf(checks.lead_collection),
              payment: 'not_started',
              review: 'not_started',
            },
            createdBy: {
              type: row.createdByType,
              userId: row.createdByUserId,
              name: row.createdByUserId === null ? null : (names.get(row.createdByUserId) ?? null),
            },
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          };
        }),
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async get(draftId) {
      return toView(await findDraft(draftId));
    },

    async create(input) {
      const account = await chooseAdAccount(input.adAccountId);
      const ctx = getContext();
      const { timezone } = adAccountDetailsSchema.parse(account.details);
      const business = await ctx.db.business.findFirst({ select: { timezone: true } });
      const goals = await enabledCampaignGoals();
      const steps: StoredSteps =
        input.name === undefined
          ? {}
          : {
              campaign: {
                data: { ...EMPTY_CAMPAIGN_STEP, name: input.name },
                savedAt: now().toISOString(),
              },
            };
      const row = await ctx.db.$transaction(async (tx) => {
        const created = await tx.campaignDraft.create({
          data: {
            businessId: ctx.requireBusinessId(),
            adAccountExternalId: account.externalId,
            adAccountName: account.name.slice(0, 255),
            adAccountCurrency: account.currency ?? 'INR',
            adAccountTimezone:
              timezone !== null && isTimeZone(timezone)
                ? timezone
                : (business?.timezone ?? 'Asia/Kolkata'),
            schemaVersion: CAMPAIGN_DRAFT_SCHEMA_VERSION,
            steps,
            validation:
              steps.campaign === undefined
                ? {}
                : { campaign: checkCampaignStep(steps.campaign.data, { goals }) },
            createdByType: ctx.actorType,
            createdByUserId: ctx.userId ?? null,
          },
        });
        await recordActivity(
          'campaign_draft.created',
          { type: 'campaign_draft', id: created.id },
          null,
          { adAccountExternalId: account.externalId },
          tx,
        );
        return created;
      });
      return toView(row);
    },

    async assertExists(draftId) {
      await findDraft(draftId);
    },

    async assertStepOpen(draftId, step) {
      const row = await findDraft(draftId);
      assertOpen(row);
      if (!OPEN_STEPS.includes(step)) {
        throw conflict('step_not_available', 'This step is not open yet.');
      }
    },

    async saveStep(draftId, save) {
      const ctx = getContext();
      const opened = new Map<string, Promise<LandingPageCheck>>();
      const open = (url: string) => {
        const check = opened.get(url) ?? openPage(url);
        opened.set(url, check);
        return check;
      };
      for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
        const row = await findDraft(draftId);
        assertOpen(row);
        const { steps, validation, media } = await prepare(row, save, open);
        const saved = await ctx.db.$transaction(async (tx) => {
          const written = await tx.campaignDraft.updateMany({
            where: { id: row.id, version: row.version, status: 'draft', deletedAt: null },
            data: {
              steps,
              validation,
              schemaVersion: CAMPAIGN_DRAFT_SCHEMA_VERSION,
              version: { increment: 1 },
              contentVersion: { increment: 1 },
            },
          });
          if (written.count !== 1) return false;
          await recordActivity(
            'campaign_draft.step_saved',
            { type: 'campaign_draft', id: row.id },
            null,
            {
              step: save.step,
              fields: Object.keys(save.input),
              stepStatuses: {
                campaign: statusOf(validation.campaign),
                adSet: statusOf(validation.ad_set),
                ad: statusOf(validation.ad),
                leadCollection: statusOf(validation.lead_collection),
              },
            },
            tx,
          );
          // With any step: an image still being prepared at the last save may be ready now.
          if (steps.ad !== undefined) {
            const picked = save.step === 'ad' ? save.input : {};
            const { data } = steps.ad;
            const images = data.format === 'single_video' ? picked.video?.thumbnail : picked.cards;
            await queueAdImages(tx, row, data, media, images !== undefined);
            await queueAdVideo(tx, row, data, media, picked.video !== undefined, now());
          }
          return true;
        });
        if (saved) return toView(await findDraft(draftId));
      }
      throw draftChanged();
    },

    async keepPolicyCheck(draftId, { texts, flags, checkedAt }) {
      await keepResult(
        draftId,
        { policyCheck: { checkedAt, textsHash: adTextsHash(texts), flags } },
        { action: 'campaign_draft.policy_checked', metadata: { flags: flags.length } },
      );
    },

    async recheck(draftId) {
      const row = await findDraft(draftId);
      assertOpen(row);
      const url = landingPageOf(stepsOf(row));
      const landingPage = url === undefined ? null : await openPage(url);
      await keepResult(draftId, landingPage === null ? {} : { landingPage }, {
        action: 'campaign_draft.checked',
        metadata: { landingPage: landingPage?.result ?? null },
      });
      return toView(await findDraft(draftId));
    },

    async launchPlan(draftId, { openPage: open, startsAt }) {
      const row = await findDraft(draftId);
      const url = open ? landingPageOf(stepsOf(row)) : undefined;
      const landingPage = url === undefined ? undefined : await openPage(url);
      // A start that came while the campaign was being made is not "in the past".
      const at = now();
      const checkAt = startsAt !== undefined && startsAt !== null && startsAt < at ? startsAt : at;
      const { steps, adSet, connection, facts, leads, checks, checklist } = await evaluate(row, {
        at: checkAt,
        ...(startsAt === undefined ? {} : { startsAt }),
        ...(landingPage === undefined ? {} : { landingPage }),
      });
      const instantForm = leads.method === 'instant_form' ? facts.leadForm : null;
      return {
        draft: row,
        steps,
        adSet,
        checklist,
        pageExternalId: instantForm?.pageExternalId ?? connection.defaultPage?.externalId ?? null,
        pixelExternalId:
          (connection.pixels.find((p) => p.receivesEvents) ?? connection.pixels[0])?.externalId ??
          null,
        leadFormExternalId: instantForm?.metaFormId ?? null,
        leadIssues: checks.leadCollection.issues,
      };
    },

    async remove(draftId) {
      const row = await findDraft(draftId);
      assertOpen(row);
      await db().$transaction(async (tx) => {
        const deleted = await tx.campaignDraft.updateMany({
          where: { id: row.id, status: 'draft', deletedAt: null },
          data: { deletedAt: now(), version: { increment: 1 } },
        });
        if (deleted.count !== 1) throw new NotFoundError();
        await recordActivity(
          'campaign_draft.deleted',
          { type: 'campaign_draft', id: row.id },
          null,
          {},
          tx,
        );
      });
    },

    async videoThumbnails(draftId) {
      const row = await findDraft(draftId);
      const mediaId = stepsOf(row).ad?.data.video?.mediaId;
      const data = mediaId === undefined ? null : await thumbnailsOf(row, mediaId);
      if (data === null) {
        throw conflict(
          'video_not_ready',
          mediaId === undefined
            ? 'Choose a video first.'
            : 'Facebook is still preparing the video. Its pictures are here as soon as it is ready.',
        );
      }
      return { data, nextCursor: null };
    },

    async searchLocations(draftId, query) {
      const row = await findDraft(draftId);
      const types = SEARCHABLE_LOCATION_TYPES.filter((t) => query.types?.includes(t) ?? true);
      const key = `${scope(row)}${types.join(',')}|${query.countryCode ?? ''}|${query.q.toLowerCase()}`;
      const cached = locationSearches.get(key);
      if (cached !== undefined) return { data: cached, nextCursor: null };
      const found = await withMeta((token, client) =>
        searchLocations(client, token, row.adAccountExternalId, {
          q: query.q,
          types,
          countryCode: query.countryCode,
        }),
      ).catch((error: unknown) => {
        throw metaCallError(error);
      });
      for (const l of found) foundLocations.set(`${scope(row)}${l.type}:${l.key}`, l);
      locationSearches.set(key, found);
      return { data: found, nextCursor: null };
    },

    async searchInterests(draftId, q) {
      const row = await findDraft(draftId);
      const key = `${scope(row)}${q.toLowerCase()}`;
      const cached = interestSearches.get(key);
      if (cached !== undefined) return { data: cached, nextCursor: null };
      const found = await withMeta((token, client) =>
        searchInterests(client, token, row.adAccountExternalId, q),
      ).catch((error: unknown) => {
        throw metaCallError(error);
      });
      for (const { id, name } of found) foundInterests.set(scope(row) + id, { id, name });
      interestSearches.set(key, found);
      return { data: found, nextCursor: null };
    },

    async savedAudiences(draftId) {
      const row = await findDraft(draftId);
      const list = await audiencesOf(row).catch((error: unknown) => {
        throw metaCallError(error);
      });
      return {
        data: list.map((audience) => ({
          id: audience.id,
          name: audience.name,
          sizeLowerBound: audience.lowerBound,
          sizeUpperBound: audience.upperBound,
        })),
        nextCursor: null,
      };
    },

    async estimate(draftId) {
      const none = (status: AudienceEstimate['status']): AudienceEstimate => ({
        status,
        lowerBound: null,
        upperBound: null,
      });
      const row = await findDraft(draftId);
      const steps = stepsOf(row);
      const facts = await factsFor(row, steps, null);
      const { adSet: check } = checkSteps(steps, facts);
      if (steps.ad_set === undefined || !audienceIsReady(check)) return none('audience_incomplete');
      const data = withCurrentAddress(steps.ad_set.data, facts.businessAddress);
      try {
        if (data.savedAudience !== null) {
          // Meta's own rough size of the saved audience.
          const id = data.savedAudience.id;
          const audience = (await audiencesOf(row)).find((a) => a.id === id);
          return audience === undefined ||
            audience.lowerBound === null ||
            audience.upperBound === null
            ? none('no_estimate')
            : {
                status: 'ready',
                lowerBound: audience.lowerBound,
                upperBound: audience.upperBound,
              };
        }
        const spec = targetingSpecOf({
          ...data,
          platforms: data.placements.mode === 'manual' ? data.placements.platforms : null,
        });
        const key = scope(row) + JSON.stringify(spec);
        const cached = estimates.get(key);
        if (cached !== undefined) return cached;
        const reach = await withMeta((token, client) =>
          readReachEstimate(client, token, row.adAccountExternalId, spec),
        );
        const estimate: AudienceEstimate =
          reach === null ? none('no_estimate') : { status: 'ready', ...reach };
        estimates.set(key, estimate);
        return estimate;
      } catch (error) {
        // An estimate never blocks anything (contract): no error for Meta's troubles.
        if (isMetaTrouble(error)) return none('unavailable');
        throw error;
      }
    },
  };
  return service;
}
