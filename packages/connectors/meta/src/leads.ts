/**
 * Lead ads (Week 3 plan day 16; D23 "Day 16 results"): instant forms, leads, the Page subscription
 * and Meta's lead webhook. Field names checked in Meta's docs on 26 Dec 2026 (Graph API v27.0):
 * "Create lead ads" (Page `leadgen_forms` edge and its parameters), "Retrieving leads" (lead
 * `field_data`, `custom_disclaimer_responses`, the form's `leads` edge with `filtering` on
 * `time_created`), "Webhooks for Leads" and "Getting started" (payload, X-Hub-Signature-256,
 * verification) and the Page `subscribed_apps` reference. Meta's Lead and LeadgenForm node reference
 * pages were not reachable that day: the fields marked "confirm live" in D23 come from Meta's
 * examples, and Zod drops anything else.
 *
 * Every call carries the Page access token from the vault (kind `meta_page`), except removing our
 * own subscription, which uses the app token (works after the Page token is gone). Payloads are
 * personal data: this module never logs them.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { MetaClient } from './client.js';

const idString = z
  .union([z.string().regex(/^\d{1,32}$/), z.number().int().nonnegative()])
  .transform(String);

// ---- Forms ----------------------------------------------------------------------------------------------

/** Meta's question types we create (Page leadgen_forms `questions[].type`). */
export const META_STANDARD_QUESTION_TYPES = {
  full_name: 'FULL_NAME',
  phone: 'PHONE',
  email: 'EMAIL',
  city: 'CITY',
} as const;

export interface MetaFormQuestion {
  type: 'FULL_NAME' | 'PHONE' | 'EMAIL' | 'CITY' | 'CUSTOM';
  key: string;
  label?: string;
  options?: { value: string; key: string }[];
}

export interface MetaFormSpec {
  name: string;
  /** Meta's locale, upper case (e.g. EN_US). */
  locale: string;
  questions: MetaFormQuestion[];
  privacyPolicy: { url: string; linkText: string };
  thankYou: {
    title: string;
    body?: string;
    buttonType: 'VIEW_WEBSITE' | 'CALL_BUSINESS' | 'NONE';
    buttonText?: string;
    websiteUrl?: string;
    businessPhoneNumber?: string;
  };
  /** Consent checkboxes (`custom_disclaimer`); omitted when the form asks for none. */
  consent?: {
    title?: string;
    body: string;
    checkboxes: { key: string; text: string }[];
  };
}

const createdSchema = z.object({ id: idString });

/**
 * `POST /{page-id}/leadgen_forms` with the Page token. The form is shown only to people the ad
 * targets (`block_display_for_non_targeted_viewer`, never shared organically). Consent checkboxes
 * are optional and unticked by default (consent must be freely given). Not retried on a timeout:
 * a retry could make a second form.
 */
export async function createLeadForm(
  client: MetaClient,
  pageToken: string,
  pageId: string,
  spec: MetaFormSpec,
): Promise<{ id: string }> {
  const thankYou: Record<string, string> = {
    title: spec.thankYou.title,
    button_type: spec.thankYou.buttonType,
  };
  if (spec.thankYou.body !== undefined) thankYou['body'] = spec.thankYou.body;
  if (spec.thankYou.buttonText !== undefined) thankYou['button_text'] = spec.thankYou.buttonText;
  if (spec.thankYou.websiteUrl !== undefined) thankYou['website_url'] = spec.thankYou.websiteUrl;
  if (spec.thankYou.businessPhoneNumber !== undefined) {
    thankYou['business_phone_number'] = spec.thankYou.businessPhoneNumber;
  }
  const body = await client.post(pageToken, `${pageId}/leadgen_forms`, {
    name: spec.name,
    locale: spec.locale,
    questions: JSON.stringify(spec.questions),
    privacy_policy: JSON.stringify({
      url: spec.privacyPolicy.url,
      link_text: spec.privacyPolicy.linkText,
    }),
    thank_you_page: JSON.stringify(thankYou),
    block_display_for_non_targeted_viewer: true,
    ...(spec.consent === undefined
      ? {}
      : {
          custom_disclaimer: JSON.stringify({
            ...(spec.consent.title === undefined ? {} : { title: spec.consent.title }),
            body: { text: spec.consent.body },
            checkboxes: spec.consent.checkboxes.map((box) => ({
              key: box.key,
              text: box.text,
              is_required: false,
              is_checked_by_default: false,
            })),
          }),
        }),
  });
  return createdSchema.parse(body);
}

