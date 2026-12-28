/**
 * The one way from a form on a customer website into contacts (V1 plan 3.2 and 9.1; D19, D33). The website
 * module calls it; it never touches the contact tables itself.
 *
 *   contacts.fromWebsiteForm(ctx, submission, { inTransaction })
 *
 * In one serializable transaction, run again when it collides with another one:
 * - `findOrCreateContact`: the same normalising, matching, filling, duplicate flags and returning-lead rules as
 *   a Meta lead; consent only from the boxes in `consents`, with their exact wording, the page and the browser.
 * - The lead (`website_leads`), the timeline entry `form.submitted`, `lead.received` with source `website_form`,
 *   and an activity entry with IDs only. Without a usable phone or email: none of these.
 * - `inTransaction`: what the caller has to store together with it (its own submission row, the team's alert).
 *
 * The business is the one of the context. IDs in the address (`utm_campaign`, `utm_content`) are the visitor's
 * word: they count only when they are this business's own campaign and ad; an unknown one and another
 * business's look the same, and the lead is stored without a campaign.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  WEBSITE_FORM_LIMITS,
  websiteFormSubmissionSchema,
  type LeadStatus,
  type WebsiteFormOutcome,
  type WebsiteFormSubmission,
} from '@marketing-os/contracts';
import {
  addEvent,
  ContextError,
  findOrCreateContact,
  getContext,
  recordActivity,
  touchData,
  type ExecutionContext,
  type TouchFacts,
} from '@marketing-os/core';
import { classifyDatabaseError, runSerializable, type TenantTransaction } from '@marketing-os/db';
import { publishLeadReceived } from '@marketing-os/queue';
import { z } from 'zod';

export interface WebsiteFormResult {
  outcome: WebsiteFormOutcome;
  /** Null only for `no_contact`. */
  contactId: string | null;
  /** Our lead (`website_leads`), the `leadId` of `lead.received`; null for `no_contact`. */
  leadId: string | null;
  /** This submission raised a possible duplicate, which waits for review in Contacts. */
  duplicateFlagged: boolean;
  /** What an existing contact was before; Lost has become New. Null for a new one. For the team's alert. */
  previousLeadStatus: LeadStatus | null;
  /** This business's campaign (and ad) that brought the visitor. */
  campaign: { campaignId: string; adId: string | null } | null;
  /** This submission was stored before: nothing was written now. */
  repeated: boolean;
}

export interface WebsiteFormOptions {
  /**
   * Runs last in the same transaction, for every outcome except a repeated submission. Throwing undoes all of
   * it. It may run more than once (the transaction is tried again), so it may only write through `tx`.
   */
  inTransaction?: (tx: TenantTransaction, result: WebsiteFormResult) => Promise<void>;
  now?: () => Date;
}

type Submission = z.output<typeof websiteFormSubmissionSchema>;

/** What PostgreSQL can store: no NUL, no half characters. */
const storable = (text: string, max: number) =>
  text.replaceAll('\u0000', '').slice(0, max).toWellFormed();
const UTM_MAX = 200;
const USER_AGENT_MAX = 500;

const campaignIdSchema = z.uuidv7();
function idIn(value: string | null | undefined): string | null {
  const id = campaignIdSchema.safeParse(value?.trim().toLowerCase());
  return id.success ? id.data : null;
}

/** This business's campaign behind the tags (day 19, D29). When the two disagree: none, rather than a wrong one. */
async function campaignOf(
  tx: TenantTransaction,
  utm: Submission['utm'],
): Promise<WebsiteFormResult['campaign']> {
  const adId = idIn(utm?.content);
  const campaignId = idIn(utm?.campaign);
  const ad =
    adId === null
      ? null
      : await tx.ad.findFirst({
          where: { id: adId },
          select: { id: true, adSet: { select: { campaignId: true } } },
        });
  const campaign =
    campaignId === null
      ? null
      : await tx.campaign.findFirst({ where: { id: campaignId }, select: { id: true } });
  // The address may have had a `utm_campaign` of its own: the ad still knows its campaign.
  if (ad === null) return campaign === null ? null : { campaignId: campaign.id, adId: null };
  if (campaign !== null && campaign.id !== ad.adSet.campaignId) return null;
  return { campaignId: ad.adSet.campaignId, adId: ad.id };
}

