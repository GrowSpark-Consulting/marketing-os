'use client';

import { hasPermission, type Segment } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ContactsIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { createSegmentsEndpoints } from '@/lib/api/endpoints-segments';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints, usePagedList } from '@/lib/api/hooks';
import { formatNumber, NO_VALUE } from '@/lib/format';
import { describeRules, type Names } from './model';
import { useSegmentNames } from './use-names';

/** Segments (V1 plan 3.3; D35): the four ready ones every business starts with, and its own. */
export function SegmentsPage() {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const router = useRouter();
  const toast = useToast();
  const names = useSegmentNames(business.id);
  const load = useCallback(
    (cursor: string | undefined, signal?: AbortSignal) =>
      api.listSegments(business.id, { cursor }, signal),
    [api, business.id],
  );
  const list = usePagedList(`segments:${business.id}`, load);
  const [deleting, setDeleting] = useState<Segment | null>(null);
  const canChange = hasPermission(business.role, 'drafts.write');
  const base = `/b/${business.id}/contacts/segments`;
  const create = canChange && (
    <Button
      variant="primary"
      onClick={() => {
        router.push(`${base}/new` as Route);
      }}
    >
      New segment
    </Button>
  );
  const { state } = list;

  return (
    <>
      <PageHeader
        title="Segments"
        description="Saved groups of contacts, for messages and campaigns. People join and leave them by themselves as they change."
        actions={create}
      />
      {(state.status === 'loading' || (names.state.status === 'loading' && state.status !== 'error')) && (
        <PageLoading label="Loading segments…" />
      )}
      {state.status === 'error' && (
        <PageError message={describeError(state.error)} onRetry={list.reload} />
      )}
      {state.status === 'success' && names.state.status === 'error' && (
        <PageError message={describeError(names.state.error)} onRetry={names.reload} />
      )}
      {state.status === 'success' &&
        names.state.status === 'success' &&
        (state.data.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ContactsIcon />}
              title="No segments yet"
              description="Group your contacts by city, tag, campaign or last activity, and reach the right people."
              action={create}
            />
          </Card>
        ) : (
          <SegmentTable
            segments={state.data}
            names={names.state.data}
            base={base}
            onDelete={canChange ? setDeleting : undefined}
          />
        ))}
      {list.hasMore && (
        <div className="mt-4 flex justify-center">
          <Button
            disabled={list.loadingMore}
            onClick={() => {
              list.loadMore().catch((error: unknown) => {
                toast.show({
                  title: 'More segments could not be loaded',
                  description: describeError(error),
                  variant: 'danger',
                });
              });
            }}
          >
            {list.loadingMore ? 'Loading…' : 'Show more'}
          </Button>
        </div>
      )}
      <DeleteDialog
        segment={deleting}
        onClose={() => {
          setDeleting(null);
        }}
        onDeleted={list.reload}
      />
    </>
  );
}

function SegmentTable({
  segments,
  names,
  base,
  onDelete,
}: {
  segments: readonly Segment[];
  names: Names;
  base: string;
  onDelete: ((segment: Segment) => void) | undefined;
}) {
  const { business } = useBusiness();
  return (
    <Table caption="Segments" hideCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Segment</TableHead>
          <TableHead align="end">People</TableHead>
          {onDelete && (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {segments.map((segment) => (
          <TableRow key={segment.id}>
            <TableCell className="min-w-56">
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  href={`${base}/${segment.id}` as Route}
                  className="font-semibold break-words text-brand hover:underline"
                >
                  {segment.name}
                </Link>
                {segment.presetKey !== null && <Badge>Ready-made</Badge>}
                {segment.issues.length > 0 && <Badge tone="warning">Needs attention</Badge>}
              </span>
              <span className="mt-0.5 block text-caption break-words text-fg-subtle">
                {segment.issues.length > 0
                  ? 'It uses something that is no longer there. Open it to change the rule.'
                  : describeRules(segment.rules, names, business.locale)}
              </span>
            </TableCell>
            <TableCell align="end">
              {/* The API refuses to count a segment that needs attention. */}
              {segment.issues.length > 0 ? NO_VALUE : <Count segment={segment} />}
            </TableCell>
            {onDelete && (
              <TableCell align="end">
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={`Delete ${segment.name}`}
                  onClick={() => {
                    onDelete(segment);
                  }}
                >
                  Delete
                </Button>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Count({ segment }: { segment: Segment }) {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const { state } = useApiData(`segment-count:${segment.id}:${segment.updatedAt}`, (signal) =>
    api.countSegment(business.id, segment.id, signal),
  );
  if (state.status === 'loading') return <span className="text-fg-subtle">…</span>;
  if (state.status === 'error') return <span title={describeError(state.error)}>{NO_VALUE}</span>;
  return formatNumber(state.data.count, business.locale);
}

function DeleteDialog({
  segment,
  onClose,
  onDeleted,
}: {
  segment: Segment | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const toast = useToast();
  const [pending, setPending] = useState(false);
  async function remove() {
    if (segment === null || pending) return;
    setPending(true);
    try {
      await api.deleteSegment(business.id, segment.id);
      toast.show({ title: 'Segment deleted', variant: 'success' });
      onClose();
      onDeleted();
    } catch (error) {
      toast.show({
        title: 'The segment was not deleted',
        description: describeError(error),
        variant: 'danger',
      });
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal
      open={segment !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Delete “${segment?.name ?? ''}”?`}
      description="Only the saved filter goes. Your contacts stay as they are."
      footer={
        <>
          <Button data-autofocus onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" disabled={pending} onClick={() => void remove()}>
            {pending ? 'Deleting…' : 'Delete segment'}
          </Button>
        </>
      }
    />
  );
}
