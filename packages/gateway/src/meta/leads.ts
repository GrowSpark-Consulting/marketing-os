/**
 * Leads from Meta instant forms (Week 3 plan day 16; V1 plan 3.1 step 6 and the lead inbox; D18,
 * D19, D23 "Day 16 results"). Works on the business of the current context.
 *
 * Three steps, kept apart so a future forwarder (one shared Meta app routing each lead by Page to the
 * right deployment, D23) can sit in front without rework:
 * 1. `accept` (API, the webhook, after the signature check and the Page → business resolution in
 *    `@marketing-os/db/meta-webhooks`): records the webhook event (unique key: a repeat is ignored)
 *    and queues `meta.lead_process` in the same transaction. No call to Meta.
 * 2. `process` (worker): reads the lead from Meta with the Page token, then `store`.
 * 3. `store`, shared with the 15-minute safety net: one serializable transaction writes the lead,
 *    its raw payload (kept 30 days), the contact (findOrCreateContact: normalised, matched or
 *    created, duplicates flagged, consent only from the form's consent boxes), the timeline entry,
 *    the team's notification, `lead.received` (outbox) and the activity entry. The unique Meta lead
 *    ID per business makes it once, whichever path gets there first.
 *
 * Logs and the activity log carry IDs only: never an answer, a name, a phone or an email.
 */
import { randomUUIDv7 } from 'node:crypto';
import type { Lead as LeadView, LeadStatus } from '@marketing-os/contracts';
import {
  isTicked,
  leadCreatedAt,
  leadNodeSchema,
  MetaApiError,
  readFormLeads,
  readLead,
  type LeadgenChange,
  type LeadNode,
  type MetaClient,
} from '@marketing-os/connector-meta';
import {
  addEvent,
  findOrCreateContact,
  getContext,
  NotFoundError,
  recordActivity,
  type GivenConsent,
  type Logger,
  ownCampaignOf,
  touchData,
  type TouchFacts,
} from '@marketing-os/core';
import {
  classifyDatabaseError,
  runSerializable,
  type LeadForm,
  type TenantTransaction,
} from '@marketing-os/db';
import { enqueueInTransaction, publishLeadReceived } from '@marketing-os/queue';
import type { Vault } from '@marketing-os/vault';
import { z } from 'zod';
import { APPROVER_ROLES, notifyRoles } from '../notifications.js';
import { metaNotConfigured, metaOutage } from './errors.js';
import { metaLeadProcessJob, metaLeadsCleanupJob, metaLeadsSafetyNetJob } from './jobs.js';
import {
  consentOf,
  pageTokenOf,
  questionsOf,
  RAW_LEAD_KEPT_MS,
  WEBHOOK_EVENTS_KEPT_MS,
} from './lead-support.js';
import {
  ensureCleanup,
  ensureSafetyNet,
  hasOtherWaiting,
  repeatTask,
  SAFETY_NET_INTERVAL_MS,
} from './lead-tasks.js';
import { checkTokenSoon } from './token-health.js';

/** The safety net never reads further back than this (Meta and our raw data keep about 30 days). */
export const SAFETY_NET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Each read starts this long before the previous one ended (clock skew, late writes at Meta). */
export const SAFETY_NET_OVERLAP_MS = 10 * 60 * 1000;
/**
 * At most this many forms per business and run (cost and Meta's rate limits), the least recently
 * checked first: with more forms than this, each run takes the next ones, so every form gets its turn
 * whatever the number of forms or businesses (D23 "Day 17").
 */
export const SAFETY_NET_MAX_FORMS = 20;

export interface MetaLeadsOptions {
  /** Null on a server without the vault: the inbox works, reading leads from Meta does not. */
  vault: Vault | null;
  meta: MetaClient | null;
  now?: () => Date;
}

export type ProcessOutcome =
  | 'stored'
  | 'duplicate'
  /** The Page no longer sends leads to this business (unsubscribed or disconnected). */
  | 'ignored'
  /** Meta refused the read (permission, lead gone); the safety net may still find it. */
  | 'failed';