async function storeOnce(
  input: Submission,
  { inTransaction, now = () => new Date() }: WebsiteFormOptions,
): Promise<WebsiteFormResult> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  return runSerializable(ctx.db, async (tx) => {
    const at = now();
    const { submissionId, siteId, formId, pagePath } = input;
    const before = await tx.websiteLead.findFirst({ where: { submissionId } });
    if (before !== null) {
      const { campaignId, adId } = before;
      return {
        outcome: before.outcome,
        contactId: before.contactId,
        leadId: before.id,
        duplicateFlagged: before.duplicateFlagged,
        previousLeadStatus: before.previousLeadStatus,
        campaign: campaignId === null ? null : { campaignId, adId },
        repeated: true,
      };
    }

    const answers = input.fields.map((field) => ({
      ...field,
      label: storable(field.label, WEBSITE_FORM_LIMITS.labelMax),
      value: storable(field.value, WEBSITE_FORM_LIMITS.valueMax),
    }));
    const answer = (to: string) => answers.find((f) => f.contactField === to)?.value ?? null;
    const consentGiven = {
      whatsapp: input.consents.some((c) => c.channel === 'whatsapp'),
      email: input.consents.some((c) => c.channel === 'email'),
    };
    const page = storable(pagePath, WEBSITE_FORM_LIMITS.pagePathMax);
    const leadId = randomUUIDv7();
    const campaign = await campaignOf(tx, input.utm);
    const link = { campaignId: campaign?.campaignId ?? null, adId: campaign?.adId ?? null };
    const utm = Object.fromEntries(
      Object.entries(input.utm ?? {}).flatMap(([name, value]) => {
        const text = storable(value ?? '', UTM_MAX).trim();
        return text === '' ? [] : [[name, text]];
      }),
    );
    const touch: TouchFacts = {
      source: 'website_form',
      ref: `lead:${leadId}`,
      occurredAt: at,
      ...link,
      utm,
    };
    const found = await findOrCreateContact(tx, {
      name: answer('name'),
      phone: answer('phone'),
      email: answer('email'),
      city: answer('city'),
      source: 'form',
      touch,
      createdData: { leadId, formId },
      customText: Object.fromEntries(
        answers.flatMap((f) => (f.customFieldId === undefined ? [] : [[f.customFieldId, f.value]])),
      ),
      consents: input.consents.map((consent) => ({
        channel: consent.channel,
        wording: storable(consent.wording, WEBSITE_FORM_LIMITS.wordingMax),
        source: 'form' as const,
        ipAddress: input.ip,
        pagePath: page,
        userAgent: input.userAgent === null ? null : storable(input.userAgent, USER_AGENT_MAX),
      })),
    });
    const { contact, outcome, touchId } = found;
    if (contact === null || touchId === null || outcome === 'no_contact') {
      const nothing: WebsiteFormResult = {
        outcome: 'no_contact',
        contactId: null,
        leadId: null,
        duplicateFlagged: false,
        previousLeadStatus: null,
        campaign: null,
        repeated: false,
      };
      await inTransaction?.(tx, nothing);
      return nothing;
    }

    const previousLeadStatus = found.returning?.previousLeadStatus ?? null;
    const { duplicateFlagged } = found;
    await tx.websiteLead.create({
      data: {
        id: leadId,
        businessId,
        submissionId,
        siteId,
        formId,
        pagePath: page,
        contactId: contact.id,
        outcome,
        duplicateFlagged,
        previousLeadStatus,
        consentWhatsapp: consentGiven.whatsapp,
        consentEmail: consentGiven.email,
        ...link,
        utm,
        submittedAt: at,
      },
    });
    await addEvent(tx, contact.id, 'form.submitted', {
      leadId,
      submissionId,
      siteId,
      formId,
      formName: storable(input.formName, 200),
      pagePath: page,
      outcome,
      answers: answers.map((f) => ({ question: f.label, answer: f.value })),
      consentGiven,
      ...link,
      utm,
      touch: touchData(touchId, touch),
      ...(found.invalid.length === 0 ? {} : { invalid: found.invalid }),
      ...(previousLeadStatus === null ? {} : { previousLeadStatus }),
    });
    await publishLeadReceived(tx, {
      id: randomUUIDv7(),
      type: 'lead.received',
      version: 1,
      businessId,
      occurredAt: at.toISOString(),
      source: 'website_form',
      entityId: leadId,
      data: {
        leadId,
        contactId: contact.id,
        contactOutcome: outcome,
        hasPhone: contact.phone !== null,
        hasEmail: contact.email !== null,
        consentGiven,
        meta: null,
        website: { siteId, formId, submissionId, ...link },
      },
    });
    await recordActivity(
      'website.lead_received',
      { type: 'website_lead', id: leadId },
      null,
      {
        submissionId,
        siteId,
        formId,
        contactId: contact.id,
        contactOutcome: outcome,
        ...link,
        consentWhatsapp: consentGiven.whatsapp,
        consentEmail: consentGiven.email,
      },
      tx,
    );
    const result: WebsiteFormResult = {
      outcome,
      contactId: contact.id,
      leadId,
      duplicateFlagged,
      previousLeadStatus,
      campaign,
      repeated: false,
    };
    await inTransaction?.(tx, result);
    return result;
  });
}

export async function fromWebsiteForm(
  ctx: ExecutionContext,
  submission: WebsiteFormSubmission,
  options: WebsiteFormOptions = {},
): Promise<WebsiteFormResult> {
  // Everything below works in the current context: a stored one of another request must not slip in.
  if (ctx.requireBusinessId() !== getContext().requireBusinessId()) {
    throw new ContextError('contacts.fromWebsiteForm: this is not the current context.');
  }
  const input = websiteFormSubmissionSchema.parse(submission);
  try {
    return await storeOnce(input, options);
  } catch (error) {
    // The same submission twice at the same moment: the second one now finds the first.
    if (classifyDatabaseError(error) !== 'conflict') throw error;
    return storeOnce(input, options);
  }
}
