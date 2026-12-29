/**
 * Consent for messages (Week 2 plan day 11; V1 plan 9.1; D19; rule approved 19 Dec 2026).
 *
 *   const { allowed, excluded } = await contactConsent.filterEligible(contactIds, 'whatsapp');
 *
 * One rule for every sender (the gateway, the approval re-check, the send job, broadcasts in week 7,
 * lead replies): a contact may be messaged on a channel only when
 * - it exists in the current business and is not deleted or being erased (else `not_found`);
 * - it has an address for the channel: a phone for WhatsApp (and SMS later), an email for email
 *   (else `no_phone` / `no_email`);
 * - its latest consent record for the channel (the one recorded last) is `granted` (none: `no_consent`; withdrawn:
 *   `withdrawn`). No record means no consent.
 *
 * It never refuses the whole list: the caller sends to `allowed` only. The gateway refuses an action
 * (409 `no_eligible_recipients`) only when nobody is allowed. Consent is checked when the action is
 * asked for, again on approve, and again in the job right before sending (it may be withdrawn while
 * an approval waits). Reads only the current business (tenant client).
 */
import { SEGMENT_EXCLUSION_REASONS, type ConsentChannel } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';

/** The contract's list (segments show the same reasons). */
export const EXCLUSION_REASONS = SEGMENT_EXCLUSION_REASONS;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export interface Eligibility {
  /** In the order given, each ID once. */
  allowed: string[];
  excluded: { contactId: string; reason: ExclusionReason }[];
}

export interface ConsentFilter {
  filterEligible(contactIds: readonly string[], channel: ConsentChannel): Promise<Eligibility>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 1000;

async function filterEligible(
  contactIds: readonly string[],
  channel: ConsentChannel,
): Promise<Eligibility> {
  const db = getContext().db;
  const ids = [...new Set(contactIds)];
  const valid = ids.filter((id) => UUID.test(id));
  const contacts = new Map<string, { phone: string | null; email: string | null }>();
  const latest = new Map<string, 'granted' | 'withdrawn'>();
  for (let start = 0; start < valid.length; start += CHUNK) {
    const chunk = valid.slice(start, start + CHUNK);
    const [rows, consents] = await Promise.all([
      db.contact.findMany({
        where: { id: { in: chunk }, deletedAt: null, eraseRequestedAt: null },
        select: { id: true, phone: true, email: true },
      }),
      db.contactConsent.findMany({
        where: { contactId: { in: chunk }, channel },
        select: { contactId: true, status: true },
        // Latest first (recorded last; the ID breaks a tie): the first row per contact wins.
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    for (const row of rows) contacts.set(row.id, { phone: row.phone, email: row.email });
    for (const consent of consents) {
      if (!latest.has(consent.contactId)) latest.set(consent.contactId, consent.status);
    }
  }

  const result: Eligibility = { allowed: [], excluded: [] };
  for (const contactId of ids) {
    const contact = contacts.get(contactId);
    let reason: ExclusionReason | undefined;
    if (contact === undefined) reason = 'not_found';
    else if (channel === 'email' && contact.email === null) reason = 'no_email';
    else if (channel !== 'email' && contact.phone === null) reason = 'no_phone';
    else if (!latest.has(contactId)) reason = 'no_consent';
    else if (latest.get(contactId) === 'withdrawn') reason = 'withdrawn';
    if (reason === undefined) result.allowed.push(contactId);
    else result.excluded.push({ contactId, reason });
  }
  return result;
}

/** The real consent check, on the current business's contacts. */
export const contactConsent: ConsentFilter = { filterEligible };

/** Counts per reason, for logs, approval details and error details (no contact IDs). */
export function exclusionCounts(
  eligibility: Eligibility,
): Partial<Record<ExclusionReason, number>> {
  const counts: Partial<Record<ExclusionReason, number>> = {};
  for (const { reason } of eligibility.excluded) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}
