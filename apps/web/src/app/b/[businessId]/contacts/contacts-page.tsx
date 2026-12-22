'use client';

import { hasPermission, type ContactTag } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import {
  ContactExport,
  type ExportKind,
  type ExportState,
} from '@/components/contacts/contact-export';
import { ContactFormDialog } from '@/components/contacts/contact-form-dialog';
import { ContactList, type ContactListState } from '@/components/contacts/contact-list';
import {
  EMPTY_FILTERS,
  type ContactFilters,
  type ContactSummary,
} from '@/components/contacts/contact-model';
import {
  contactFieldErrors,
  toContactListQuery,
  toContactSummary,
  toCreateContactBody,
} from '@/components/contacts/contacts-adapter';
import {
  EXPORT_FAILURE_MESSAGES,
  exportFilterSummary,
  toExportFilters,
} from '@/components/contacts/import-adapter';
import { Button } from '@/components/ui/button';
import { describeError, UserFacingError } from '@/lib/api/errors';
import type { Endpoints } from '@/lib/api/endpoints';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';

const PAGE_SIZE = 25;
/** How often a running export is read (the contract: poll while queued or running). */
export const EXPORT_POLL_MS = 2_000;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

type ListData = { contacts: ContactSummary[]; nextCursor: string | null };

/** Every tag of the business (for the filter and the name → ID map). */
async function allTags(api: Endpoints, businessId: string, signal?: AbortSignal) {
  const tags: ContactTag[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listContactTags(businessId, { cursor, limit: 100 }, signal);
    tags.push(...page.data);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return tags;
}

export type ContactsPageProps = {
  /** A contact just deleted on its own page: offer to undo (restore within 30 days). */
  deletedContactId?: string | undefined;
};

/**
 * Contacts & Leads (D19): the list with its filters and cursor pages, the open duplicate count and
 * "Add contact" for members with `drafts.write`. After a delete, an Undo restores the contact.
 */
export function ContactsPage({ deletedContactId }: ContactsPageProps) {
  const { business } = useBusiness();
  const api = useApi();
  const router = useRouter();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const canDelete = hasPermission(business.role, 'contacts.delete');
  const canExport = hasPermission(business.role, 'contacts.export');
  const base = `/b/${business.id}/contacts`;

  const [filters, setFilters] = useState<ContactFilters>(EMPTY_FILTERS);
  const [tags, setTags] = useState<ContactTag[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [list, setList] = useState<ContactListState>({ status: 'loading' });
  const [data, setData] = useState<ListData>({ contacts: [], nextCursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const [undo, setUndo] = useState<{ id: string; status: 'offer' | 'busy' | 'error' } | null>(
    deletedContactId ? { id: deletedContactId, status: 'offer' } : null,
  );
  const request = useRef(0);
  const [exportState, setExportState] = useState<ExportState>({ status: 'idle' });
  const exportRun = useRef<AbortController | null>(null);

  // Stop following an export when the page closes.
  useEffect(
    () => () => {
      exportRun.current?.abort();
    },
    [],
  );

  const tagIdMap = () => new Map(tags.map((tag) => [tag.name.toLowerCase(), tag.id]));
  const listQuery = toContactListQuery(filters, tagIdMap());
  const exportSummary =
    listQuery === null ? null : exportFilterSummary(toExportFilters(listQuery, 'contacts') ?? {});

  /** Starts the export, follows it every 2 seconds and asks for the download link. */
  const startExport = async (kind: ExportKind) => {
    const query = toContactListQuery(filters, tagIdMap());
    const body = query === null ? null : toExportFilters(query, kind);
    if (body === null) {
      throw new UserFacingError('No contacts match these filters, so there is nothing to export.');
    }
    exportRun.current?.abort();
    const controller = new AbortController();
    exportRun.current = controller;
    let current = await api.createContactExport(business.id, body, newIdempotencyKey());
    setExportState({ status: 'running' });
    try {
      while (current.status === 'queued' || current.status === 'running') {
        await wait(EXPORT_POLL_MS, controller.signal);
        if (controller.signal.aborted) return;
        current = await api.getContactExport(business.id, current.id, controller.signal);
      }
      if (current.status === 'failed') {
        setExportState({
          status: 'failed',
          message: EXPORT_FAILURE_MESSAGES[current.failureReason ?? 'export_failed'],
        });
        return;
      }
      const link = await api.getContactExportLink(business.id, current.id);
      if (!controller.signal.aborted) {
        setExportState({
          status: 'ready',
          url: link.url,
          expiresAt: link.expiresAt,
          fileName: link.fileName,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setExportState({ status: 'failed', message: describeError(error) });
      }
    }
  };

  /** Loads the first page for `next` (stale answers are dropped). */
  const fetchFirst = useCallback(
    async (next: ContactFilters, knownTags: readonly ContactTag[], signal?: AbortSignal) => {
      const run = (request.current += 1);
      const tagIds = new Map(knownTags.map((tag) => [tag.name.toLowerCase(), tag.id]));
      const query = toContactListQuery(next, tagIds);
      try {
        const page =
          query === null
            ? { data: [], nextCursor: null }
            : await api.listContacts(business.id, { ...query, limit: PAGE_SIZE }, signal);
        if (run !== request.current) return;
        const contacts = page.data.map(toContactSummary);
        setData({ contacts, nextCursor: page.nextCursor });
        setList({ status: 'success', contacts });
      } catch (error) {
        if (run !== request.current || signal?.aborted) return;
        setList({ status: 'error', message: describeError(error) });
      }
    },
    [api, business.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [loadedTags, count] = await Promise.all([
          allTags(api, business.id, controller.signal),
          api.getDuplicateCount(business.id, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setTags(loadedTags);
        setDuplicateCount(count.open);
        await fetchFirst(EMPTY_FILTERS, loadedTags, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) setList({ status: 'error', message: describeError(error) });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [api, business.id, fetchFirst]);

  const changeFilters = (next: ContactFilters) => {
    setFilters(next);
    setList({ status: 'loading' });
    void fetchFirst(next, tags);
  };

  const loadMore = async () => {
    const cursor = data.nextCursor;
    if (cursor === null || loadingMore) return;
    const query = toContactListQuery(
      filters,
      new Map(tags.map((tag) => [tag.name.toLowerCase(), tag.id])),
    );
    if (query === null) return;
    setLoadingMore(true);
    try {
      const page = await api.listContacts(business.id, { ...query, limit: PAGE_SIZE, cursor });
      const contacts = [...data.contacts, ...page.data.map(toContactSummary)];
      setData({ contacts, nextCursor: page.nextCursor });
      setList({ status: 'success', contacts });
    } catch (error) {
      setList({ status: 'error', message: describeError(error) });
    } finally {
      setLoadingMore(false);
    }
  };

  const restore = async () => {
    if (undo === null) return;
    setUndo({ ...undo, status: 'busy' });
    try {
      await api.restoreContact(business.id, undo.id, newIdempotencyKey());
      router.push(`${base}/${undo.id}` as Route);
    } catch {
      setUndo({ ...undo, status: 'error' });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {undo && canDelete && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-md bg-surface-subtle px-4 py-3 text-body text-fg"
        >
          {undo.status === 'error'
            ? 'The contact could not be restored. Try again.'
            : 'Contact deleted. You can undo this for 30 days.'}
          <Button size="sm" disabled={undo.status === 'busy'} onClick={() => void restore()}>
            Undo
          </Button>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              setUndo(null);
            }}
          >
            Dismiss
          </Button>
        </div>
      )}
      {(canEdit || canExport) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canEdit && (
            <Link
              href={`${base}/import` as Route}
              className="inline-flex h-8 items-center rounded-md border border-stroke-strong px-4 text-body font-semibold text-fg hover:bg-surface-subtle"
            >
              Import contacts
            </Link>
          )}
          <ContactExport
            canExport={canExport}
            filterSummary={exportSummary}
            state={exportState}
            onExport={startExport}
            onReset={() => {
              exportRun.current?.abort();
              setExportState({ status: 'idle' });
            }}
            business={business}
          />
        </div>
      )}
      <ContactList
        state={list}
        filters={filters}
        onFiltersChange={changeFilters}
        tagOptions={tags.map((tag) => tag.name)}
        business={business}
        hrefFor={(id) => `${base}/${id}`}
        duplicateCount={duplicateCount}
        duplicatesHref={`${base}/duplicates`}
        onAddContact={
          canEdit
            ? () => {
                setAdding(true);
              }
            : undefined
        }
        onRetry={() => {
          changeFilters(filters);
        }}
        hasMore={data.nextCursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
      />
      <p className="text-caption text-fg-muted">
        <Link href={`${base}/fields` as Route} className="font-semibold text-brand underline">
          Tags and custom fields
        </Link>
      </p>
      {canEdit && (
        <ContactFormDialog
          open={adding}
          onOpenChange={setAdding}
          onSubmit={async (value) => {
            try {
              const contact = await api.createContact(
                business.id,
                toCreateContactBody(value),
                newIdempotencyKey(),
              );
              setAdding(false);
              router.push(`${base}/${contact.id}` as Route);
              return undefined;
            } catch (error) {
              const fields = contactFieldErrors(error);
              if (fields) return fields;
              throw error;
            }
          }}
        />
      )}
    </div>
  );
}
