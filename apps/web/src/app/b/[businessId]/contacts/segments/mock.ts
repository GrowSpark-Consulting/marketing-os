/**
 * Mock API of the segment screens, with the API's rules (contracts shared/segments.ts; D35, D47): every member reads and previews,
 * Owner, Admin and Editor change. The mock contacts have no visits, so a rule about them goes by how and when they were added.
 */
import {
  createSegmentRequestSchema,
  listSegmentsQuerySchema,
  previewSegmentRequestSchema,
  segmentCountQuerySchema,
  segmentCountSchema,
  segmentListSchema,
  segmentPreviewSchema,
  segmentSchema,
  segmentSuggestionSchema,
  SEGMENT_LIMITS,
  suggestSegmentRequestSchema,
  updateSegmentRequestSchema,
  type ConsentChannel,
  type ContactSource,
  type Permission,
  type Segment,
  type SegmentCount,
  type SegmentDateCondition,
  type SegmentIssue,
  type SegmentRule,
  type SegmentRules,
  type SegmentSuggestion,
  type TouchSource,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import {
  authenticate,
  idempotent,
  requireBusiness,
  requirePermission,
  type Auth,
} from '@/mocks/accounts';
import { getMockCampaigns } from '@/mocks/campaign-publishing';
import {
  activeFields,
  calendarDayIn,
  getMockContactsData,
  pageOf,
  toListItem,
  type MockContactRecord,
} from '@/mocks/contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from '@/mocks/db';
import {
  conflict,
  handle,
  MockApiError,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
} from '@/mocks/respond';

const BASE = `${API_BASE_URL}/api/v1/businesses/:businessId/contacts/segments`;
type Params = { businessId: string; segmentId: string };

// ---- What is stored ------------------------------------------------------------------------------------------

type Stored = Omit<Segment, 'issues'> & { businessId: string };
type MockDbWithSegments = MockDb & { segments?: Stored[]; segmentsSeeded?: string[] };

const PRESETS: { presetKey: NonNullable<Segment['presetKey']>; name: string; rules: SegmentRules }[] =
  [
    {
      presetKey: 'new_leads_waiting',
      name: 'New leads not contacted in 48 hours',
      rules: {
        match: 'all',
        items: [
          { field: 'lead_status', op: 'is', values: ['new'] },
          { field: 'touch_date', touch: 'last', when: { op: 'not_within', amount: 48, unit: 'hours' } },
        ],
      },
    },
    {
      presetKey: 'recent_customers',
      name: 'Customers in the last 90 days',
      rules: {
        match: 'all',
        items: [{ field: 'customer_since', when: { op: 'within', amount: 90, unit: 'days' } }],
      },
    },
    {
      presetKey: 'meta_leads_this_month',
      name: 'Leads from Meta ads this month',
      rules: {
        match: 'all',
        items: [
          { field: 'touch_source', touch: 'last', op: 'is', values: ['meta_lead_ad'] },
          { field: 'touch_date', touch: 'last', when: { op: 'this_month' } },
        ],
      },
    },
    {
      presetKey: 'inactive_60_days',
      name: 'No activity in 60 days',
      rules: {
        match: 'all',
        items: [{ field: 'last_activity', when: { op: 'not_within', amount: 60, unit: 'days' } }],
      },
    },
  ];

/** The segments of a business, the four ready ones first; tests change them directly. */
export function mockSegments(db: MockDb, businessId: string): Stored[] {
  const store = db as MockDbWithSegments;
  store.segments ??= [];
  store.segmentsSeeded ??= [];
  if (!store.segmentsSeeded.includes(businessId)) {
    store.segmentsSeeded.push(businessId);
    const at = '2026-12-01T04:30:00.000Z';
    for (const preset of PRESETS) {
      const createdBy: Segment['createdBy'] = { type: 'system', userId: null, name: null };
      store.segments.push({
        ...{ id: uuidv7(), businessId, ...preset, createdBy, createdAt: at, updatedAt: at },
      });
    }
  }
  return store.segments.filter((s) => s.businessId === businessId);
}

// ---- Who matches ---------------------------------------------------------------------------------------------

const TOUCH: Record<ContactSource, TouchSource> = {
  manual: 'manual',
  import: 'import',
  form: 'website_form',
  ad_lead: 'meta_lead_ad',
  whatsapp: 'whatsapp',
  email: 'email',
};

function inTime(at: string, when: SegmentDateCondition, timezone: string): boolean {
  const day = calendarDayIn(at, timezone);
  switch (when.op) {
    case 'within':
    case 'not_within': {
      const ms = when.amount * (when.unit === 'hours' ? 3_600_000 : 86_400_000);
      return Date.now() - Date.parse(at) <= ms === (when.op === 'within');
    }
    case 'this_month':
      return day.slice(0, 7) === calendarDayIn(new Date().toISOString(), timezone).slice(0, 7);
    case 'between':
      return (when.from ?? '') <= day && day <= (when.to ?? '9999');
  }
}

function matches(contact: MockContactRecord, rule: SegmentRule, timezone: string): boolean {
  const among = (values: readonly string[], value: string, op: 'is' | 'is_not') =>
    values.includes(value) === (op === 'is');
  switch (rule.field) {
    case 'city':
      return among(
        rule.values.map((city) => city.toLowerCase()),
        (contact.city ?? '').toLowerCase(),
        rule.op,
      );
    case 'tag': {
      const has = (id: string) => contact.tagIds.includes(id);
      if (rule.op === 'all') return rule.tagIds.every(has);
      return rule.tagIds.some(has) === (rule.op === 'any');
    }
    case 'source':
      return among(rule.values, contact.source, rule.op);
    case 'lead_status':
      return among(rule.values, contact.leadStatus, rule.op);
    case 'touch_source':
      return among(rule.values, TOUCH[contact.source], rule.op);
    case 'touch_campaign':
      return rule.op === 'is_not';
    case 'touch_date':
    case 'created':
      return inTime(contact.createdAt, rule.when, timezone);
    case 'last_activity':
      return inTime(contact.updatedAt, rule.when, timezone);
    case 'customer_since':
      return contact.leadStatus === 'customer' && inTime(contact.updatedAt, rule.when, timezone);
    case 'consent':
      return among(rule.values, consentOf(contact, rule.channel), rule.op);
    case 'custom_field': {
      const value = contact.customFields[rule.fieldId];
      const { condition } = rule;
      if (condition.op === 'is_set') return value !== undefined;
      if (condition.op === 'is_not_set') return value === undefined;
      if ('values' in condition) return among(condition.values, String(value), condition.op);
      if (!('value' in condition)) return value !== undefined;
      return condition.op === 'contains'
        ? String(value ?? '').toLowerCase().includes(condition.value.toLowerCase())
        : (value === condition.value) === (condition.op === 'is');
    }
  }
}
const consentOf = (contact: MockContactRecord, channel: ConsentChannel) =>
  contact.consents.filter((c) => c.channel === channel).at(-1)?.status ?? 'none';

function peopleIn(db: MockDb, business: MockBusiness, rules: SegmentRules): MockContactRecord[] {
  const fits = (contact: MockContactRecord, items: SegmentRules['items'], match: string): boolean => {
    const one = (item: SegmentRules['items'][number]) =>
      'items' in item
        ? fits(contact, item.items, item.match)
        : matches(contact, item, business.timezone);
    return match === 'all' ? items.every(one) : items.some(one);
  };
  return getMockContactsData(db)
    .contacts.filter((c) => c.businessId === business.id && c.deletedAt === null)
    .filter((contact) => fits(contact, rules.items, rules.match))
    .sort((a, b) => (a.id < b.id ? 1 : -1));
}

function counted(people: MockContactRecord[], channel: ConsentChannel | undefined): SegmentCount {
  let reachable: SegmentCount['reachable'] = null;
  if (channel !== undefined) {
    const why = (c: MockContactRecord) => {
      if ((channel === 'email' ? c.email : c.phone) === null) {
        return channel === 'email' ? 'no_email' : 'no_phone';
      }
      const consent = consentOf(c, channel);
      return consent === 'granted' ? 'allowed' : consent === 'none' ? 'no_consent' : 'withdrawn';
    };
    const reasons = people.map(why);
    const n = (reason: string) => reasons.filter((r) => r === reason).length;
    const excluded = Object.fromEntries(
      (['no_phone', 'no_email', 'no_consent', 'withdrawn'] as const)
        .map((reason) => [reason, n(reason)] as const)
        .filter(([, amount]) => amount > 0),
    );
    reachable = { channel, allowed: n('allowed'), excluded };
  }
  return { count: people.length, reachable, countedAt: new Date().toISOString() };
}

// ---- What is gone --------------------------------------------------------------------------------------------

function issuesOf(db: MockDb, businessId: string, rules: SegmentRules): SegmentIssue[] {
  const data = getMockContactsData(db);
  const tags = new Set(data.tags.filter((t) => t.businessId === businessId).map((t) => t.id));
  const fields = new Set(activeFields(data, businessId).map((f) => f.id));
  const campaigns = new Set(getMockCampaigns(db).map((c) => c.id));
  const one = (rule: SegmentRule, path: string): SegmentIssue[] => {
    if (rule.field === 'tag' && rule.tagIds.some((id) => !tags.has(id))) {
      return [{ path, code: 'unknown_tag', message: 'This tag no longer exists' }];
    }
    if (rule.field === 'touch_campaign' && rule.campaignIds.some((id) => !campaigns.has(id))) {
      return [{ path, code: 'unknown_campaign', message: 'This campaign no longer exists' }];
    }
    if (rule.field === 'custom_field' && !fields.has(rule.fieldId)) {
      return [{ path, code: 'unknown_field', message: 'This custom field no longer exists' }];
    }
    return [];
  };
  return rules.items.flatMap((item, i) => {
    const path = `rules.items.${String(i)}`;
    return 'items' in item
      ? item.items.flatMap((rule, j) => one(rule, `${path}.items.${String(j)}`))
      : one(item, path);
  });
}
function assertKnown(db: MockDb, businessId: string, rules: SegmentRules): void {
  const issues = issuesOf(db, businessId, rules);
  if (issues.length === 0) return;
  throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', { issues });
}

// ---- Routes --------------------------------------------------------------------------------------------------

type Call = { db: MockDb; auth: Auth; business: MockBusiness; request: Request; segmentId: string };

function route(permission: Permission, answer: (call: Call) => Promise<Response> | Response) {
  return ({ request, params }: { request: Request; params: Partial<Params> }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId ?? '');
      requirePermission(role, permission);
      const response = await answer({
        ...{ db, auth, business, request, segmentId: params.segmentId ?? '' },
      });
      saveMockDb();
      return response;
    });
}

