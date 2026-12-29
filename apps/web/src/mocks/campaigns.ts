/**
 * MSW handlers for campaign drafts, targeting, AI help and the checklist (contracts
 * shared/campaign-drafts.ts, campaign-ad-steps.ts, campaign-checklist.ts). A draft is stored as people
 * filled it in and checked again on every read, as the API does. A landing page address with
 * "missing" in it is not found, one with "slow" takes long and does not open. What happens after a submit
 * is in campaign-publishing.ts.
 */
import {
  CAMPAIGN_DRAFT_LIMITS as LIMITS,
  CAMPAIGN_GOALS,
  adCopySchema,
  adPolicyCheckSchema,
  adVideoThumbnailListSchema,
  audienceEstimateSchema,
  audienceSuggestionsSchema,
  campaignDraftListSchema,
  campaignDraftSchema,
  campaignSchema,
  createCampaignDraftRequestSchema,
  interestSearchResultSchema,
  listCampaignDraftsQuerySchema,
  locationSearchResultSchema,
  saveAdSetStepRequestSchema,
  saveAdStepRequestSchema,
  saveCampaignStepRequestSchema,
  saveLeadCollectionStepRequestSchema,
  savedAudienceListSchema,
  submitCampaignDraftServerSchema,
  searchInterestsQuerySchema,
  searchLocationsQuerySchema,
  writeAdCopyRequestSchema,
  type AdCard,
  type AdPolicyCheckResult,
  type AdVideoThumbnailList,
  type CampaignDraft,
  type CampaignDraftSummary,
  type CampaignStepData,
  type ConnectedAsset,
  type DraftLocation,
  type LocationSearchResult,
  type SaveAdStepRequest,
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
import { getMockAi } from './ai';
import { actorFor, getMockBrain, hasAcceptedValue } from './brain-state';
import {
  buttonsFor,
  checkAd,
  checkLeadCollection,
  checklistOf,
  type LandingPageResult,
  type StoredAd,
  type StoredLeadCollection,
  type VideoFacts,
} from './campaign-ad-rules';
import { settleCampaigns, submitMockDraft, toMockCampaign } from './campaign-publishing';
import {
  NOT_STARTED,
  checkAdSet,
  checkCampaign,
  targetingRulesOf,
  type StoredAdSet,
} from './campaign-rules';
import { getMockMetaAssets, getMockMetaConnection, getMockMetaDefaults } from './connections';
import { pageOf } from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import { getMockLeadForms } from './lead-forms';
import { getMockMedia } from './media';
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
import { getMockSpendLimit } from './spend-limits';

const DRAFTS = `${API_BASE_URL}/api/v1/businesses/:businessId/campaign-drafts`;
const DRAFT = `${DRAFTS}/:draftId`;

type AdAccount = Extract<ConnectedAsset, { kind: 'ad_account' }>;
type Saved<T> = { data: T; savedAt: string };
export type MockCampaignDraft = {
  id: string;
  businessId: string;
  status: CampaignDraft['status'];
  /** The campaign it was submitted as; null while it is a draft. */
  campaignId: string | null;
  adAccountId: string;
  campaign: Saved<CampaignStepData> | null;
  adSet: Saved<StoredAdSet> | null;
  ad: Saved<StoredAd> | null;
  leadCollection: Saved<StoredLeadCollection> | null;
  /** Images Facebook answered about; one not here is sent a few seconds after the save. */
  images: Record<string, AdCard['imageStatus']>;
  /** When the video was last sent; worked out from it: waiting, then processing, then ready. */
  videoSentAt?: string;
  /** What Facebook said about the video, in place of the time (for tests). */
  videoFacts?: VideoFacts;
  landingPage: { url: string; result: LandingPageResult } | null;
  policy: (AdPolicyCheckResult & { texts: string }) | null;
  createdBy: CampaignDraft['createdBy'];
  /** Goes up with every saved change, and when the draft opens again. */
  version: number;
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

const EMPTY_AD: StoredAd = {
  format: null,
  cards: [],
  video: null,
  primaryText: null,
  headline: null,
  description: null,
  callToAction: null,
};
const EMPTY_LEAD_COLLECTION: StoredLeadCollection = {
  method: null,
  leadFormId: null,
  landingPageUrl: null,
};
/** How long an image takes to reach Facebook. */
const IMAGE_SENT_MS = 4_000;
/** How long a video takes to reach Facebook, and until it is prepared. */
const VIDEO_SENT_MS = 4_000;
const VIDEO_READY_MS = 12_000;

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

const imageStatusOf =
  (row: MockCampaignDraft) =>
  (id: string): AdCard['imageStatus'] =>
    row.images[id] ??
    (row.ad !== null && Date.now() - Date.parse(row.ad.savedAt) > IMAGE_SENT_MS
      ? 'sent'
      : 'waiting');
function videoFactsOf(row: MockCampaignDraft): VideoFacts | null {
  if (!row.ad?.data.video) return null;
  if (row.videoFacts !== undefined) return row.videoFacts;
  const age = row.videoSentAt === undefined ? 0 : Date.now() - Date.parse(row.videoSentAt);
  return {
    videoStatus: age < VIDEO_SENT_MS ? 'waiting' : age < VIDEO_READY_MS ? 'processing' : 'ready',
    reason: null,
  };
}
/** The pictures Facebook would make from a video. */
export const MOCK_THUMBNAILS: AdVideoThumbnailList['data'] = [0, 1, 2].map((index) => ({
  id: String(9_000_000_001 + index),
  url: `https://media.example.test/facebook/still-${String(index + 1)}.jpg`,
  width: 1280,
  height: 720,
  preferred: index === 0,
}));
const formOf = (db: MockDb, row: MockCampaignDraft) =>
  getMockLeadForms(db, row.businessId).find(({ id }) => id === row.leadCollection?.data.leadFormId);
/** What the policy check read: the check only counts while this stays the same. */
const textsOf = ({ primaryText, headline, description, cards, format }: StoredAd) =>
  JSON.stringify([
    primaryText,
    headline,
    description,
    // A video ad does not show the cards.
    (format === 'single_video' ? [] : cards).flatMap((card) =>
      [card.headline, card.description].filter((text) => text !== null),
    ),
  ]);

function checksOf(db: MockDb, row: MockCampaignDraft, account: AdAccount) {
  const campaign = row.campaign?.data ?? EMPTY_CAMPAIGN;
  const buttons = buttonsFor(row.leadCollection?.data.method ?? null);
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
            limit: getMockSpendLimit(db, row.businessId, account.externalId),
          }),
    ad:
      row.ad === null
        ? NOT_STARTED
        : checkAd(row.ad.data, buttons, getMockMedia, imageStatusOf(row), videoFactsOf(row)),
    leadCollection:
      row.leadCollection === null
        ? NOT_STARTED
        : checkLeadCollection(row.leadCollection.data, formOf(db, row)),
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
  const ad = row.ad?.data ?? EMPTY_AD;
  const lead = row.leadCollection?.data ?? EMPTY_LEAD_COLLECTION;
  const form = formOf(db, row);
  const { assets } = getMockMetaAssets(row.businessId);
  const pageId = form?.page.assetId ?? getMockMetaDefaults(row.businessId).pageId;
  const policy = row.policy !== null && row.policy.texts === textsOf(ad) ? row.policy : null;
  return {
    id: row.id,
    status: row.status,
    campaignId: row.campaignId,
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
      ad: {
        ...checks.ad,
        savedAt: row.ad?.savedAt ?? null,
        available: true,
        data: {
          ...ad,
          cards: ad.cards.map((card) => ({
            ...card,
            imageStatus: imageStatusOf(row)(card.mediaId),
          })),
          video: ad.video && {
            ...ad.video,
            ...(videoFactsOf(row) ?? { videoStatus: 'waiting', reason: null }),
            ...{ durationMs: null, width: null, height: null },
          },
        },
        callToActions: buttonsFor(lead.method),
        policyCheck: policy === null ? null : { checkedAt: policy.checkedAt, flags: policy.flags },
      },
      leadCollection: {
        ...checks.leadCollection,
        savedAt: row.leadCollection?.savedAt ?? null,
        available: true,
        data: {
          method: lead.method,
          landingPageUrl: lead.landingPageUrl,
          leadForm:
            form === undefined
              ? null
              : {
                  id: form.id,
                  name: form.name,
                  pageExternalId: form.page.externalId,
                  privacyPolicyUrl: form.privacyPolicy?.url ?? null,
                },
        },
        methods: [
          { method: 'instant_form', available: true },
          { method: 'landing_page', available: true },
          { method: 'whatsapp_chat', available: false },
        ],
      },
      payment: later,
      review: later,
    },
    checklist: checklistOf({
      steps: checks,
      campaign,
      ad,
      video: videoFactsOf(row),
      method: lead.method,
      form,
      account,
      page: assets.find(({ id, selected, usable }) => id === pageId && selected && usable),
      hasPixel: assets.some(({ kind, selected, usable }) => kind === 'pixel' && selected && usable),
      limit: getMockSpendLimit(db, row.businessId, account.externalId),
      landingPage: row.landingPage?.url === lead.landingPageUrl ? row.landingPage.result : null,
      policyFlags: policy?.flags ?? null,
    }),
    version: row.version,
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
    stepStatuses: {
      campaign: checks.campaign.status,
      adSet: checks.adSet.status,
      ad: checks.ad.status,
      leadCollection: checks.leadCollection.status,
    },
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

/** A thumbnail left out stays; another video clears it. */
function mergeVideo(
  row: MockCampaignDraft,
  { mediaId, thumbnail }: NonNullable<SaveAdStepRequest['video']>,
): NonNullable<StoredAd['video']> {
  const saved = row.ad?.data.video;
  const before = saved?.mediaId === mediaId ? saved : null;
  const unknownMedia = (path: string, what: string) =>
    refuse(path, 'unknown_media', `This ${what} is not in your media library. Choose another one.`);
  if (before === null && getMockMedia(mediaId) === undefined) {
    throw unknownMedia('video.mediaId', 'video');
  }
  if (thumbnail === undefined) return { mediaId, thumbnail: before?.thumbnail ?? null };
  if (thumbnail === null || JSON.stringify(thumbnail) === JSON.stringify(before?.thumbnail)) {
    return { mediaId, thumbnail };
  }
  if (thumbnail.source === 'media') {
    if (getMockMedia(thumbnail.mediaId) === undefined) {
      throw unknownMedia('video.thumbnail.mediaId', 'image');
    }
  } else if (
    before === null ||
    videoFactsOf(row)?.videoStatus !== 'ready' ||
    !MOCK_THUMBNAILS.some(({ id }) => id === thumbnail.id)
  ) {
    throw refuse(
      'video.thumbnail.id',
      'unknown_thumbnail',
      'Facebook does not offer this picture for the video. Load the list again.',
    );
  }
  return { mediaId, thumbnail };
}

function saveAd(row: MockCampaignDraft, body: unknown, savedAt: string): void {
  const { cards, video, ...input } = parseInput(saveAdStepRequestSchema, body);
  const data = merge(row.ad?.data ?? EMPTY_AD, input);
  if (cards !== undefined) {
    data.cards = (cards ?? []).map((card, index) => {
      if (getMockMedia(card.mediaId) === undefined) {
        throw refuse(`cards.${String(index)}.mediaId`, 'unknown_media', 'Unknown image.');
      }
      return {
        mediaId: card.mediaId,
        headline: card.headline ?? null,
        description: card.description ?? null,
      };
    });
    // Saving the images again tries the refused ones once more.
    row.images = {};
  }
  if (video !== undefined) {
    data.video = video && mergeVideo(row, video);
    // The same video sent again tries a failed one once more; one that works is not sent twice.
    if (
      row.ad?.data.video?.mediaId !== video?.mediaId ||
      row.videoFacts?.videoStatus === 'failed'
    ) {
      delete row.videoFacts;
      row.videoSentAt = savedAt;
    }
  }
  row.ad = { data, savedAt };
}

/** Opens the page as the API does: the address decides what happens. */
async function openPage(row: MockCampaignDraft): Promise<void> {
  const url = row.leadCollection?.data.landingPageUrl ?? null;
  if (url === null) return;
  const slow = url.includes('slow');
  if (slow) await delay(3_000);
  row.landingPage = {
    url,
    result: slow ? 'unreachable' : url.includes('missing') ? 'not_found' : 'ok',
  };
}

async function saveLeadCollection(
  db: MockDb,
  row: MockCampaignDraft,
  body: unknown,
  savedAt: string,
): Promise<void> {
  const input = parseInput(saveLeadCollectionStepRequestSchema, body);
  if (input.method === 'whatsapp_chat') {
    throw refuse('method', 'method_not_available', 'Not available yet.');
  }
  if (
    typeof input.leadFormId === 'string' &&
    !getMockLeadForms(db, row.businessId).some(({ id }) => id === input.leadFormId)
  ) {
    throw refuse('leadFormId', 'unknown_lead_form', 'Unknown lead form.');
  }
  row.leadCollection = {
    data: merge(row.leadCollection?.data ?? EMPTY_LEAD_COLLECTION, input),
    savedAt,
  };
  if (input.landingPageUrl !== undefined) await openPage(row);
}

// ---- AI help -----------------------------------------------------------------------------------------------

const AD_COPY = [
  {
    primaryText:
      'Your family’s smile, in gentle hands. Check-ups, cleaning and braces in Chennai. Book your first visit today.',
    headline: 'Gentle dental care nearby',
    callToAction: 'sign_up',
    why: 'Families look for a kind dentist close to home.',
  },
  {
    primaryText:
      'A dental check-up takes 30 minutes and saves a lot of trouble later. Choose a time that suits you.',
    headline: 'Check-up in 30 minutes',
    callToAction: 'learn_more',
    why: 'Says how little time it takes, which is what working parents ask first.',
  },
  {
    primaryText: 'Children under 12 get a free check-up this month. Bring the whole family along.',
    headline: 'Free check-up for children',
    callToAction: 'get_quote',
    why: 'Uses your own offer, which gives people a reason to act now.',
  },
] as const;

/** The checks and the credits of an AI route; the answer is replayed for a repeated key. */
function withAi(run: (context: Context, input: unknown) => { body: Response; credits: number }) {
  return withDraft('write', async (context, request) => {
    const { auth, db, row } = context;
    const input = await readBody(request);
    return idempotent(request, auth, db, () => {
      if (row.status === 'submitted') throw conflict('draft_submitted', 'Already submitted.');
      const ai = getMockAi(db);
      if (ai.paused || process.env.NEXT_PUBLIC_MOCK_AI_PAUSED === '1') {
        throw new MockApiError(503, 'SERVICE_UNAVAILABLE', 'AI is paused.', {
          reason: 'ai_paused',
        });
      }
      const { body, credits } = run(context, input);
      ai.usage.push({
        businessId: row.businessId,
        task: 'content.everyday',
        credits,
        at: new Date().toISOString(),
      });
      saveMockDb();
      return body;
    });
  });
}

function requireBrain(db: MockDb, businessId: string): void {
  const brain = getMockBrain(db, businessId);
  if (!hasAcceptedValue(brain, 'profile.description')) {
    throw conflict('brain_too_empty', 'The Business Brain says too little to write from.');
  }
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
      settleCampaigns(db, business.id);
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
      settleCampaigns(db, business.id);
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
          campaignId: null,
          adAccountId: account.id,
          campaign:
            input.name === undefined
              ? null
              : { data: { ...EMPTY_CAMPAIGN, name: input.name }, savedAt: now },
          adSet: null,
          ad: null,
          leadCollection: null,
          images: {},
          landingPage: null,
          policy: null,
          createdBy: actorFor(db, auth.userId),
          version: 1,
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
      else if (step === 'ad') saveAd(row, body, savedAt);
      else if (step === 'lead_collection') await saveLeadCollection(db, row, body, savedAt);
      else throw notFound();
      row.updatedAt = savedAt;
      row.version += 1;
      saveMockDb();
      return answer(context);
    })(info),
  ),

  http.get<DraftParams>(
    `${DRAFT}/video-thumbnails`,
    withDraft('write', ({ row }) => {
      if (videoFactsOf(row)?.videoStatus !== 'ready') {
        throw conflict(
          'video_not_ready',
          row.ad?.data.video
            ? 'Facebook is still preparing the video. Its pictures are here as soon as it is ready.'
            : 'Choose a video first.',
        );
      }
      return ok(adVideoThumbnailListSchema, { data: [...MOCK_THUMBNAILS], nextCursor: null });
    }),
  ),

  http.post<DraftParams>(
    `${DRAFT}/checklist`,
    withDraft('write', async (context) => {
      await openPage(context.row);
      saveMockDb();
      return answer(context);
    }),
  ),

  http.post<DraftParams>(
    `${DRAFT}/submit`,
    withDraft('write', async (context, request) => {
      const { auth, business, db, row } = context;
      const { reason, version } = parseInput(
        submitCampaignDraftServerSchema,
        await readBody(request),
      );
      // As the API does: the landing page is opened once more.
      if (row.status === 'draft') await openPage(row);
      return idempotent(request, auth, db, () => {
        if (version !== row.version) {
          throw conflict(
            'draft_changed',
            'This campaign was changed since you opened it. Load it again, check it, then submit it.',
          );
        }
        const campaign = submitMockDraft(db, auth, business, row, {
          draft: toDraft(db, row, business),
          limit: getMockSpendLimit(db, business.id, adAccountOf(row).externalId),
          reason: reason ?? null,
        });
        return ok(campaignSchema, toMockCampaign(db, campaign), 202);
      });
    }),
  ),

  http.post<DraftParams>(
    `${DRAFT}/ad-copy`,
    withAi(({ db, row }, input) => {
      const { language = 'en' } = parseInput(writeAdCopyRequestSchema, input);
      requireBrain(db, row.businessId);
      return {
        body: ok(adCopySchema, { language, variants: [...AD_COPY], credits: 3 }),
        credits: 3,
      };
    }),
  ),
  http.post<DraftParams>(
    `${DRAFT}/audience-suggestions`,
    withAi(({ db, row }) => {
      requireBrain(db, row.businessId);
      const chennai = { type: 'city', key: '1018395', radiusKm: 25 } as const;
      const dentistry = { id: '6003107902433', name: 'Dentistry' };
      return {
        body: ok(audienceSuggestionsSchema, {
          suggestions: [
            {
              name: 'Parents in Chennai',
              why: 'Your clinic treats families, and parents choose the dentist.',
              locations: [{ ...chennai, name: 'Chennai', region: 'Tamil Nadu', countryCode: 'IN' }],
              interests: [dentistry],
              notFound: ['Besant Nagar'],
              apply: {
                locations: [chennai],
                ageMin: 28,
                ageMax: 50,
                gender: 'all',
                interests: [{ id: dentistry.id }],
                savedAudience: null,
              },
            },
          ],
          credits: 6,
        }),
        credits: 6,
      };
    }),
  ),
  http.post<DraftParams>(
    `${DRAFT}/policy-check`,
    withAi(({ row }) => {
      const data = row.ad?.data;
      if (data === undefined || (data.primaryText ?? data.headline ?? data.description) === null) {
        throw conflict('no_ad_text', 'Write the text of the ad first.');
      }
      const quote = /\bpain[- ]free\b|\bguaranteed\b/i.exec(data.primaryText ?? '')?.[0];
      const checkedAt = new Date().toISOString();
      const flags: AdPolicyCheckResult['flags'] =
        quote === undefined
          ? []
          : [
              {
                topic: 'misleading_claim',
                field: 'primary_text',
                quote,
                reason: 'Facebook may refuse a result that cannot be promised to everyone.',
                suggestion: 'gentle treatment',
              },
            ];
      row.policy = { checkedAt, flags, texts: textsOf(data) };
      return { body: ok(adPolicyCheckSchema, { checkedAt, flags, credits: 1 }), credits: 1 };
    }),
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
