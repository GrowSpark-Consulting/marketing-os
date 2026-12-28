/**
 * Shared by lead forms (lead-forms.ts) and leads (leads.ts), day 16: the Page token from the vault,
 * the stored JSON shapes of a form, the form view, and releasing a Page's lead subscription on Meta.
 */
import {
  LEAD_FORM_LOCALES,
  LEAD_FORM_STATUSES,
  leadFormQuestionSchema,
  leadFormThankYouSchema,
  type LeadForm as LeadFormView,
  type LeadFormQuestion,
} from '@marketing-os/contracts';
import {
  MetaApiError,
  unsubscribePageFromApp,
  type MetaClient,
} from '@marketing-os/connector-meta';
import { getContext } from '@marketing-os/core';
import type { LeadForm } from '@marketing-os/db';
import type { Vault } from '@marketing-os/vault';
import { z } from 'zod';
import { userNames } from '../approvals.js';
import type { ForwarderHub } from './forwarder.js';

/** The checkbox keys we give Meta for consent (custom_disclaimer checkboxes). */
export const CONSENT_KEYS = { whatsapp: 'consent_whatsapp', email: 'consent_email' } as const;

/** Raw Meta lead payloads are kept this long (Week 3 plan D18). */
export const RAW_LEAD_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** Webhook events are kept this long (well past Meta's 36 hours of retries). */
export const WEBHOOK_EVENTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const consentChannelStored = z.object({ text: z.string(), key: z.string() }).nullable().catch(null);
export const storedConsentSchema = z.object({
  intro: z.string(),
  whatsapp: consentChannelStored,
  email: consentChannelStored,
});
export type StoredConsent = z.infer<typeof storedConsentSchema>;

const storedQuestionsSchema = z.array(leadFormQuestionSchema).catch([]);
const storedPrivacySchema = z
  .object({ url: z.string(), linkText: z.string() })
  .nullable()
  .catch(null);
const storedThankYouSchema = leadFormThankYouSchema.nullable().catch(null);

export function questionsOf(form: Pick<LeadForm, 'questions'>): LeadFormQuestion[] {
  return storedQuestionsSchema.parse(form.questions);
}

export function consentOf(form: Pick<LeadForm, 'consent' | 'origin'>): StoredConsent | null {
  // Forms made in Meta's own tools never record consent: their checkboxes are not ours.
  if (form.origin !== 'marketing_os' || form.consent === null) return null;
  const parsed = storedConsentSchema.safeParse(form.consent);
  return parsed.success ? parsed.data : null;
}

const statusOf = (status: string): LeadFormView['status'] =>
  (LEAD_FORM_STATUSES as readonly string[]).includes(status)
    ? (status as LeadFormView['status'])
    : 'unknown';

const localeOf = (locale: string | null): LeadFormView['locale'] =>
  locale !== null && (LEAD_FORM_LOCALES as readonly string[]).includes(locale)
    ? (locale as LeadFormView['locale'])
    : null;

/** Our form rows as the contract's forms (Page names and asset IDs looked up once). */
export async function toLeadFormViews(rows: readonly LeadForm[]): Promise<LeadFormView[]> {
  if (rows.length === 0) return [];
  const db = getContext().db;
  const pageIds = [...new Set(rows.map((row) => row.pageExternalId))];
  const pages = await db.connectedAsset.findMany({
    where: { kind: 'page', externalId: { in: pageIds } },
    select: { id: true, externalId: true, name: true },
  });
  const byPage = new Map(pages.map((page) => [page.externalId, page]));
  const names = await userNames(
    rows.flatMap((row) => (row.createdByUserId === null ? [] : [row.createdByUserId])),
  );
  return rows.map((row) => {
    const page = byPage.get(row.pageExternalId);
    const consent = consentOf(row);
    return {
      id: row.id,
      metaFormId: row.metaFormId,
      page: {
        assetId: page?.id ?? null,
        externalId: row.pageExternalId,
        name: page?.name ?? null,
      },
      name: row.name,
      status: statusOf(row.status),
      origin: row.origin,
      locale: localeOf(row.locale),
      questions: questionsOf(row),
      consent:
        consent === null
          ? null
          : {
              intro: consent.intro,
              whatsapp: consent.whatsapp === null ? null : { text: consent.whatsapp.text },
              email: consent.email === null ? null : { text: consent.email.text },
            },
      privacyPolicy: storedPrivacySchema.parse(row.privacyPolicy),
      thankYou: storedThankYouSchema.parse(row.thankYou),
      leadsCount: row.leadsCount,
      lastLeadAt: row.lastLeadAt?.toISOString() ?? null,
      createdBy: {
        type: row.createdByType,
        userId: row.createdByUserId,
        name: row.createdByUserId === null ? null : (names.get(row.createdByUserId) ?? null),
      },
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

/**
 * The Page token of a Page (vault kind `meta_page`, external reference = the Page's Meta ID, D23 day
 * 15), decrypted in memory at the moment of use. Null when there is none (or no vault on this
 * server). Never kept or logged.
 */
export async function pageTokenOf(
  vault: Vault | null,
  pageExternalId: string,
): Promise<string | null> {
  if (vault === null) return null;
  let cursor: string | undefined;
  do {
    const page = await vault.list({
      kind: 'meta_page',
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const found = page.data.find(
      (info) => info.externalRef === pageExternalId && info.status !== 'revoked',
    );
    if (found !== undefined) return vault.get(found.id);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return null;
}

/**
 * Removes our app's lead subscription from these Pages on Meta (app token: works after the Page
 * token is gone). Best effort: Meta being down never blocks a disconnect or a deselection, and a
 * Page that still sends leads is ignored by the webhook (no business receives it). Returns the Pages
 * Meta did not confirm. Day 22: only then does the forwarder's hub hear of it, so that another deployment
 * never has the Page while we still take its subscription away.
 */
export async function releaseLeadPagesOnMeta(
  meta: MetaClient | null,
  pageExternalIds: readonly string[],
  hub?: Pick<ForwarderHub, 'releasePages'>,
): Promise<string[]> {
  const failed: string[] = [];
  for (const pageId of pageExternalIds) {
    if (meta === null) {
      failed.push(pageId);
      continue;
    }
    try {
      if (!(await unsubscribePageFromApp(meta, pageId))) failed.push(pageId);
    } catch (error) {
      if (!(error instanceof MetaApiError)) throw error;
      failed.push(pageId);
    }
  }
  await hub?.releasePages(pageExternalIds);
  return failed;
}
