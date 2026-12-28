/** The leads inbox: words for a lead and the filters' way to the API (contracts shared/lead-forms.ts). */
import type { LEAD_CONTACT_OUTCOMES, Lead } from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import type { LeadsQuery } from '@/lib/api/endpoints-lead-forms';
import { dayStartUtc, nextDay } from '@/lib/format';

export type LeadOutcome = (typeof LEAD_CONTACT_OUTCOMES)[number];

export const OUTCOME_BADGES: Readonly<Record<LeadOutcome, { label: string; tone: BadgeTone }>> = {
  created: { label: 'New contact', tone: 'success' },
  matched: { label: 'Known contact', tone: 'brand' },
  no_contact: { label: 'No contact details', tone: 'warning' },
};

export function leadName(lead: Lead): string {
  return (
    lead.contact?.name ??
    lead.contact?.phone ??
    lead.contact?.email ??
    lead.answers?.find((item) => item.question === 'full_name')?.answer ??
    'Lead without a name'
  );
}

/** Campaign names are not part of a lead yet, so Meta's campaign ID is shown as an ID. */
export function leadSourceText(lead: Lead): string {
  if (lead.source.isOrganic) return 'Not from an ad';
  return lead.source.metaCampaignId === null
    ? 'Facebook ad'
    : `Facebook campaign ${lead.source.metaCampaignId}`;
}

export type LeadFilters = {
  formId: string;
  outcome: LeadOutcome | '';
  /** Calendar days in the business's timezone; both are included. */
  from: string;
  to: string;
};
export const ALL_LEADS: LeadFilters = { formId: '', outcome: '', from: '', to: '' };

export function toLeadsQuery(filters: LeadFilters, timezone: string): LeadsQuery {
  const from = dayStartUtc(filters.from, timezone);
  // The API's `to` is not included, so the last day ends where the next one starts.
  const dayAfter = nextDay(filters.to);
  const to = dayAfter === null ? null : dayStartUtc(dayAfter, timezone);
  return {
    ...(filters.formId === '' ? {} : { formId: filters.formId }),
    ...(filters.outcome === '' ? {} : { contactOutcome: filters.outcome }),
    ...(from === null ? {} : { from }),
    ...(to === null ? {} : { to }),
  };
}