function view(db: MockDb, { businessId, ...segment }: Stored): Segment {
  return { ...segment, issues: issuesOf(db, businessId, segment.rules) };
}
function find({ db, business, segmentId }: Call): Stored {
  const segment = mockSegments(db, business.id).find((s) => s.id === segmentId);
  if (segment === undefined) throw notFound();
  return segment;
}
function assertNameFree({ db, business, segmentId }: Call, name: string): void {
  const taken = mockSegments(db, business.id).some(
    (s) => s.id !== segmentId && s.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) throw conflict('segment_name_taken', 'There is already a segment with this name.');
}
const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);

/** A stand-in for the AI: it knows a few words. */
function suggestionFor(sentence: string): SegmentSuggestion {
  const items: SegmentRule[] = [];
  if (/meta|facebook|instagram/i.test(sentence)) {
    items.push({ field: 'touch_source', touch: 'last', op: 'is', values: ['meta_lead_ad'] });
  }
  if (/this month/i.test(sentence)) {
    items.push({ field: 'touch_date', touch: 'last', when: { op: 'this_month' } });
  }
  if (/contacted/i.test(sentence)) items.push({ field: 'lead_status', op: 'is', values: ['new'] });
  const city = /chennai|pune|mumbai/i.exec(sentence)?.[0];
  if (city !== undefined) items.push({ field: 'city', op: 'is', values: [city] });
  return {
    suggestion:
      items.length === 0
        ? null
        : {
            name: 'Suggested segment',
            rules: { match: 'all', items },
            why: 'Mock AI: I looked for the words I know in your sentence.',
          },
    leftOut: items.length === 0 ? [sentence] : [],
    credits: 1,
  };
}

