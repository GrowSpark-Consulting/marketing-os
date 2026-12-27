/**
 * The campaign wizard's drafts, steps 1 and 2, and the targeting search (Week 3 plan day 17; V1 plan
 * 3.1; D26, D27). Contract: packages/contracts/src/shared/campaign-drafts.ts. Works on the business of the
 * current request; the API routes check the role first (route registry).
 *
 * - Drafts only: every Meta call here is a read. Nothing is created on Meta before day 19.
 * - A save merges the fields sent into the step, checks steps 1 and 2 again (campaign-rules.ts) and
 *   stores data and problems together. Rules broken are saved and listed; what Meta does not know (a
 *   location, interest or saved audience) is refused.
 * - Meta is asked before the transaction, never inside it. The write then only wins when nobody saved
 *   in between (`version`); otherwise it is merged into the newer draft and tried again.
 * - Meta being down never blocks a save that needs no look-up: the minimum budget is then unknown (a
 *   warning), and the estimate says `unavailable`.
 */
import {
  CAMPAIGN_DRAFT_SCHEMA_VERSION,
  CAMPAIGN_GOALS,
  CAMPAIGN_STEP_ISSUE_CODES,
  CAMPAIGN_STEP_STATUSES,
  CAMPAIGN_STEP_WARNING_CODES,
  adSetStepDataSchema,
  campaignStepDataSchema,
  moneySchema,
  SEARCHABLE_LOCATION_TYPES,
  type AudienceEstimate,
  type CampaignDraft as CampaignDraftView,
  type CampaignDraftSummary,
  type CampaignStep,
  type CampaignStepData,
  type CreateCampaignDraftRequest,
  type DraftLocation,
  type InterestSearchResult,
  type LocationSearchResult,
  type SaveAdSetStepRequest,
  type SaveCampaignStepRequest,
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
  NotFoundError,
  readStoredBrainFields,
  recordActivity,
  ServiceUnavailableError,
  ValidationError,
} from '@marketing-os/core';
import type { CampaignDraft, ConnectedAsset } from '@marketing-os/db';
import { z } from 'zod';
import { userNames } from '../approvals.js';
import { MONTHLY_SPEND_CAP_SETTING, readSetting } from '../settings.js';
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
import type { MetaConnections } from './connections.js';
import { connectionNotActive, metaNotConfigured, metaOutage } from './errors.js';
import { createTtlCache } from './ttl-cache.js';
import { adAccountDetailsSchema } from './views.js';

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
  | { step: 'ad_set'; input: SaveAdSetStepRequest };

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
  remove(draftId: string): Promise<void>;
  searchLocations(draftId: string, query: SearchLocationsQuery): Promise<LocationSearchResult>;
  searchInterests(draftId: string, q: string): Promise<InterestSearchResult>;
  savedAudiences(draftId: string): Promise<SavedAudienceList>;
  estimate(draftId: string): Promise<AudienceEstimate>;
}

// ---- What the JSON columns hold ------------------------------------------------------------------------

const storedAdSetSchema = adSetStepDataSchema.omit({ startsAtUtc: true, endsAtUtc: true });
const isoDate = z.iso.datetime({ offset: false });
const storedStepsSchema = z.object({
  campaign: z.object({ data: campaignStepDataSchema, savedAt: isoDate }).optional(),
  ad_set: z.object({ data: storedAdSetSchema, savedAt: isoDate }).optional(),
});
type StoredSteps = z.infer<typeof storedStepsSchema>;

const storedCheckSchema = z.object({
  status: z.enum(CAMPAIGN_STEP_STATUSES),
  issues: z.array(
    z.object({ path: z.string(), code: z.enum(CAMPAIGN_STEP_ISSUE_CODES), message: z.string() }),
  ),
  warnings: z.array(
    z.object({ path: z.string(), code: z.enum(CAMPAIGN_STEP_WARNING_CODES), message: z.string() }),
  ),
});
const storedMinimumSchema = z.object({
  impressionsMinor: z.int().nonnegative(),
  highFrequencyMinor: z.int().nonnegative(),
  checkedAt: isoDate,
});
type StoredMinimum = z.infer<typeof storedMinimumSchema>;
const storedValidationSchema = z.object({
  campaign: storedCheckSchema.optional(),
  ad_set: storedCheckSchema.optional(),
  minimumBudget: storedMinimumSchema.nullish(),
});

// ---- Refusals ------------------------------------------------------------------------------------------

function refuse(issues: { path: string; code: string; message: string }[]): ValidationError {
  return new ValidationError('The campaign draft is invalid.', { details: { issues } });
}
const conflict = (reason: string, message: string) =>
  new ConflictError(message, { details: { reason } });