export interface StoreResult {
  outcome: 'stored' | 'duplicate';
  /** Null for a lead whose contact was erased: it is known, and never stored again. */
  leadId: string | null;
}

export interface LeadListQuery {
  cursor?: string | undefined;
  limit: number;
  formId?: string | undefined;
  metaCampaignId?: string | undefined;
  contactOutcome?: 'created' | 'matched' | 'no_contact' | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface MetaLeads {
  /** Step 1 (webhook): `queued`, or `duplicate` for a repeat (or a lead already stored). */
  accept(change: LeadgenChange): Promise<'queued' | 'duplicate'>;
  /** Step 2 (job). Outages throw (the job is retried); Meta's refusals return `failed`. */
  process(input: {
    metaLeadId: string;
    pageId: string;
    webhookEventId: string;
    logger: Logger;
  }): Promise<ProcessOutcome>;
  /** Marks a webhook event failed with a short code (the job's last attempt failed). */
  markEventFailed(webhookEventId: string, code: string): Promise<void>;
  /** Step 3: stores one lead read from Meta (exported for tests). */
  store(
    node: LeadNode,
    source: {
      via: 'webhook' | 'safety_net';
      pageId: string;
      formId: string | null;
      adId: string | null;
    },
  ): Promise<StoreResult>;
  /** The 15-minute safety net (hidden task `taskId`): repeats itself while a Page is subscribed. */
  safetyNet(input: { taskId: string | undefined; logger: Logger }): Promise<{
    forms: number;
    added: number;
    repeating: boolean;
  }>;
  /** Deletes raw payloads and webhook events older than 30 days; repeats while any are left. */
  cleanup(taskId: string | undefined): Promise<{ payloads: number; webhookEvents: number }>;
  list(query: LeadListQuery): Promise<{ data: LeadView[]; nextCursor: string | null }>;
  get(leadId: string): Promise<LeadView>;
}

// ---- Answers -------------------------------------------------------------------------------------------

/** Meta's field names of standard questions (and ours, the keys we gave them). */
const STANDARD_FIELD: Readonly<
  Record<string, 'name' | 'first' | 'last' | 'phone' | 'email' | 'city'>
> = {
  full_name: 'name',
  first_name: 'first',
  last_name: 'last',
  phone_number: 'phone',
  phone: 'phone',
  email: 'email',
  city: 'city',
};
const STANDARD_TYPE: Readonly<Record<string, string>> = {
  name: 'full_name',
  phone: 'phone',
  email: 'email',
  city: 'city',
};

interface ReadAnswers {
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  customText: Record<string, string>;
  answers: { question: string; answer: string }[];
}

function valueOf(field: { values?: string[] | undefined }): string {
  return (field.values ?? [])
    .map((v) => v.trim())
    .filter((v) => v !== '')
    .join(', ')
    .slice(0, 1000);
}

/** A lead's answers: contact fields, text custom fields, and every answer as a labelled list. */
export function readAnswers(node: LeadNode, form: Pick<LeadForm, 'questions'> | null): ReadAnswers {
  const questions = form === null ? [] : questionsOf(form);
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const out: ReadAnswers = {
    name: null,
    phone: null,
    email: null,
    city: null,
    customText: {},
    answers: [],
  };
  let first: string | null = null;
  let last: string | null = null;
  for (const field of node.field_data) {
    const value = valueOf(field);
    if (value === '') continue;
    const question = byKey.get(field.name);
    if (question !== undefined && question.type === 'custom') {
      out.answers.push({ question: (question.label ?? field.name).slice(0, 200), answer: value });
      if (question.contactField === 'custom_field' && question.customFieldId !== null) {
        out.customText[question.customFieldId] = value;
      }
      continue;
    }
    const standard = STANDARD_FIELD[field.name.toLowerCase()];
    out.answers.push({
      question: (standard === undefined
        ? field.name
        : (STANDARD_TYPE[standard] ?? field.name)
      ).slice(0, 200),
      answer: value,
    });
    if (standard === 'name') out.name = value;
    else if (standard === 'first') first = value;
    else if (standard === 'last') last = value;
    else if (standard === 'phone') out.phone = value;
    else if (standard === 'email') out.email = value;
    else if (standard === 'city') out.city = value;
  }
  if (out.name === null && (first !== null || last !== null)) {
    out.name = [first, last].filter((v) => v !== null).join(' ');
  }
  return out;
}

/** Consent only from our form's consent boxes that the person ticked (D19), with the exact wording. */
export function consentsOf(node: LeadNode, form: LeadForm | null): GivenConsent[] {
  const consent = form === null ? null : consentOf(form);
  if (consent === null) return [];
  const ticked = new Set(
    node.custom_disclaimer_responses
      .filter((r) => isTicked(r.is_checked))
      .map((r) => r.checkbox_key),
  );
  const given: GivenConsent[] = [];
  if (consent.whatsapp !== null && ticked.has(consent.whatsapp.key)) {
    given.push({ channel: 'whatsapp', wording: consent.whatsapp.text, source: 'ad_lead' });
  }
  if (consent.email !== null && ticked.has(consent.email.key)) {
    given.push({ channel: 'email', wording: consent.email.text, source: 'ad_lead' });
  }
  return given;
}

const metaIdOrNull = z
  .string()
  .regex(/^\d{1,32}$/)
  .nullable()
  .catch(null);
/** The IDs the webhook gave (webhook_events.payload): the form and ad when the lead lacks them. */
const webhookHintSchema = z.object({ formId: metaIdOrNull, adId: metaIdOrNull });

/** What we keep of Meta's lead for 30 days: the fields we read, nothing else Meta sent. */
function storedPayload(node: LeadNode) {
  const ids: Record<string, string> = {};
  for (const key of ['form_id', 'ad_id', 'adset_id', 'campaign_id'] as const) {
    const value = node[key];
    if (value !== undefined) ids[key] = value;
  }
  return {
    id: node.id,
    created_time: node.created_time,
    ...ids,
    ...(node.is_organic === undefined ? {} : { is_organic: node.is_organic }),
    field_data: node.field_data.map((f) => ({ name: f.name, values: f.values ?? [] })),
    custom_disclaimer_responses: node.custom_disclaimer_responses.map((r) => ({
      checkbox_key: r.checkbox_key,
      is_checked: r.is_checked ?? '',
    })),
  };
}

/** The team's notification for a lead, by who enquired. The form's name only, never the person's. */
function leadNotice(
  formName: string,
  hasContact: boolean,
  previousLeadStatus: LeadStatus | null,
): { title: string; body: string } {
  if (!hasContact) {
    return {
      title: 'New lead from Facebook',
      body: `A lead came in from "${formName}" without a usable phone number or email. Open it to see the answers.`,
    };
  }
  if (previousLeadStatus === 'customer') {
    return {
      title: 'An existing customer enquired',
      body: `One of your customers filled in "${formName}" on Facebook. Call them to find out what they need.`,
    };
  }
  if (previousLeadStatus === 'lost') {
    return {
      title: 'A lost lead enquired again',
      body: `Someone marked Lost filled in "${formName}" on Facebook, so they are back in New. Call them while they remember the ad.`,
    };
  }
  return {
    title: 'New lead from Facebook',
    body: `A lead came in from "${formName}". Call them while they remember the ad.`,
  };
}

const organic = (value: LeadNode['is_organic']): boolean => value === true || value === '1';
const eventKeyOf = (pageId: string, leadId: string) => `leadgen:${pageId}:${leadId}`;

export function createMetaLeads(options: MetaLeadsOptions): MetaLeads {
  const { vault, meta } = options;
  const now = options.now ?? (() => new Date());
  const db = () => getContext().db;

  /** Our form row for a Meta form; a form we did not know yet is recorded (found through a lead). */
  async function formFor(
    tx: TenantTransaction,
    metaFormId: string,
    pageId: string,
  ): Promise<LeadForm> {
    const found = await tx.leadForm.findFirst({ where: { metaFormId } });
    if (found !== null) return found;
    const ctx = getContext();
    return tx.leadForm.create({
      data: {
        businessId: ctx.requireBusinessId(),
        metaFormId,
        pageExternalId: pageId,
        name: `Facebook form ${metaFormId}`,
        status: 'active',
        origin: 'meta',
        createdByType: ctx.actorType,
        createdByUserId: null,
      },
    });
  }

  /**
   * Leads we stored once and that are gone: their contact was erased ("delete my data"). Their webhook event stays
   * `processed` for 30 days without its lead (eraseContact in packages/db writes it for leads the safety net found),
   * so neither Meta sending the event again nor the safety net brings the person back (Week 10).
   */
  async function erasedLeads(
    tx: Pick<TenantTransaction, 'webhookEvent'>,
    pageId: string,
    unknownLeadIds: readonly string[],
  ): Promise<Set<string>> {
    if (unknownLeadIds.length === 0) return new Set();
    const events = await tx.webhookEvent.findMany({
      where: {
        platform: 'meta',
        status: 'processed',
        eventKey: { in: unknownLeadIds.map((id) => eventKeyOf(pageId, id)) },
      },
      select: { eventKey: true },
    });
    const keys = new Set(events.map((event) => event.eventKey));
    return new Set(unknownLeadIds.filter((id) => keys.has(eventKeyOf(pageId, id))));
  }

  async function storeOnce(
    node: LeadNode,
    source: {
      via: 'webhook' | 'safety_net';
      pageId: string;
      formId: string | null;
      adId: string | null;
    },
  ): Promise<StoreResult> {
    const ctx = getContext();
    const businessId = ctx.requireBusinessId();
    return runSerializable(ctx.db, async (tx) => {
      const at = now();
      const eventKey = eventKeyOf(source.pageId, node.id);
      const markEvents = () =>
        tx.webhookEvent.updateMany({
          where: { platform: 'meta', eventKey, status: { in: ['received', 'failed'] } },
          data: { status: 'processed', processedAt: at, error: null },
        });
      const existing = await tx.metaLead.findFirst({
        where: { metaLeadId: node.id },
        select: { id: true },
      });
      if (existing !== null) {
        await markEvents();
        return { outcome: 'duplicate', leadId: existing.id };
      }
      if ((await erasedLeads(tx, source.pageId, [node.id])).has(node.id)) {
        await markEvents();
        return { outcome: 'duplicate', leadId: null };
      }

      const metaFormId = node.form_id ?? source.formId;
      if (metaFormId === null) throw new Error('A Meta lead without a form ID.');
      const form = await formFor(tx, metaFormId, source.pageId);
      const answers = readAnswers(node, form);
      const consents = consentsOf(node, form);
      const leadId = randomUUIDv7();
      const submittedAt = leadCreatedAt(node.created_time) ?? at;
      const ids = {
        metaAdId: node.ad_id ?? source.adId,
        metaAdsetId: node.adset_id ?? null,
        metaCampaignId: node.campaign_id ?? null,
      };
      const touch: TouchFacts = {
        source: 'meta_lead_ad',
        ref: `lead:${leadId}`,
        occurredAt: submittedAt,
        ...ids,
        ...(await ownCampaignOf(tx, ids)),
      };
      const result = await findOrCreateContact(tx, {
        touch,
        name: answers.name,
        phone: answers.phone,
        email: answers.email,
        city: answers.city,
        source: 'ad_lead',
        createdData: { leadId, metaFormId },
        customText: answers.customText,
        consents,
      });
      const contact = result.contact;
      const consentGiven = {
        whatsapp: consents.some((c) => c.channel === 'whatsapp'),
        email: consents.some((c) => c.channel === 'email'),
      };

      await tx.metaLead.create({
        data: {
          id: leadId,
          businessId,
          metaLeadId: node.id,
          metaFormId,
          metaPageId: source.pageId,
          ...ids,
          isOrganic: organic(node.is_organic),
          leadFormId: form.id,
          contactId: contact?.id ?? null,
          contactOutcome: result.outcome,
          consentWhatsapp: consentGiven.whatsapp,
          consentEmail: consentGiven.email,
          via: source.via,
          submittedAt,
          receivedAt: at,
        },
      });
      const expiresAt = new Date(at.getTime() + RAW_LEAD_KEPT_MS);
      await tx.metaLeadPayload.create({
        data: { businessId, leadId, payload: storedPayload(node), expiresAt },
      });
      await tx.leadForm.update({
        where: { id: form.id },
        data: {
          leadsCount: { increment: 1 },
          ...(form.lastLeadAt === null || form.lastLeadAt < submittedAt
            ? { lastLeadAt: submittedAt }
            : {}),
        },
      });

      if (contact !== null) {
        await addEvent(tx, contact.id, 'ad_lead.received', {
          leadId,
          metaLeadId: node.id,
          formId: form.id,
          metaFormId,
          formName: form.name,
          ...ids,
          ...(result.touchId === null ? {} : { touch: touchData(result.touchId, touch) }),
          isOrganic: organic(node.is_organic),
          via: source.via,
          outcome: result.outcome,
          answers: answers.answers,
          consentGiven,
          ...(result.invalid.length === 0 ? {} : { invalid: result.invalid }),
          ...(result.returning === null
            ? {}
            : { previousLeadStatus: result.returning.previousLeadStatus }),
        });
        await publishLeadReceived(tx, {
          id: randomUUIDv7(),
          type: 'lead.received',
          version: 1,
          businessId,
          occurredAt: at.toISOString().replace(/\+00:00$/, 'Z'),
          source: 'meta_lead_ad',
          entityId: leadId,
          data: {
            leadId,
            contactId: contact.id,
            contactOutcome: result.outcome === 'created' ? 'created' : 'matched',
            hasPhone: contact.phone !== null,
            hasEmail: contact.email !== null,
            consentGiven,
            meta: {
              formId: form.id,
              metaFormId,
              metaPageId: source.pageId,
              ...ids,
              isOrganic: organic(node.is_organic),
              via: source.via,
            },
          },
        });
      }

      // The team's call reminder (V1 plan 3.1 step 6): the form's name only, never the person's.
      await notifyRoles(
        APPROVER_ROLES,
        {
          type: 'lead.new',
          ...leadNotice(form.name, contact !== null, result.returning?.previousLeadStatus ?? null),
          path: contact === null ? `/leads?leadId=${leadId}` : `/contacts/${contact.id}`,
          entity:
            contact === null
              ? { type: 'meta_lead', id: leadId }
              : { type: 'contact', id: contact.id },
          dedupeKey: `lead.new:${leadId}`,
        },
        tx,
      );
      await recordActivity(
        'meta.lead_received',
        { type: 'meta_lead', id: leadId },
        null,
        {
          metaLeadId: node.id,
          metaFormId,
          leadFormId: form.id,
          via: source.via,
          contactOutcome: result.outcome,
          ...(contact === null ? {} : { contactId: contact.id }),
          consentWhatsapp: consentGiven.whatsapp,
          consentEmail: consentGiven.email,
        },
        tx,
      );
      await markEvents();
      await ensureCleanup(tx, expiresAt);
      await ensureSafetyNet(tx, at);
      return { outcome: 'stored', leadId };
    });
  }

  async function store(
    node: LeadNode,
    source: {
      via: 'webhook' | 'safety_net';
      pageId: string;
      formId: string | null;
      adId: string | null;
    },
  ): Promise<StoreResult> {
    try {
      return await storeOnce(node, source);
    } catch (error) {
      // The webhook job and the safety net wrote the same lead (or form) at once: the second sees it.
      if (classifyDatabaseError(error) !== 'conflict') throw error;
      return storeOnce(node, source);
    }
  }

  async function markEvent(id: string, status: 'ignored' | 'failed', code: string): Promise<void> {
    await db().webhookEvent.updateMany({
      where: { id, status: { in: ['received', 'failed'] } },
      data: { status, error: code.slice(0, 200), processedAt: status === 'ignored' ? now() : null },
    });
  }

  /** Meta no longer accepts the Page's token: the connection is checked now, which tells the Owners (token-health.ts). */
  async function lookAtConnection(error: MetaApiError): Promise<void> {
    if (error.kind !== 'token_expired' && error.kind !== 'permission_missing') return;
    await db().$transaction((tx) => checkTokenSoon(tx, now()));
  }

  /** The business's Page that still sends it leads, with a usable connection; else null. */
  async function subscribedPage(pageId: string) {
    const connection = await db().connectedAccount.findFirst({
      where: { provider: 'meta' },
      select: { status: true },
    });
    if (
      connection === null ||
      (connection.status !== 'active' && connection.status !== 'expiring')
    ) {
      return null;
    }
    return db().connectedAsset.findFirst({
      where: { kind: 'page', externalId: pageId, leadWebhookStatus: 'subscribed' },
      select: { id: true, externalId: true },
    });
  }

  async function repeatOrStop(kind: string, taskId: string | undefined, runAt: Date) {
    if (taskId === undefined) return false;
    return db().$transaction(async (tx) => {
      if (await hasOtherWaiting(tx, kind, taskId)) return false;
      return repeatTask(tx, taskId, runAt);
    });
  }

  function toView(row: {
    id: string;
    metaLeadId: string;
    submittedAt: Date;
    receivedAt: Date;
    via: 'webhook' | 'safety_net';
    contactOutcome: 'created' | 'matched' | 'no_contact';
    metaFormId: string;
    metaPageId: string;
    metaCampaignId: string | null;
    metaAdsetId: string | null;
    metaAdId: string | null;
    isOrganic: boolean;
    consentWhatsapp: boolean;
    consentEmail: boolean;
    contact: { id: string; name: string | null; phone: string | null; email: string | null } | null;
    form: LeadForm | null;
    payload: { payload: unknown; expiresAt: Date } | null;
  }): LeadView {
    let answers: LeadView['answers'] = null;
    if (row.payload !== null) {
      const parsed = leadNodeSchema.safeParse(row.payload.payload);
      answers = parsed.success ? readAnswers(parsed.data, row.form).answers : [];
    }
    return {
      id: row.id,
      metaLeadId: row.metaLeadId,
      submittedAt: row.submittedAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      via: row.via,
      contactOutcome: row.contactOutcome,
      contact:
        row.contact === null
          ? null
          : {
              id: row.contact.id,
              name: row.contact.name,
              phone: row.contact.phone,
              email: row.contact.email,
            },
      form: {
        id: row.form?.id ?? null,
        metaFormId: row.metaFormId,
        name: row.form?.name ?? null,
      },
      pageExternalId: row.metaPageId,
      source: {
        metaCampaignId: row.metaCampaignId,
        metaAdsetId: row.metaAdsetId,
        metaAdId: row.metaAdId,
        isOrganic: row.isOrganic,
      },
      consentGiven: { whatsapp: row.consentWhatsapp, email: row.consentEmail },
      answers,
      answersKeptUntil: row.payload?.expiresAt.toISOString() ?? null,
    };
  }

  const LEAD_INCLUDE = {
    contact: { select: { id: true, name: true, phone: true, email: true } },
    form: true,
    payload: { select: { payload: true, expiresAt: true } },
  } as const;

  return {
    async accept(change) {
      const ctx = getContext();
      const businessId = ctx.requireBusinessId();
      return ctx.db.$transaction(async (tx) => {
        const [event] = await tx.webhookEvent.createManyAndReturn({
          data: [
            {
              businessId,
              platform: 'meta',
              eventKey: eventKeyOf(change.pageId, change.leadId),
              topic: 'leadgen',
              receivedAt: now(),
              payload: {
                leadId: change.leadId,
                pageId: change.pageId,
                formId: change.formId,
                adId: change.adId,
                createdTime: change.createdTime,
              },
            },
          ],
          skipDuplicates: true,
        });
        if (event === undefined) return 'duplicate';
        const stored = await tx.metaLead.findFirst({
          where: { metaLeadId: change.leadId },
          select: { id: true },
        });
        if (stored !== null) {
          await tx.webhookEvent.update({
            where: { id: event.id },
            data: { status: 'processed', processedAt: now() },
          });
          return 'duplicate';
        }
        await enqueueInTransaction(tx, metaLeadProcessJob, {
          businessId,
          correlationId: ctx.correlationId,
          metaLeadId: change.leadId,
          pageId: change.pageId,
          webhookEventId: event.id,
        });
        return 'queued';
      });
    },

    async process({ metaLeadId, pageId, webhookEventId, logger }) {
      const stored = await db().metaLead.findFirst({
        where: { metaLeadId },
        select: { id: true },
      });
      if (stored !== null) {
        await db().webhookEvent.updateMany({
          where: { id: webhookEventId, status: { in: ['received', 'failed'] } },
          data: { status: 'processed', processedAt: now(), error: null },
        });
        return 'duplicate';
      }
      // Erased meanwhile: not even read from Meta again.
      if ((await erasedLeads(db(), pageId, [metaLeadId])).has(metaLeadId)) return 'duplicate';
      const page = await subscribedPage(pageId);
      if (page === null) {
        logger.info({ metaLeadId, pageId, outcome: 'page_not_subscribed' }, 'meta lead ignored');
        await markEvent(webhookEventId, 'ignored', 'page_not_subscribed');
        return 'ignored';
      }
      if (meta === null) throw metaNotConfigured();
      const token = await pageTokenOf(vault, pageId);
      if (token === null) {
        logger.warn({ metaLeadId, pageId, outcome: 'page_token_missing' }, 'meta lead not read');
        await markEvent(webhookEventId, 'failed', 'page_token_missing');
        return 'failed';
      }
      const event = await db().webhookEvent.findFirst({
        where: { id: webhookEventId },
        select: { payload: true },
      });
      const hint = webhookHintSchema.safeParse(event?.payload);
      let node: LeadNode;
      try {
        node = await readLead(meta, token, metaLeadId);
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        const outage = metaOutage(error);
        if (outage !== null) throw outage;
        logger.warn({ metaLeadId, pageId, metaError: error.kind }, 'meta lead not read');
        await lookAtConnection(error);
        await markEvent(webhookEventId, 'failed', `meta_${error.kind}`);
        return 'failed';
      }
      const result = await store(node, {
        via: 'webhook',
        pageId,
        formId: hint.success ? hint.data.formId : null,
        adId: hint.success ? hint.data.adId : null,
      });
      return result.outcome;
    },

    async markEventFailed(webhookEventId, code) {
      await markEvent(webhookEventId, 'failed', code);
    },

    store,

    async safetyNet({ taskId, logger }) {
      const at = now();
      const next = new Date(at.getTime() + SAFETY_NET_INTERVAL_MS);
      const pages = await db().connectedAsset.findMany({
        where: { kind: 'page', leadWebhookStatus: 'subscribed' },
        select: { externalId: true },
      });
      // No Page sends leads any more: the chain ends (subscribing again starts it).
      if (pages.length === 0) return { forms: 0, added: 0, repeating: false };
      const connection = await db().connectedAccount.findFirst({
        where: { provider: 'meta' },
        select: { status: true },
      });
      if (
        meta === null ||
        connection === null ||
        (connection.status !== 'active' && connection.status !== 'expiring')
      ) {
        return {
          forms: 0,
          added: 0,
          repeating: await repeatOrStop(metaLeadsSafetyNetJob.name, taskId, next),
        };
      }
      const windowStart = new Date(at.getTime() - SAFETY_NET_WINDOW_MS);
      const forms = await db().leadForm.findMany({
        where: {
          pageExternalId: { in: pages.map((p) => p.externalId) },
          status: { notIn: ['archived', 'deleted'] },
        },
        // Least recently checked first (never checked before all): every form gets its turn.
        orderBy: [{ lastCheckedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        take: SAFETY_NET_MAX_FORMS,
      });
      const tokens = new Map<string, string | null>();
      let added = 0;
      let checked = 0;
      // Its turn is over, read or not: a form that keeps failing never holds up the others. What it
      // read up to (leadsCheckedAt) only moves on when Meta answered.
      const turnTaken = (id: string, read: boolean) =>
        db().leadForm.update({
          where: { id },
          data: { lastCheckedAt: at, ...(read ? { leadsCheckedAt: at } : {}) },
        });
      for (const form of forms) {
        if (!tokens.has(form.pageExternalId)) {
          tokens.set(form.pageExternalId, await pageTokenOf(vault, form.pageExternalId));
        }
        const token = tokens.get(form.pageExternalId) ?? null;
        if (token === null) {
          await turnTaken(form.id, false);
          continue;
        }
        const from = (form.leadsCheckedAt ?? form.createdAt).getTime() - SAFETY_NET_OVERLAP_MS;
        let nodes: LeadNode[];
        try {
          nodes = await readFormLeads(
            meta,
            token,
            form.metaFormId,
            new Date(Math.max(from, windowStart.getTime())),
          );
        } catch (error) {
          if (!(error instanceof MetaApiError)) throw error;
          logger.warn({ leadFormId: form.id, metaError: error.kind }, 'safety net: form not read');
          // Meta is down or slowing us: stop here, the next run continues.
          if (metaOutage(error) !== null) break;
          await lookAtConnection(error);
          await turnTaken(form.id, false);
          continue;
        }
        checked += 1;
        const known = new Set(
          (
            await db().metaLead.findMany({
              where: { metaLeadId: { in: nodes.map((n) => n.id) } },
              select: { metaLeadId: true },
            })
          ).map((l) => l.metaLeadId),
        );
        const erased = await erasedLeads(
          db(),
          form.pageExternalId,
          nodes.map((n) => n.id).filter((id) => !known.has(id)),
        );
        for (const node of nodes) {
          if (known.has(node.id) || erased.has(node.id)) continue;
          const result = await store(node, {
            via: 'safety_net',
            pageId: form.pageExternalId,
            formId: form.metaFormId,
            adId: null,
          });
          if (result.outcome === 'stored') added += 1;
        }
        await turnTaken(form.id, true);
      }
      if (added > 0)
        logger.info({ added, forms: checked }, 'safety net found leads the webhook missed');
      return {
        forms: checked,
        added,
        repeating: await repeatOrStop(metaLeadsSafetyNetJob.name, taskId, next),
      };
    },

    async cleanup(taskId) {
      const at = now();
      const payloads = await db().metaLeadPayload.deleteMany({ where: { expiresAt: { lte: at } } });
      const events = await db().webhookEvent.deleteMany({
        where: { receivedAt: { lte: new Date(at.getTime() - WEBHOOK_EVENTS_KEPT_MS) } },
      });
      const [nextPayload, nextEvent] = await Promise.all([
        db().metaLeadPayload.findFirst({
          orderBy: { expiresAt: 'asc' },
          select: { expiresAt: true },
        }),
        db().webhookEvent.findFirst({
          orderBy: { receivedAt: 'asc' },
          select: { receivedAt: true },
        }),
      ]);
      const due = [
        nextPayload?.expiresAt.getTime(),
        nextEvent === null ? undefined : nextEvent.receivedAt.getTime() + WEBHOOK_EVENTS_KEPT_MS,
      ].filter((t): t is number => t !== undefined);
      if (due.length > 0) {
        // Never sooner than a minute from now (a row due "now" was just deleted).
        const runAt = new Date(Math.max(Math.min(...due), at.getTime() + 60_000));
        await repeatOrStop(metaLeadsCleanupJob.name, taskId, runAt);
      }
      return { payloads: payloads.count, webhookEvents: events.count };
    },

    async list(query) {
      const rows = await db().metaLead.findMany({
        where: {
          ...(query.formId === undefined ? {} : { leadFormId: query.formId }),
          ...(query.metaCampaignId === undefined ? {} : { metaCampaignId: query.metaCampaignId }),
          ...(query.contactOutcome === undefined ? {} : { contactOutcome: query.contactOutcome }),
          ...(query.from === undefined && query.to === undefined
            ? {}
            : {
                receivedAt: {
                  ...(query.from === undefined ? {} : { gte: new Date(query.from) }),
                  ...(query.to === undefined ? {} : { lt: new Date(query.to) }),
                },
              }),
          ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
        },
        include: LEAD_INCLUDE,
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      return {
        data: page.map(toView),
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async get(leadId) {
      const row = await db().metaLead.findFirst({ where: { id: leadId }, include: LEAD_INCLUDE });
      if (row === null) throw new NotFoundError();
      return toView(row);
    },
  };
}