const formQuestionSchema = z
  .object({
    key: z.string().optional(),
    label: z.string().optional(),
    type: z.string(),
    options: z
      .array(z.object({ value: z.string().optional(), key: z.string().optional() }).loose())
      .optional(),
  })
  .loose();

export const leadFormNodeSchema = z.object({
  id: idString,
  name: z.string().optional(),
  /** ACTIVE or ARCHIVED (also DELETED, DRAFT): confirm live. */
  status: z.string().optional(),
  locale: z.string().optional(),
  questions: z.array(formQuestionSchema).optional(),
});
export type LeadFormNode = z.infer<typeof leadFormNodeSchema>;

/** `GET /{page-id}/leadgen_forms` with the Page token: the forms on the Page (every page of them). */
export async function readPageLeadForms(
  client: MetaClient,
  pageToken: string,
  pageId: string,
): Promise<LeadFormNode[]> {
  const rows = await client.getAll(pageToken, `${pageId}/leadgen_forms`, {
    fields: 'id,name,status,locale,questions',
  });
  // One malformed row must not hide the others.
  return rows.flatMap((row) => {
    const parsed = leadFormNodeSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

// ---- Page subscription ----------------------------------------------------------------------------------

const successSchema = z.object({
  success: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform((v) => v === true || v === 'true'),
});

/**
 * `POST /{page-id}/subscribed_apps` with `subscribed_fields=leadgen` and the Page token: Meta then
 * sends this Page's new leads to our app's webhook. Idempotent (retried on an outage).
 */
export async function subscribePageToLeads(
  client: MetaClient,
  pageToken: string,
  pageId: string,
): Promise<boolean> {
  const body = await client.post(
    pageToken,
    `${pageId}/subscribed_apps`,
    { subscribed_fields: 'leadgen' },
    { retry: true },
  );
  return successSchema.parse(body).success;
}

/**
 * `DELETE /{page-id}/subscribed_apps` with the app token: removes our app's subscription to the
 * Page (Meta: "an app can remove its own subscription with an App Access Token"), so it works after
 * the Page token was deleted (disconnect, deauthorise).
 */
export async function unsubscribePageFromApp(client: MetaClient, pageId: string): Promise<boolean> {
  return successSchema.parse(await client.deleteAsApp(`${pageId}/subscribed_apps`)).success;
}

// ---- Leads ---------------------------------------------------------------------------------------------

/** The lead fields we read (`GET /{lead-id}` and the form's `leads` edge). */
export const LEAD_FIELDS = [
  'id',
  'created_time',
  'form_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'is_organic',
  'field_data',
  'custom_disclaimer_responses',
] as const;

export const leadNodeSchema = z.object({
  id: idString,
  /** ISO 8601 with an offset, e.g. 2026-12-26T10:00:00+0000. */
  created_time: z.string(),
  form_id: idString.optional(),
  ad_id: idString.optional(),
  adset_id: idString.optional(),
  campaign_id: idString.optional(),
  is_organic: z.union([z.boolean(), z.literal('1'), z.literal('0')]).optional(),
  field_data: z
    .array(z.object({ name: z.string(), values: z.array(z.string()).optional() }).loose())
    .default([]),
  custom_disclaimer_responses: z
    .array(
      z
        .object({
          checkbox_key: z.string(),
          /** "1" when ticked, "" when not (Meta's example); a boolean is accepted too. */
          is_checked: z.union([z.string(), z.boolean()]).optional(),
        })
        .loose(),
    )
    .default([]),
});
export type LeadNode = z.infer<typeof leadNodeSchema>;

/** `GET /{lead-id}?fields=…` with the Page token (needs leads_retrieval). */
export async function readLead(
  client: MetaClient,
  pageToken: string,
  leadId: string,
): Promise<LeadNode> {
  return leadNodeSchema.parse(
    await client.get(pageToken, leadId, { fields: LEAD_FIELDS.join(',') }),
  );
}

/**
 * `GET /{form-id}/leads` with `filtering=[{field:'time_created',operator:'GREATER_THAN',value:<unix>}]`
 * (Meta's "Retrieving leads", bulk read): the form's leads created after `since`, every page.
 */
export async function readFormLeads(
  client: MetaClient,
  pageToken: string,
  formId: string,
  since: Date,
): Promise<LeadNode[]> {
  const rows = await client.getAll(pageToken, `${formId}/leads`, {
    fields: LEAD_FIELDS.join(','),
    filtering: JSON.stringify([
      {
        field: 'time_created',
        operator: 'GREATER_THAN',
        value: Math.floor(since.getTime() / 1000),
      },
    ]),
  });
  return rows.flatMap((row) => {
    const parsed = leadNodeSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Meta's `created_time` (`2026-12-26T10:00:00+0000`) as a Date; null when unreadable. */
export function leadCreatedAt(createdTime: string): Date | null {
  const iso = createdTime.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A consent checkbox counts only when Meta says it was ticked. */
export function isTicked(value: string | boolean | undefined): boolean {
  return value === true || value === '1' || value === 'true';
}

// ---- Webhook --------------------------------------------------------------------------------------------

/** The signature header Meta sends with every webhook POST. */
export const META_SIGNATURE_HEADER = 'x-hub-signature-256';

/**
 * Checks `X-Hub-Signature-256: sha256=<hex>`: HMAC-SHA256 of the RAW request body with our app
 * secret, compared in constant time. Anything malformed is false.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (typeof header !== 'string') return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (match?.[1] === undefined) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const given = Buffer.from(match[1], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** For tests and the local test tool: the header Meta would send for this body. */
export function signWebhookForTest(rawBody: string | Buffer, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

const leadgenValueSchema = z
  .object({
    leadgen_id: idString,
    page_id: idString,
    form_id: idString.optional(),
    ad_id: idString.optional(),
    adgroup_id: idString.optional(),
    created_time: z.number().int().optional(),
  })
  .loose();

const webhookSchema = z
  .object({
    object: z.string(),
    entry: z
      .array(
        z
          .object({
            id: idString.optional(),
            time: z.number().optional(),
            changes: z
              .array(z.object({ field: z.string(), value: z.unknown() }).loose())
              .default([]),
          })
          .loose(),
      )
      .default([]),
  })
  .loose();

/** One new lead announced by Meta's webhook (IDs only: Meta sends no answers). */
export interface LeadgenChange {
  leadId: string;
  pageId: string;
  formId: string | null;
  adId: string | null;
  createdTime: number | null;
}

/**
 * The `leadgen` changes of a Page webhook call (`object: "page"`, `entry[].changes[]` with
 * `field: "leadgen"`). Null when the body is not a Page webhook; other fields and malformed changes
 * are skipped. Meta may batch many changes in one call.
 */
export function parseLeadgenWebhook(body: unknown): LeadgenChange[] | null {
  const parsed = webhookSchema.safeParse(body);
  if (!parsed.success || parsed.data.object !== 'page') return null;
  const changes: LeadgenChange[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (change.field !== 'leadgen') continue;
      const value = leadgenValueSchema.safeParse(change.value);
      if (!value.success) continue;
      changes.push({
        leadId: value.data.leadgen_id,
        pageId: value.data.page_id,
        formId: value.data.form_id ?? null,
        adId: value.data.ad_id ?? null,
        createdTime: value.data.created_time ?? null,
      });
    }
  }
  return changes;
}