/** Meta's errors on a search or look-up, in our words (never Meta's text). */
function metaError(error: unknown): unknown {
  if (!(error instanceof MetaApiError)) return error;
  const outage = metaOutage(error);
  if (outage !== null) return outage;
  if (error.kind === 'permission_missing') {
    return new ConflictError(
      'Facebook refused: Marketing OS is missing a permission on this ad account. Reconnect Facebook, then try again.',
      {
        details: { reason: 'meta_permission_missing', missingPermissions: ['ads_management'] },
        cause: error,
      },
    );
  }
  return new ServiceUnavailableError('Facebook did not answer as expected. Try again shortly.', {
    details: { reason: 'meta_unavailable' },
    cause: error,
  });
}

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

  async function factsFor(
    row: CampaignDraft,
    minimum: StoredMinimum | null,
    goals?: DraftFacts['goals'],
  ): Promise<DraftFacts> {
    const [enabled, cap, address] = await Promise.all([
      goals ?? enabledCampaignGoals(),
      readSetting(MONTHLY_SPEND_CAP_SETTING, moneySchema),
      businessAddress(),
    ]);
    return {
      now: now(),
      timezone: row.adAccountTimezone,
      currency: row.adAccountCurrency,
      goals: enabled,
      minimum,
      monthlyCap: cap ?? null,
      businessAddress: address,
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

  function checkSteps(steps: StoredSteps, facts: DraftFacts) {
    const campaign = steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP;
    return {
      campaign:
        steps.campaign === undefined ? NOT_STARTED : checkCampaignStep(steps.campaign.data, facts),
      adSet:
        steps.ad_set === undefined
          ? NOT_STARTED
          : checkAdSetStep(steps.ad_set.data, campaign, facts),
    };
  }

  async function toView(row: CampaignDraft): Promise<CampaignDraftView> {
    const steps = stepsOf(row);
    const [facts, asset, business, names] = await Promise.all([
      factsFor(row, validationOf(row).minimumBudget ?? null),
      db().connectedAsset.findFirst({
        where: { kind: 'ad_account', externalId: row.adAccountExternalId },
        select: { id: true },
      }),
      db().business.findFirst({ select: { currency: true, timezone: true } }),
      userNames(row.createdByUserId === null ? [] : [row.createdByUserId]),
    ]);
    const campaign = steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP;
    const adSet = withCurrentAddress(
      steps.ad_set?.data ?? EMPTY_AD_SET_STEP,
      facts.businessAddress,
    );
    const { start, end } = scheduleOf(adSet, row.adAccountTimezone);
    const checks = checkSteps(steps, facts);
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
      adAccount: {
        assetId: asset?.id ?? null,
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
        ad: later,
        leadCollection: later,
        payment: later,
        review: later,
      },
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
        throw metaError(error);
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
        throw metaError(error);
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
      throw metaError(error);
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

  /** Data and check of both steps, ready to store. */
  async function prepare(
    row: CampaignDraft,
    save: CampaignStepSave,
  ): Promise<{ steps: StoredSteps; validation: z.infer<typeof storedValidationSchema> }> {
    const steps = stepsOf(row);
    const savedAt = now().toISOString();
    const goals = await enabledCampaignGoals();
    if (save.step === 'campaign') {
      const data = mergeCampaign(steps.campaign?.data ?? EMPTY_CAMPAIGN_STEP, save.input, goals);
      steps.campaign = { data, savedAt };
    } else {
      const data = await mergeAdSet(row, steps.ad_set?.data ?? EMPTY_AD_SET_STEP, save.input);
      steps.ad_set = { data, savedAt };
    }
    const minimum =
      steps.ad_set === undefined || steps.ad_set.data.budget === null
        ? (validationOf(row).minimumBudget ?? null)
        : await minimumFor(row);
    const checks = checkSteps(steps, await factsFor(row, minimum, goals));
    return {
      steps,
      validation: { campaign: checks.campaign, ad_set: checks.adSet, minimumBudget: minimum },
    };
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
              ad: 'not_started',
              leadCollection: 'not_started',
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
      if (step !== 'campaign' && step !== 'ad_set') {
        throw conflict('step_not_available', 'This step is not open yet.');
      }
    },

    async saveStep(draftId, save) {
      const ctx = getContext();
      for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
        const row = await findDraft(draftId);
        assertOpen(row);
        const { steps, validation } = await prepare(row, save);
        const saved = await ctx.db.$transaction(async (tx) => {
          const written = await tx.campaignDraft.updateMany({
            where: { id: row.id, version: row.version, status: 'draft', deletedAt: null },
            data: {
              steps,
              validation,
              schemaVersion: CAMPAIGN_DRAFT_SCHEMA_VERSION,
              version: { increment: 1 },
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
              },
            },
            tx,
          );
          return true;
        });
        if (saved) return toView(await findDraft(draftId));
      }
      throw conflict(
        'draft_changed',
        'Someone else is changing this campaign right now. Reload it and try again.',
      );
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
        throw metaError(error);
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
        throw metaError(error);
      });
      for (const { id, name } of found) foundInterests.set(scope(row) + id, { id, name });
      interestSearches.set(key, found);
      return { data: found, nextCursor: null };
    },

    async savedAudiences(draftId) {
      const row = await findDraft(draftId);
      const list = await audiencesOf(row).catch((error: unknown) => {
        throw metaError(error);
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
      const facts = await factsFor(row, null);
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
