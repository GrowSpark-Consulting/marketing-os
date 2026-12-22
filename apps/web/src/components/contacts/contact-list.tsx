'use client';

import { useId, useState, type SubmitEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ContactsIcon, ErrorIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TextField } from '@/components/ui/text-field';
import { cx } from '@/lib/cx';
import { formatDate, formatMoney } from '@/lib/format';
import {
  activeFilterCount,
  CONTACT_SOURCE_LABELS,
  contactDisplayName,
  createdRangeError,
  EMPTY_FILTERS,
  hasAnyFilter,
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  type ContactFilters,
  type ContactSource,
  type ContactSummary,
  type LeadStatus,
} from './contact-model';
import { LeadStatusBadge } from './lead-status-badge';

export type ContactListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'success'; contacts: readonly ContactSummary[] };

export type ContactListProps = {
  state: ContactListState;
  /** Applied filters; the parent fetches the first page again when they change. */
  filters: ContactFilters;
  onFiltersChange: (filters: ContactFilters) => void;
  /** Tags that exist in the business, for the tag filter. */
  tagOptions: readonly string[];
  business: { locale: string; timezone: string };
  /** Link to a contact's page, e.g. /b/{businessId}/contacts/{id}. */
  hrefFor: (contactId: string) => string;
  /** Open duplicate flags, shown as a link to the review list. */
  duplicateCount?: number | undefined;
  duplicatesHref?: string | undefined;
  /** Shown to members who may create contacts (drafts.write). */
  onAddContact?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
  /** Cursor pagination: true while the server returned a nextCursor. */
  hasMore?: boolean | undefined;
  loadingMore?: boolean | undefined;
  onLoadMore?: (() => void) | undefined;
  className?: string | undefined;
};

const SOURCES = Object.keys(CONTACT_SOURCE_LABELS) as ContactSource[];

/**
 * Contact list (Week 2 Frontend Plan, day 11): search by name, phone or email; filters for tag,
 * source, lead status, city and created date; cursor pagination with "Load more".
 *
 * The search box and filters are a form: nothing is fetched until "Search" (or Enter), so typing
 * does not send a request per key. Filtering happens on the server.
 */
