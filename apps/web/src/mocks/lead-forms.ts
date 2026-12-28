/**
 * MSW handlers for lead forms, the leads inbox and the lead webhook of a Page (contracts
 * shared/lead-forms.ts). Forms are made on the Pages of the `connections` mock; leads belong to the
 * contacts of the `contacts` mock.
 */
import {
  LEAD_FORM_DEFAULT_CONSENT_INTRO,
  createLeadFormRequestSchema,
  leadFormListSchema,
  leadFormSchema,
  leadListSchema,
  leadSchema,
  listLeadFormsQuerySchema,
  listLeadsQuerySchema,
  pageAssetSchema,
  refreshLeadFormsRequestSchema,
  type ConnectedAsset,
  type Lead,
  type LeadForm,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { actorFor, getMockBrain, hasAcceptedValue } from './brain-state';
import { getMockMetaAssets, setMockMetaAssets } from './connections';
import { activeFields, getMockContactsData, pageOf } from './contacts-state';
import { getMockDb, saveMockDb, uuidv7, type MockDb } from './db';
import { conflict, handle, notFound, ok, parseInput, readBody, MockApiError } from './respond';

const BUSINESS = `${API_BASE_URL}/api/v1/businesses/:businessId`;
const WEBHOOK = `${BUSINESS}/connections/meta/pages/:assetId/lead-webhook`;
const DAY_MS = 24 * 60 * 60 * 1000;

type PageAsset = Extract<ConnectedAsset, { kind: 'page' }>;
type State = { forms: LeadForm[]; leads: Lead[] };
type MockDbWithLeadForms = MockDb & { leadForms?: Record<string, State> };

const iso = (at: number) => new Date(at).toISOString();
const nextMetaId = () => String(crypto.getRandomValues(new Uint32Array(1))[0] ?? 0);

const standard = (type: 'full_name' | 'phone' | 'email' | 'city') => ({
  key: type,
  type,
  label: null,
  options: null,
  contactField: type === 'full_name' ? ('name' as const) : type,
  customFieldId: null,
});

/** One form with leads of every outcome; only the first seeded business has them. */
function seed(db: MockDb, businessId: string): State {
  if (db.businesses[0]?.id !== businessId) return { forms: [], leads: [] };
  const page = getMockMetaAssets(businessId).assets.find((asset) => asset.kind === 'page');
  if (page === undefined) return { forms: [], leads: [] };
  const now = Date.now();
  const contacts = getMockContactsData(db).contacts.filter(
    (contact) => contact.businessId === businessId && contact.deletedAt === null,
  );
  const form: LeadForm = {
    id: uuidv7(now - 20 * DAY_MS),
    metaFormId: nextMetaId(),
    page: { assetId: page.id, externalId: page.externalId, name: page.name },
    name: 'Free dental check-up',
    status: 'active',
    origin: 'marketing_os',
    locale: 'en_US',
    questions: [standard('full_name'), standard('phone')],
    consent: {
      intro: LEAD_FORM_DEFAULT_CONSENT_INTRO,
      whatsapp: { text: 'Send me offers on WhatsApp' },
      email: null,
    },
    privacyPolicy: { url: 'https://sunrisedental.example/privacy', linkText: 'Privacy policy' },
    thankYou: {
      title: 'Thank you',
      body: null,
      button: 'none',
      buttonText: null,
      websiteUrl: null,
      phone: null,
    },
    leadsCount: 3,
    lastLeadAt: iso(now - 2 * 60 * 60 * 1000),
    createdBy: actorFor(db, db.currentUserId),
    createdAt: iso(now - 20 * DAY_MS),
    updatedAt: iso(now - 20 * DAY_MS),
  };
  const lead = (at: number, part: Partial<Lead>): Lead => ({
    id: uuidv7(at),
    metaLeadId: nextMetaId(),
    submittedAt: iso(at - 4000),
    receivedAt: iso(at),
    via: 'webhook',
    contactOutcome: 'no_contact',
    contact: null,
    form: { id: form.id, metaFormId: form.metaFormId, name: form.name },
    pageExternalId: page.externalId,
    source: {
      metaCampaignId: '6001001001',
      metaAdsetId: '6001001002',
      metaAdId: '6001001003',
      isOrganic: false,
    },
    consentGiven: { whatsapp: false, email: false },
    answers: null,
    answersKeptUntil: null,
    ...part,
  });
  const from = (index: number): Lead['contact'] => {
    const contact = contacts[index];
    return contact === undefined
      ? null
      : { id: contact.id, name: contact.name, phone: contact.phone, email: contact.email };
  };
  const recent = now - 2 * 60 * 60 * 1000;
  const known = now - 3 * DAY_MS;
  const newest = from(0);
  return {
    forms: [form],
    leads: [
      lead(recent, {
        contactOutcome: 'created',
        contact: newest,
        consentGiven: { whatsapp: true, email: false },
        answers: [
          { question: 'full_name', answer: newest?.name ?? 'Ananya' },
          { question: 'phone', answer: newest?.phone ?? '+919800000001' },
        ],
        answersKeptUntil: iso(recent + 30 * DAY_MS),
      }),
      lead(known, {
        contactOutcome: 'matched',
        contact: from(1),
        via: 'safety_net',
        answers: [{ question: 'full_name', answer: from(1)?.name ?? 'Rohit' }],
        answersKeptUntil: iso(known + 30 * DAY_MS),
      }),
      // Older than 30 days: Meta's answers are gone.
      lead(now - 35 * DAY_MS, {
        source: { metaCampaignId: null, metaAdsetId: null, metaAdId: null, isOrganic: true },
      }),
    ],
  };
}

function stateOf(db: MockDb, businessId: string): State {
  const withLeadForms = db as MockDbWithLeadForms;
  const all = (withLeadForms.leadForms ??= {});
  return (all[businessId] ??= seed(db, businessId));
}

/** The forms of a business, for the campaign wizard's lead collection step. */
export function getMockLeadForms(db: MockDb, businessId: string): readonly LeadForm[] {
  return stateOf(db, businessId).forms;
}

/** The leads of a business, newest first. */
export function getMockLeads(db: MockDb, businessId: string): readonly Lead[] {
  return newestFirst(stateOf(db, businessId).leads, (lead) => lead.receivedAt);
}

function pageOrRefuse(businessId: string, id: string, unknown: () => MockApiError): PageAsset {
  const page = getMockMetaAssets(businessId).assets.find((asset) => asset.id === id);
  if (page?.kind !== 'page') throw unknown();
  if (!page.selected) throw conflict('page_not_selected', 'This Page is not selected.');
  return page;
}

const issue = (path: string, code: string, message: string) =>
  new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
    issues: [{ path, code, message }],
  });

