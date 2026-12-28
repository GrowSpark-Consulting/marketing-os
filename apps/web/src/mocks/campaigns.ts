/**
 * MSW handlers for campaign drafts and targeting (contracts shared/campaign-drafts.ts). A draft is
 * stored as people filled it in and checked again on every read, as the API does.
 */
import {
  CAMPAIGN_DRAFT_LIMITS as LIMITS,
  CAMPAIGN_GOALS,
  audienceEstimateSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  createCampaignDraftRequestSchema,
  interestSearchResultSchema,
  listCampaignDraftsQuerySchema,
  locationSearchResultSchema,
  saveAdSetStepRequestSchema,
  saveCampaignStepRequestSchema,
  savedAudienceListSchema,
  searchInterestsQuerySchema,
  searchLocationsQuerySchema,
  type CampaignDraft,
  type CampaignDraftSummary,
  type CampaignStepData,
  type ConnectedAsset,
  type DraftLocation,
  type LocationSearchResult,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { wallTimeToUtc } from '@/lib/format';
import {
  authenticate,
  idempotent,
  requireBusiness,
  requirePermission,
  type Auth,
} from './accounts';
import { actorFor, getMockBrain, hasAcceptedValue } from './brain-state';
import {
  NOT_STARTED,
  checkAdSet,
  checkCampaign,
  targetingRulesOf,
  type StoredAdSet,
} from './campaign-rules';
import { getMockMetaAssets, getMockMetaConnection } from './connections';
import { pageOf } from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import {
  MockApiError,
  conflict,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
} from './respond';

const DRAFTS = `${API_BASE_URL}/api/v1/businesses/:businessId/campaign-drafts`;
const DRAFT = `${DRAFTS}/:draftId`;

type AdAccount = Extract<ConnectedAsset, { kind: 'ad_account' }>;
type Saved<T> = { data: T; savedAt: string };
export type MockCampaignDraft = {
  id: string;
  businessId: string;
  status: CampaignDraft['status'];
  adAccountId: string;
  campaign: Saved<CampaignStepData> | null;
  adSet: Saved<StoredAdSet> | null;
  createdBy: CampaignDraft['createdBy'];
  createdAt: string;
  updatedAt: string;
};
type MockDbWithCampaigns = MockDb & { campaignDrafts?: MockCampaignDraft[] };

export function mockCampaignDrafts(db: MockDb): MockCampaignDraft[] {
  return ((db as MockDbWithCampaigns).campaignDrafts ??= []);
}

const EMPTY_CAMPAIGN: CampaignStepData = {
  name: null,
  goal: null,
  specialAdCategories: null,
  budgetType: null,
  budgetLevel: 'campaign',
};
const EMPTY_AD_SET: StoredAdSet = {
  locations: [],
  ageMin: LIMITS.ageMin,
  ageMax: LIMITS.ageMax,
  gender: 'all',
  interests: [],
  savedAudience: null,
  placements: { mode: 'automatic' },
  budget: null,
  startsAt: null,
  endsAt: null,
};

// ---- What Facebook would find ------------------------------------------------------------------------

type Place = LocationSearchResult['data'][number];
const india = (type: Place['type'], key: string, name: string, region: string | null): Place => ({
  type,
  key,
  name,
  region,
  countryCode: 'IN',
  countryName: 'India',
});
const PLACES: readonly Place[] = [
  india('country', 'IN', 'India', null),
  india('region', '1744', 'Tamil Nadu', null),
  india('region', '1738', 'Karnataka', null),
  india('city', '1018395', 'Chennai', 'Tamil Nadu'),
  india('city', '1018396', 'Coimbatore', 'Tamil Nadu'),
  india('city', '1011632', 'Bengaluru', 'Karnataka'),
  india('zip', 'IN:600001', '600001', 'Tamil Nadu'),
  india('zip', 'IN:600017', '600017', 'Tamil Nadu'),
];
const INTERESTS = [
  { id: '6003107902433', name: 'Dentistry', path: ['Interests', 'Health', 'Dentistry'] },
  { id: '6003384248805', name: 'Fitness and wellness', path: ['Interests', 'Fitness'] },
  { id: '6003306084421', name: 'Yoga', path: ['Interests', 'Fitness and wellness', 'Yoga'] },
];
const AUDIENCES = [
  {
    id: '23850000000000001',
    name: 'Website visitors, 30 days',
    sizeLowerBound: 1200,
    sizeUpperBound: 1500,
  },
];

const refuse = (path: string, code: string, message: string) =>
  new MockApiError(400, 'VALIDATION_ERROR', 'The campaign draft is invalid.', {
    issues: [{ path, code, message }],
  });

// ---- The draft as the API shows it ---------------------------------------------------------------------

export function adAccountOf(row: MockCampaignDraft): AdAccount {
  const account = getMockMetaAssets(row.businessId).assets.find(
    (asset) => asset.id === row.adAccountId,
  );
  if (account?.kind !== 'ad_account') throw notFound();
  return account;
}

function checksOf(db: MockDb, row: MockCampaignDraft, account: AdAccount) {
  const campaign = row.campaign?.data ?? EMPTY_CAMPAIGN;
  return {
    campaign: row.campaign === null ? NOT_STARTED : checkCampaign(campaign),
    adSet:
      row.adSet === null
        ? NOT_STARTED
        : checkAdSet(row.adSet.data, campaign, {
            currency: account.currency,
            timezone: account.timezone ?? 'Asia/Kolkata',
            hasAddress: hasAcceptedValue(getMockBrain(db, row.businessId), 'locations.address'),
            now: Date.now(),
          }),
  };
}

function toDraft(db: MockDb, row: MockCampaignDraft, business: MockBusiness): CampaignDraft {
  const account = adAccountOf(row);
  const currency = account.currency;
  const timezone = account.timezone ?? 'Asia/Kolkata';
  const campaign = row.campaign?.data ?? EMPTY_CAMPAIGN;
  const adSet = row.adSet?.data ?? EMPTY_AD_SET;
  const checks = checksOf(db, row, account);
  const utc = (time: string | null) => (time === null ? null : wallTimeToUtc(time, timezone));
  const later = { ...NOT_STARTED, savedAt: null, available: false, data: null };
  return {
    id: row.id,
    status: row.status,
    schemaVersion: 1,
    adAccount: {
      assetId: account.id,
      externalId: account.externalId,
      name: account.name,
      currency,
      timezone,
      warnings: [
        ...(currency === business.currency ? [] : ['currency_mismatch' as const]),
        ...(timezone === business.timezone ? [] : ['timezone_mismatch' as const]),
      ],
    },
    goals: CAMPAIGN_GOALS.map((goal) => ({ goal, available: goal === 'leads' })),
    targetingRules: targetingRulesOf(campaign),
    steps: {
      campaign: { ...checks.campaign, savedAt: row.campaign?.savedAt ?? null, data: campaign },
      adSet: {
        ...checks.adSet,
        savedAt: row.adSet?.savedAt ?? null,
        data: { ...adSet, startsAtUtc: utc(adSet.startsAt), endsAtUtc: utc(adSet.endsAt) },
      },
      payment: later,
      review: later,
    },
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSummary(db: MockDb, row: MockCampaignDraft): CampaignDraftSummary {
  const account = adAccountOf(row);
  const checks = checksOf(db, row, account);
  return {
    id: row.id,
    status: row.status,
    name: row.campaign?.data.name ?? null,
    goal: row.campaign?.data.goal ?? null,
    adAccount: { externalId: account.externalId, name: account.name },
    stepStatuses: { campaign: checks.campaign.status, adSet: checks.adSet.status },
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---- Saving a step ---------------------------------------------------------------------------------------

/** The input's fields over the saved ones; a field left out keeps its value. */
function merge<T extends object>(saved: T, input: object): T {
  const given = Object.entries(input).filter(([, value]) => value !== undefined);
  return { ...saved, ...Object.fromEntries(given) };
}

function saveCampaign(row: MockCampaignDraft, body: unknown, savedAt: string): void {
  const input = parseInput(saveCampaignStepRequestSchema, body);
  if (input.goal !== undefined && input.goal !== null && input.goal !== 'leads') {
    throw refuse('goal', 'goal_not_available', 'This goal is not available yet.');
  }
  row.campaign = { data: merge(row.campaign?.data ?? EMPTY_CAMPAIGN, input), savedAt };
}

function saveAdSet(db: MockDb, row: MockCampaignDraft, body: unknown, savedAt: string): void {
  const { locations, interests, savedAudience, ...input } = parseInput(
    saveAdSetStepRequestSchema,
    body,
  );
  const data = merge(row.adSet?.data ?? EMPTY_AD_SET, input);
  if (locations !== undefined) {
    const address = getMockBrain(db, row.businessId).fields['locations.address']?.value;
    data.locations = (locations ?? []).map((location, index): DraftLocation => {
      if (location.type === 'business_address') {
        return {
          type: location.type,
          key: null,
          name: typeof address === 'string' ? address : '',
          region: null,
          countryCode: 'IN',
          radiusKm: location.radiusKm,
        };
      }
      const place = PLACES.find((p) => p.type === location.type && p.key === location.key);
      if (place === undefined) {
        throw refuse(`locations.${String(index)}`, 'unknown_location', 'Unknown place.');
      }
      const { countryName: _, ...known } = place;
      return { ...known, radiusKm: location.type === 'city' ? (location.radiusKm ?? null) : null };
    });
  }
  if (interests !== undefined) {
    data.interests = (interests ?? []).map(({ id }, index) => {
      const known = INTERESTS.find((interest) => interest.id === id);
      if (known === undefined) {
        throw refuse(`interests.${String(index)}.id`, 'unknown_interest', 'Unknown interest.');
      }
      return { id, name: known.name };
    });
  }
  if (savedAudience !== undefined) {
    const known = AUDIENCES.find((audience) => audience.id === savedAudience?.id);
    if (savedAudience !== null && known === undefined) {
      throw refuse('savedAudience.id', 'unknown_saved_audience', 'Unknown audience.');
    }
    data.savedAudience = known === undefined ? null : { id: known.id, name: known.name };
  }
  row.adSet = { data, savedAt };
}

// ---- Handlers --------------------------------------------------------------------------------------------

type DraftParams = { businessId: string; draftId: string };
type Context = { db: MockDb; auth: Auth; business: MockBusiness; row: MockCampaignDraft };

/** Finds the draft of a member who may change drafts (or only read them), then runs the handler. */
export function withDraft(
  access: 'read' | 'write',
  run: (context: Context, request: Request) => Response | Promise<Response>,
) {
  return ({ request, params }: { request: Request; params: DraftParams }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (access === 'write') requirePermission(role, 'drafts.write');
      const row = mockCampaignDrafts(db).find(
        (draft) => draft.id === params.draftId && draft.businessId === business.id,
      );
      if (row === undefined) throw notFound();
      return run({ db, auth, business, row }, request);
    });
}

const answer = ({ db, row, business }: Context) =>
  ok(campaignDraftSchema, toDraft(db, row, business));
const queryOf = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
const matches = (name: string, q: string) => name.toLowerCase().includes(q.toLowerCase());

export const campaignHandlers = [
  http.get<{ businessId: string }>(DRAFTS, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const query = parseInput(listCampaignDraftsQuerySchema, queryOf(request));
      const rows = mockCampaignDrafts(db)
        .filter(
          (row) =>
            row.businessId === business.id &&
            (query.status === undefined || row.status === query.status),
        )
        .reverse();
      const { page, nextCursor } = pageOf(rows, query.cursor, query.limit);
      return ok(campaignDraftListSchema, {
        data: page.map((row) => toSummary(db, row)),
        nextCursor,
      });
    }),
  ),

  http.post<{ businessId: string }>(DRAFTS, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'drafts.write');
      const input = parseInput(createCampaignDraftRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const { status } = getMockMetaConnection(business.id);
        if (status !== 'active' && status !== 'expiring') {
          throw conflict('connection_not_active', 'Connect Facebook first.');
        }
        const account = getMockMetaAssets(business.id).assets.find(
          (asset) =>
            asset.kind === 'ad_account' &&
            asset.selected &&
            asset.usable &&
            (input.adAccountId === undefined || asset.id === input.adAccountId),
        );
        if (account === undefined) {
          throw conflict('ad_account_not_selected', 'Choose an ad account first.');
        }
        const now = new Date().toISOString();
        const row: MockCampaignDraft = {
          id: uuidv7(),
          businessId: business.id,
          status: 'draft',
          adAccountId: account.id,
          campaign:
            input.name === undefined
              ? null
              : { data: { ...EMPTY_CAMPAIGN, name: input.name }, savedAt: now },
          adSet: null,
          createdBy: actorFor(db, auth.userId),
          createdAt: now,
          updatedAt: now,
        };
        mockCampaignDrafts(db).push(row);
        saveMockDb();
        return ok(campaignDraftSchema, toDraft(db, row, business), 201);
      });
    }),
  ),

  http.get<DraftParams>(
    DRAFT,
    withDraft('read', (context) => answer(context)),
  ),

  http.delete<DraftParams>(
    DRAFT,
    withDraft('write', ({ db, row }) => {
      if (row.status === 'submitted') throw conflict('draft_submitted', 'Already submitted.');
      const rows = mockCampaignDrafts(db);
      rows.splice(rows.indexOf(row), 1);
      saveMockDb();
      return noContent();
    }),
  ),

  http.patch<DraftParams & { step: string }>(`${DRAFT}/steps/:step`, (info) =>
    withDraft('write', async (context, request) => {
      const { db, row } = context;
      if (row.status === 'submitted') throw conflict('draft_submitted', 'Already submitted.');
      const { step } = info.params;
      if (step === 'payment' || step === 'review') {
        throw conflict('step_not_available', 'This step is not open yet.');
      }
      const body = await readBody(request);
      const savedAt = new Date().toISOString();
      if (step === 'campaign') saveCampaign(row, body, savedAt);
      else if (step === 'ad_set') saveAdSet(db, row, body, savedAt);
      else throw notFound();
      row.updatedAt = savedAt;
      saveMockDb();
      return answer(context);
    })(info),
  ),

  http.get<DraftParams>(
    `${DRAFT}/targeting/locations`,
    withDraft('write', (_, request) => {
      const { q } = parseInput(searchLocationsQuerySchema, queryOf(request));
      const data = PLACES.filter((place) => matches(place.name, q));
      return ok(locationSearchResultSchema, { data, nextCursor: null });
    }),
  ),
  http.get<DraftParams>(
    `${DRAFT}/targeting/interests`,
    withDraft('write', (_, request) => {
      const { q } = parseInput(searchInterestsQuerySchema, queryOf(request));
      const data = INTERESTS.filter((interest) => matches(interest.name, q));
      return ok(interestSearchResultSchema, { data, nextCursor: null });
    }),
  ),
  http.get<DraftParams>(
    `${DRAFT}/targeting/saved-audiences`,
    withDraft('write', () => ok(savedAudienceListSchema, { data: AUDIENCES, nextCursor: null })),
  ),
  http.get<DraftParams>(
    `${DRAFT}/audience-estimate`,
    withDraft('write', ({ row }) => {
      const data = row.adSet?.data;
      const chosen =
        data !== undefined && (data.locations.length > 0 || data.savedAudience !== null);
      return ok(
        audienceEstimateSchema,
        chosen
          ? { status: 'ready', lowerBound: 120_000, upperBound: 150_000 }
          : { status: 'audience_incomplete', lowerBound: null, upperBound: null },
      );
    }),
  ),
];