export function ContactList({
  state,
  filters,
  onFiltersChange,
  tagOptions,
  business,
  hrefFor,
  duplicateCount = 0,
  duplicatesHref,
  onAddContact,
  onRetry,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  className,
}: ContactListProps) {
  const headingId = useId();
  const [draft, setDraft] = useState<ContactFilters>(filters);
  const [showFilters, setShowFilters] = useState(activeFilterCount(filters) > 0);
  const rangeError = createdRangeError(draft);

  function set<K extends keyof ContactFilters>(key: K, value: ContactFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rangeError) return;
    onFiltersChange({ ...draft, search: draft.search.trim(), city: draft.city.trim() });
  }

  function clearAll() {
    setDraft(EMPTY_FILTERS);
    onFiltersChange(EMPTY_FILTERS);
  }

  const contacts = state.status === 'success' ? state.contacts : [];
  const filtered = hasAnyFilter(filters);
  const filterCount = activeFilterCount(filters);

  return (
    <section aria-labelledby={headingId} className={cx('flex min-w-0 flex-col gap-4', className)}>
      <PageHeader
        className="mb-2"
        title={<span id={headingId}>Contacts &amp; Leads</span>}
        description="Everyone who reached your business, from every module, in one list."
        actions={
          onAddContact && (
            <Button variant="primary" onClick={onAddContact}>
              Add contact
            </Button>
          )
        }
      />

      {duplicateCount > 0 && duplicatesHref && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-warning bg-warning-tint">
          <p className="text-body text-fg">
            {duplicateCount === 1
              ? '1 possible duplicate is waiting for review.'
              : `${String(duplicateCount)} possible duplicates are waiting for review.`}
          </p>
          <a href={duplicatesHref} className="text-body font-semibold text-brand hover:underline">
            Review duplicates
          </a>
        </Card>
      )}

      <ChipGroup label="Show">
        <Chip
          label="Everyone"
          selected={filters.leadStatus !== 'open'}
          onSelectedChange={() => {
            if (filters.leadStatus !== 'open') return;
            const next = { ...filters, leadStatus: '' as const };
            setDraft(next);
            onFiltersChange(next);
          }}
        />
        <Chip
          label="Leads"
          selected={filters.leadStatus === 'open'}
          onSelectedChange={() => {
            if (filters.leadStatus === 'open') return;
            const next = { ...filters, leadStatus: 'open' as const };
            setDraft(next);
            onFiltersChange(next);
          }}
        />
      </ChipGroup>

      <form
        role="search"
        aria-label="Search contacts"
        onSubmit={handleSubmit}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <TextField
            className="flex-1"
            label="Search"
            type="search"
            placeholder="Name, phone or email"
            value={draft.search}
            onChange={(event) => {
              set('search', event.target.value);
            }}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={rangeError !== null}>
              Search
            </Button>
            <Button
              aria-expanded={showFilters}
              onClick={() => {
                setShowFilters((open) => !open);
              }}
            >
              {filterCount > 0 ? `Filters (${String(filterCount)})` : 'Filters'}
            </Button>
          </div>
        </div>

        {showFilters && (
          <fieldset className="grid gap-3 rounded-lg border border-stroke-strong bg-surface p-3 sm:grid-cols-2 lg:grid-cols-3">
            <legend className="sr-only">Filters</legend>
            <Select
              label="Lead status"
              value={draft.leadStatus}
              onChange={(event) => {
                set('leadStatus', event.target.value as LeadStatus | 'open' | '');
              }}
            >
              <option value="">Any status</option>
              <option value="open">Open leads (New or Contacted)</option>
              {LEAD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {LEAD_STATUS_LABELS[status]}
                </option>
              ))}
            </Select>
            <Select
              label="Source"
              value={draft.source}
              onChange={(event) => {
                set('source', event.target.value as ContactSource | '');
              }}
            >
              <option value="">Any source</option>
              {SOURCES.map((source) => (
                <option key={source} value={source}>
                  {CONTACT_SOURCE_LABELS[source]}
                </option>
              ))}
            </Select>
            <Select
              label="Tag"
              value={draft.tag}
              onChange={(event) => {
                set('tag', event.target.value);
              }}
            >
              <option value="">Any tag</option>
              {tagOptions.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </Select>
            <TextField
              label="City"
              value={draft.city}
              onChange={(event) => {
                set('city', event.target.value);
              }}
            />
            <TextField
              label="Created from"
              type="date"
              value={draft.createdFrom}
              onChange={(event) => {
                set('createdFrom', event.target.value);
              }}
            />
            <TextField
              label="Created to"
              type="date"
              value={draft.createdTo}
              error={rangeError ?? undefined}
              onChange={(event) => {
                set('createdTo', event.target.value);
              }}
            />
          </fieldset>
        )}
      </form>

      {state.status === 'loading' && (
        <SkeletonGroup label="Loading contacts…">
          <div className="flex flex-col gap-2">
            {[0, 1, 2, 3].map((key) => (
              <Skeleton key={key} className="h-10 w-full" />
            ))}
          </div>
        </SkeletonGroup>
      )}

      {state.status === 'error' && (
        <Card>
          <EmptyState
            icon={<ErrorIcon />}
            title="Contacts could not be loaded"
            description={state.message}
            action={onRetry && <Button onClick={onRetry}>Try again</Button>}
          />
        </Card>
      )}

      {state.status === 'success' && contacts.length === 0 && (
        <Card>
          {filtered ? (
            <EmptyState
              icon={<ContactsIcon />}
              title="No contacts match"
              description="Try another search, or clear the filters."
              action={<Button onClick={clearAll}>Clear search and filters</Button>}
            />
          ) : (
            <EmptyState
              icon={<ContactsIcon />}
              title="No contacts yet"
              description="Leads from your ads, website forms and chats will appear here. You can also add or import contacts."
              action={
                onAddContact && (
                  <Button variant="primary" onClick={onAddContact}>
                    Add contact
                  </Button>
                )
              }
            />
          )}
        </Card>
      )}

      {state.status === 'success' && contacts.length > 0 && (
        <Table caption="Contacts" hideCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Lead status</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Tags</TableHead>
              <TableHead>Added</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {contacts.map((contact) => (
              <TableRow key={contact.id}>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={hrefFor(contact.id)}
                      className="font-semibold text-brand hover:underline"
                    >
                      {contactDisplayName(contact)}
                    </a>
                    {contact.possibleDuplicate && <Badge tone="warning">Possible duplicate</Badge>}
                  </div>
                  {contact.city && (
                    <span className="block text-caption text-fg-subtle">{contact.city}</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">{contact.phone ?? '—'}</TableCell>
                <TableCell>{contact.email ?? '—'}</TableCell>
                <TableCell>
                  <LeadStatusBadge status={contact.leadStatus} />
                  {contact.leadStatus === 'customer' && contact.customerValue && (
                    <span className="ms-2 text-small text-fg-muted tabular-nums">
                      {formatMoney(contact.customerValue, business.locale)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {CONTACT_SOURCE_LABELS[contact.source]}
                </TableCell>
                <TableCell>
                  {contact.tags.length === 0 ? (
                    '—'
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {contact.tags.map((tag) => (
                        <Badge key={tag}>{tag}</Badge>
                      ))}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {formatDate(contact.createdAt, business)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {state.status === 'success' && hasMore && onLoadMore && (
        <div className="flex justify-center">
          <Button disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? 'Loading more…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}