const queryOf = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
/** By time, not by ID: the seed's rows are made on first use, with IDs newer than their dates. */
const newestFirst = <T>(rows: readonly T[], time: (row: T) => string) =>
  [...rows].sort((a, b) => Date.parse(time(b)) - Date.parse(time(a)));

type BusinessParams = { businessId: string };

function setWebhook(on: boolean) {
  return ({
    request,
    params,
  }: {
    request: Request;
    params: BusinessParams & { assetId: string };
  }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { role, business } = requireBusiness(db, authenticate(request, db), params.businessId);
      requirePermission(role, 'business.settings');
      const page = pageOrRefuse(business.id, params.assetId, () => notFound());
      const next = pageAssetSchema.parse({
        ...page,
        leadWebhookStatus: on ? 'subscribed' : 'not_subscribed',
        leadWebhookFailure: null,
      });
      const all = getMockMetaAssets(business.id);
      setMockMetaAssets(business.id, {
        ...all,
        assets: all.assets.map((asset) => (asset.id === next.id ? next : asset)),
      });
      return ok(pageAssetSchema, next);
    });
}

export const leadFormHandlers = [
  http.get<BusinessParams>(`${BUSINESS}/lead-forms`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const query = parseInput(listLeadFormsQuerySchema, queryOf(request));
      const rows = newestFirst(stateOf(db, business.id).forms, (form) => form.createdAt).filter(
        (form) =>
          (query.pageId === undefined || form.page.assetId === query.pageId) &&
          (query.origin === undefined || form.origin === query.origin),
      );
      const { page, nextCursor } = pageOf(rows, query.cursor, query.limit);
      return ok(leadFormListSchema, { data: page, nextCursor });
    }),
  ),

  http.post<BusinessParams>(`${BUSINESS}/lead-forms/refresh`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { role, business } = requireBusiness(db, authenticate(request, db), params.businessId);
      requirePermission(role, 'drafts.write');
      const input = parseInput(refreshLeadFormsRequestSchema, await readBody(request));
      const page = pageOrRefuse(business.id, input.pageId, () => notFound());
      const state = stateOf(db, business.id);
      if (!state.forms.some((form) => form.origin === 'meta' && form.page.assetId === page.id)) {
        const now = iso(Date.now());
        state.forms.push({
          id: uuidv7(),
          metaFormId: nextMetaId(),
          page: { assetId: page.id, externalId: page.externalId, name: page.name },
          name: 'Enquiry form (made on Facebook)',
          status: 'active',
          origin: 'meta',
          locale: 'en_US',
          questions: [standard('full_name'), standard('email')],
          consent: null,
          privacyPolicy: null,
          thankYou: null,
          leadsCount: 0,
          lastLeadAt: null,
          createdBy: { type: 'system', userId: null, name: null },
          createdAt: now,
          updatedAt: now,
        });
        saveMockDb();
      }
      const rows = newestFirst(state.forms, (form) => form.createdAt).filter(
        (form) => form.page.assetId === page.id,
      );
      return ok(leadFormListSchema, { data: rows, nextCursor: null });
    }),
  ),

  http.get<BusinessParams & { formId: string }>(
    `${BUSINESS}/lead-forms/:formId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const db = getMockDb();
        const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
        const form = stateOf(db, business.id).forms.find((row) => row.id === params.formId);
        if (form === undefined) throw notFound();
        return ok(leadFormSchema, form);
      }),
  ),

  http.post<BusinessParams>(`${BUSINESS}/lead-forms`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { role, business } = requireBusiness(db, auth, params.businessId);
      requirePermission(role, 'drafts.write');
      const input = parseInput(createLeadFormRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        const page = pageOrRefuse(business.id, input.pageId, () => notFound());
        const fields = activeFields(getMockContactsData(db), business.id);
        input.questions.forEach((question, index) => {
          if (question.type !== 'custom' || question.customFieldId === undefined) return;
          const field = fields.find((item) => item.id === question.customFieldId);
          if (field?.type !== 'text') {
            throw issue(
              `questions.${String(index)}.customFieldId`,
              'unknown_custom_field',
              'Not a text field of this business.',
            );
          }
        });
        const brain = getMockBrain(db, business.id);
        const saved = hasAcceptedValue(brain, 'links.privacyPolicy')
          ? brain.fields['links.privacyPolicy']?.value
          : undefined;
        const privacyUrl = input.privacyPolicy?.url ?? (typeof saved === 'string' ? saved : null);
        if (privacyUrl === null) {
          throw issue('privacyPolicy', 'privacy_policy_required', 'A privacy policy is needed.');
        }
        const now = iso(Date.now());
        const form: LeadForm = {
          id: uuidv7(),
          metaFormId: nextMetaId(),
          page: { assetId: page.id, externalId: page.externalId, name: page.name },
          name: input.name,
          status: 'active',
          origin: 'marketing_os',
          locale: input.locale,
          questions: input.questions.map((question, index) =>
            question.type === 'custom'
              ? {
                  key: `custom_${String(index + 1)}`,
                  type: 'custom',
                  label: question.label,
                  options: question.options ?? null,
                  contactField: question.customFieldId === undefined ? 'timeline' : 'custom_field',
                  customFieldId: question.customFieldId ?? null,
                }
              : standard(question.type),
          ),
          consent:
            input.consent === undefined
              ? null
              : {
                  intro: input.consent.intro ?? LEAD_FORM_DEFAULT_CONSENT_INTRO,
                  whatsapp: input.consent.whatsapp ?? null,
                  email: input.consent.email ?? null,
                },
          privacyPolicy: {
            url: privacyUrl,
            linkText: input.privacyPolicy?.linkText ?? 'Privacy policy',
          },
          thankYou: {
            title: input.thankYou.title,
            body: input.thankYou.body ?? null,
            button: input.thankYou.button,
            buttonText: input.thankYou.buttonText ?? null,
            websiteUrl: input.thankYou.websiteUrl ?? null,
            phone: input.thankYou.phone ?? null,
          },
          leadsCount: 0,
          lastLeadAt: null,
          createdBy: actorFor(db, auth.userId),
          createdAt: now,
          updatedAt: now,
        };
        const response = ok(leadFormSchema, form, 201);
        stateOf(db, business.id).forms.push(form);
        saveMockDb();
        return response;
      });
    }),
  ),

  http.get<BusinessParams>(`${BUSINESS}/leads`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const query = parseInput(listLeadsQuerySchema, queryOf(request));
      const { from, to } = query;
      const rows = newestFirst(stateOf(db, business.id).leads, (lead) => lead.receivedAt).filter(
        (lead) =>
          (query.formId === undefined || lead.form.id === query.formId) &&
          (query.contactOutcome === undefined || lead.contactOutcome === query.contactOutcome) &&
          (query.metaCampaignId === undefined ||
            lead.source.metaCampaignId === query.metaCampaignId) &&
          (from === undefined || Date.parse(lead.receivedAt) >= Date.parse(from)) &&
          (to === undefined || Date.parse(lead.receivedAt) < Date.parse(to)),
      );
      const { page, nextCursor } = pageOf(rows, query.cursor, query.limit);
      return ok(leadListSchema, { data: page, nextCursor });
    }),
  ),

  http.get<BusinessParams & { leadId: string }>(
    `${BUSINESS}/leads/:leadId`,
    ({ request, params }) =>
      handle(async () => {
        await delay();
        const db = getMockDb();
        const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
        const lead = stateOf(db, business.id).leads.find((row) => row.id === params.leadId);
        if (lead === undefined) throw notFound();
        return ok(leadSchema, lead);
      }),
  ),

  http.post<BusinessParams & { assetId: string }>(WEBHOOK, setWebhook(true)),
  http.delete<BusinessParams & { assetId: string }>(WEBHOOK, setWebhook(false)),
];
