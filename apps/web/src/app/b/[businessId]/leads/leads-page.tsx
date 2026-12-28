'use client';

import { LEAD_CONTACT_OUTCOMES, type Lead } from '@marketing-os/contracts';
import { useCallback, useState } from 'react';
import { AdsNav } from '@/components/ads/ads-nav';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import {
  ALL_LEADS,
  LeadDetailsDialog,
  OUTCOME_BADGES,
  leadName,
  leadSourceText,
  toLeadsQuery,
  type LeadFilters,
} from '@/components/leads';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InboxIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TextField } from '@/components/ui/text-field';
import { createLeadFormsEndpoints } from '@/lib/api/endpoints-lead-forms';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints, usePagedList } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/** Every lead from the business's instant forms, newest first (V1 plan 3.1, "Lead inbox"). */
export function LeadsPage({ initialLeadId }: { initialLeadId: string | null }) {
  const { business } = useBusiness();
  const api = useEndpoints(createLeadFormsEndpoints);
  const [filters, setFilters] = useState<LeadFilters>(ALL_LEADS);
  const [openLead, setOpenLead] = useState<{ id: string; lead: Lead | null } | null>(
    initialLeadId === null ? null : { id: initialLeadId, lead: null },
  );
  const more = usePendingAction();

  const query = toLeadsQuery(filters, business.timezone);
  const queryKey = JSON.stringify(query);
  const leads = usePagedList(
    `leads:${business.id}:${queryKey}`,
    useCallback(
      (cursor: string | undefined, signal?: AbortSignal) =>
        api.listLeads(
          business.id,
          { ...(JSON.parse(queryKey) as typeof query), cursor, limit: 25 },
          signal,
        ),
      [api, business.id, queryKey],
    ),
  );
  // For the filter only: the inbox works without it.
  const forms = useApiData(`leads-forms:${business.id}`, (signal) =>
    api.listLeadForms(business.id, { limit: 100 }, signal),
  );
  // A lead opened from the list is already here; one opened by a link is read.
  const linked = useApiData(
    openLead !== null && openLead.lead === null ? `lead:${business.id}:${openLead.id}` : null,
    (signal) => api.getLead(business.id, openLead?.id ?? '', signal),
  );
  const details =
    openLead === null
      ? null
      : openLead.lead !== null
        ? { status: 'ready' as const, lead: openLead.lead }
        : linked.state.status === 'success'
          ? { status: 'ready' as const, lead: linked.state.data }
          : linked.state.status === 'error'
            ? { status: 'error' as const, message: describeError(linked.state.error) }
            : { status: 'loading' as const };

  const change = (part: Partial<LeadFilters>) => {
    setFilters((current) => ({ ...current, ...part }));
  };
  const filtered = queryKey !== '{}';

  return (
    <>
      <AdsNav businessId={business.id} />
      <PageHeader
        title="Leads"
        description="People who filled in one of your Facebook or Instagram forms."
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          label="Form"
          value={filters.formId}
          onChange={(event) => {
            change({ formId: event.target.value });
          }}
        >
          <option value="">All forms</option>
          {(forms.state.status === 'success' ? forms.state.data.data : []).map((form) => (
            <option key={form.id} value={form.id}>
              {form.name}
            </option>
          ))}
        </Select>
        <Select
          label="Contact"
          value={filters.outcome}
          onChange={(event) => {
            const value = event.target.value;
            change({ outcome: LEAD_CONTACT_OUTCOMES.find((item) => item === value) ?? '' });
          }}
        >
          <option value="">All leads</option>
          {LEAD_CONTACT_OUTCOMES.map((outcome) => (
            <option key={outcome} value={outcome}>
              {OUTCOME_BADGES[outcome].label}
            </option>
          ))}
        </Select>
        <TextField
          label="From"
          type="date"
          value={filters.from}
          max={filters.to || undefined}
          onChange={(event) => {
            change({ from: event.target.value });
          }}
        />
        <TextField
          label="To"
          type="date"
          value={filters.to}
          min={filters.from || undefined}
          onChange={(event) => {
            change({ to: event.target.value });
          }}
        />
      </div>

      {leads.state.status === 'loading' && <PageLoading label="Loading leads…" />}
      {leads.state.status === 'error' && (
        <PageError message={describeError(leads.state.error)} onRetry={leads.reload} />
      )}
      {leads.state.status === 'success' &&
        (leads.state.data.length === 0 ? (
          <Card>
            <EmptyState
              icon={<InboxIcon />}
              title={filtered ? 'No leads match these filters' : 'No leads yet'}
              description={
                filtered
                  ? undefined
                  : 'Leads arrive here when leads are turned on for your Facebook Page in Connected accounts.'
              }
              action={
                filtered ? (
                  <Button
                    onClick={() => {
                      setFilters(ALL_LEADS);
                    }}
                  >
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <Table caption="Leads" hideCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Lead</TableHead>
                  <TableHead>Received</TableHead>
                  <TableHead>Form</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Contact</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {leads.state.data.map((lead) => {
                  const badge = OUTCOME_BADGES[lead.contactOutcome];
                  return (
                    <TableRow key={lead.id}>
                      <TableCell>
                        <button
                          type="button"
                          className="text-start font-semibold text-brand hover:text-brand-hover"
                          onClick={() => {
                            setOpenLead({ id: lead.id, lead });
                          }}
                        >
                          {leadName(lead)}
                        </button>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDateTime(lead.receivedAt, business)}
                      </TableCell>
                      <TableCell>{lead.form.name ?? lead.form.metaFormId}</TableCell>
                      <TableCell>{leadSourceText(lead)}</TableCell>
                      <TableCell>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {leads.hasMore && (
              <Button disabled={more.pending} onClick={() => void more.run(leads.loadMore)}>
                {more.pending ? 'Loading…' : 'Show more'}
              </Button>
            )}
            {more.error !== null && (
              <p role="alert" className="text-body text-danger-fg">
                {more.error}
              </p>
            )}
          </div>
        ))}
      <LeadDetailsDialog
        state={details}
        businessId={business.id}
        business={business}
        onClose={() => {
          setOpenLead(null);
        }}
      />
    </>
  );
}
