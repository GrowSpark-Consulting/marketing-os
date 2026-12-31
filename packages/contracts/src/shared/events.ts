/**
 * Domain events (DEV-A plan section 5; docs/events/README.md). Every event uses one versioned
 * envelope, `DomainEvent<T>`. Events travel through the outbox as jobs (CLAUDE.md rule 8): the
 * change and its event are written in the same transaction, and the job ID is `event-{id}`, so an
 * event is queued once. Each consumer handles an event ID once (its inbox, D43) and must be safe to retry.
 *
 * Payloads hold IDs, flags and counts only (rule 8: never message text or personal data). A consumer
 * reads what it needs (the contact's phone, the consent record) through the tenant client of the
 * event's business.
 *
 * Day 16: `lead.received`, written once per new lead from a Meta instant form (source
 * `meta_lead_ad`). Day 23: also for a website form, with source `website_form` (D33).
 * Week 8: `module.metrics_reported`, a module's numbers of one day for the main dashboard (D46).
 * Imported contacts never write `lead.received` (D24). The WhatsApp instant reply (Developer B, later) consumes it.
 */
import { z } from 'zod';
import { METRIC_MODULES, moduleMetricsSchema } from './metrics.js';

const uuid = z.uuid();
const isoDate = z.iso.datetime({ offset: false });
const metaId = z.string().regex(/^\d{1,32}$/);

/** The envelope of every domain event. `data` depends on `type` and `version`. */
export function domainEventSchema<T extends z.ZodType>(data: T) {
  return z.strictObject({
    /** UUID v7; consumers deduplicate on it. */
    id: uuid,
    /** e.g. `lead.received`. */
    type: z.string().regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/),
    /** The version of `data` for this type; a breaking change makes a new version. */
    version: z.int().positive(),
    businessId: uuid,
    /** When it happened (UTC). */
    occurredAt: isoDate,
    /** What produced it, e.g. `meta_lead_ad`. */
    source: z.string().regex(/^[a-z][a-z0-9_]*$/),
    /** The main record the event is about (for `lead.received`: the lead). */
    entityId: uuid,
    data,
  });
}

/**
 * What every version of every event has. An event on its way is checked with this only, so a newer version, written by a
 * newer deployment, reaches the consumers; each of them then checks the versions it knows (D43).
 */
export const domainEventEnvelopeSchema = z.looseObject({
  ...domainEventSchema(z.record(z.string(), z.unknown())).shape,
});
export type DomainEventEnvelope = z.infer<typeof domainEventEnvelopeSchema>;

/** The event types written today. */
export const DOMAIN_EVENT_TYPES = ['lead.received', 'module.metrics_reported'] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

// ---- lead.received (version 1) --------------------------------------------------------------------

/** Where the lead came from. */
export const LEAD_RECEIVED_SOURCES = ['meta_lead_ad', 'website_form'] as const;
export type LeadReceivedSource = (typeof LEAD_RECEIVED_SOURCES)[number];

/** How a Meta lead reached us: Meta's webhook, or the 15-minute safety net (it missed the webhook). */
export const META_LEAD_VIAS = ['webhook', 'safety_net'] as const;
export type MetaLeadVia = (typeof META_LEAD_VIAS)[number];

export const leadReceivedDataSchema = z.strictObject({
  /** Our lead record (Meta: `meta_leads.id`). Same as the envelope's `entityId`. */
  leadId: uuid,
  /** The contact the lead created or matched (V1 plan 9.1: one person per business). */
  contactId: uuid,
  /** `created`: a new contact; `matched`: an existing contact with the same phone or email. */
  contactOutcome: z.enum(['created', 'matched']),
  /** The contact now has a phone / an email (the instant reply needs one). */
  hasPhone: z.boolean(),
  hasEmail: z.boolean(),
  /**
   * Consent this lead gave, per channel, from an explicit consent question in the form (recorded on
   * the contact with the exact wording). False means this lead gave none: an earlier record may still
   * exist, so senders always check with the gateway's `consent.filterEligible`.
   */
  consentGiven: z.strictObject({ whatsapp: z.boolean(), email: z.boolean() }),
  /** Meta's IDs for a `meta_lead_ad` lead; null for other sources. */
  meta: z
    .strictObject({
      /** Our lead form, when Marketing OS knows the form. */
      formId: uuid.nullable(),
      metaFormId: metaId,
      metaPageId: metaId,
      metaAdId: metaId.nullable(),
      metaAdsetId: metaId.nullable(),
      metaCampaignId: metaId.nullable(),
      /** A lead from the form shown without an ad. */
      isOrganic: z.boolean(),
      via: z.enum(META_LEAD_VIAS),
    })
    .nullable(),
  /** Day 23: for a `website_form` lead; left out for other sources. */
  website: z
    .strictObject({
      siteId: uuid,
      formId: uuid,
      /** The website module's submission. */
      submissionId: uuid,
      /** This business's campaign and ad that brought the visitor, when the address said so. */
      campaignId: uuid.nullable(),
      adId: uuid.nullable(),
    })
    .optional(),
});
export type LeadReceivedData = z.infer<typeof leadReceivedDataSchema>;

export const leadReceivedEventSchema = domainEventSchema(leadReceivedDataSchema).extend({
  type: z.literal('lead.received'),
  version: z.literal(1),
  source: z.enum(LEAD_RECEIVED_SOURCES),
});
export type LeadReceivedEvent = z.infer<typeof leadReceivedEventSchema>;

// ---- module.metrics_reported (version 1) ----------------------------------------------------------

/** One day of one module, whole (metrics.ts). `source` is the module, `entityId` the business. */
export const moduleMetricsReportedEventSchema = domainEventSchema(moduleMetricsSchema).extend({
  type: z.literal('module.metrics_reported'),
  version: z.literal(1),
  source: z.enum(METRIC_MODULES),
});
export type ModuleMetricsReportedEvent = z.infer<typeof moduleMetricsReportedEventSchema>;