export const segmentHandlers = [
  http.get(
    BASE,
    route('business.read', ({ db, business, request }) => {
      const { cursor, limit } = parseInput(listSegmentsQuerySchema, query(request));
      const all = mockSegments(db, business.id).sort((a, b) => a.name.localeCompare(b.name));
      const { page, nextCursor } = pageOf(all, cursor, limit);
      return ok(segmentListSchema, { data: page.map((s) => view(db, s)), nextCursor });
    }),
  ),
  http.post(
    `${BASE}/preview`,
    route('business.read', async ({ db, business, request }) => {
      const input = parseInput(previewSegmentRequestSchema, await readBody(request));
      assertKnown(db, business.id, input.rules);
      const people = peopleIn(db, business, input.rules);
      const data = getMockContactsData(db);
      return ok(segmentPreviewSchema, {
        ...counted(people, input.channel),
        contacts: people.slice(0, SEGMENT_LIMITS.previewContacts).map((c) => toListItem(data, c)),
      });
    }),
  ),
  http.post(
    `${BASE}/suggest`,
    route('drafts.write', async ({ db, auth, request }) => {
      const { sentence } = parseInput(suggestSegmentRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () =>
        ok(segmentSuggestionSchema, suggestionFor(sentence)),
      );
    }),
  ),
  http.post(
    BASE,
    route('drafts.write', async (call) => {
      const { db, auth, business, request } = call;
      const input = parseInput(createSegmentRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        assertKnown(db, business.id, input.rules);
        assertNameFree(call, input.name);
        const at = new Date().toISOString();
        const user = db.users.find((u) => u.id === auth.userId);
        const segment: Stored = {
          ...{ id: uuidv7(), businessId: business.id, ...input, presetKey: null },
          createdBy: { type: 'user', userId: auth.userId, name: user?.name ?? null },
          ...{ createdAt: at, updatedAt: at },
        };
        (db as MockDbWithSegments).segments?.push(segment);
        return ok(segmentSchema, view(db, segment), 201);
      });
    }),
  ),
  http.get(
    `${BASE}/:segmentId`,
    route('business.read', (call) => ok(segmentSchema, view(call.db, find(call)))),
  ),
  http.patch(
    `${BASE}/:segmentId`,
    route('drafts.write', async (call) => {
      const segment = find(call);
      const input = parseInput(updateSegmentRequestSchema, await readBody(call.request));
      if (input.rules !== undefined) assertKnown(call.db, call.business.id, input.rules);
      if (input.name !== undefined) assertNameFree(call, input.name);
      segment.name = input.name ?? segment.name;
      segment.rules = input.rules ?? segment.rules;
      segment.updatedAt = new Date().toISOString();
      return ok(segmentSchema, view(call.db, segment));
    }),
  ),
  http.delete(
    `${BASE}/:segmentId`,
    route('drafts.write', (call) => {
      const { id } = find(call);
      const store = call.db as MockDbWithSegments;
      store.segments = store.segments?.filter((s) => s.id !== id) ?? [];
      return noContent();
    }),
  ),
  http.get(
    `${BASE}/:segmentId/count`,
    route('business.read', (call) => {
      const { rules } = find(call);
      const { channel } = parseInput(segmentCountQuerySchema, query(call.request));
      if (issuesOf(call.db, call.business.id, rules).length > 0) {
        throw conflict('segment_needs_attention', 'This segment uses something that is gone.');
      }
      return ok(segmentCountSchema, counted(peopleIn(call.db, call.business, rules), channel));
    }),
  ),
];
