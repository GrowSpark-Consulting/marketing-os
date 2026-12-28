'use client';

import {
  CAMPAIGN_GOAL_OPTIONS,
  hasPermission,
  type CampaignDraftSummary,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { AdsNav } from '@/components/ads/ads-nav';
import { progressText } from '@/components/ads/campaign-model';
import { SubmittedCampaigns } from '@/components/ads/submitted-campaigns';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { MegaphoneIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { describeError, moduleConflictReason } from '@/lib/api/errors';
import { useContentKey, useEndpoints, usePagedList } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';

/** The conflicts that are solved in Connected accounts. */
const NEEDS_ACCOUNTS: ReadonlySet<string | undefined> = new Set([
  'ad_account_not_selected',
  'connection_not_active',
  'meta_reconnect_required',
]);

const nameOf = (draft: CampaignDraftSummary) => draft.name ?? 'Campaign without a name';

/** The campaigns that were submitted, and the drafts still being prepared; each newest first. */
export function CampaignsPage() {
  const { business } = useBusiness();
  const router = useRouter();
  const api = useEndpoints(createCampaignsEndpoints);
  const canEdit = hasPermission(business.role, 'drafts.write');
  const drafts = usePagedList(
    `campaign-drafts:${business.id}`,
    useCallback(
      (cursor: string | undefined, signal?: AbortSignal) =>
        api.listDrafts(business.id, { cursor, status: 'draft' }, signal),
      [api, business.id],
    ),
  );
  const create = usePendingAction();
  const [needsAccounts, setNeedsAccounts] = useState(false);
  // The same key until a draft was made, so pressing again after a lost answer makes only one.
  const keyFor = useContentKey();
  const [created, setCreated] = useState(0);
  const more = usePendingAction();
  const remove = usePendingAction();
  const [deleting, setDeleting] = useState<CampaignDraftSummary | null>(null);

  const start = () =>
    void create.run(async () => {
      setNeedsAccounts(false);
      try {
        const draft = await api.createDraft(business.id, {}, keyFor(created));
        setCreated((count) => count + 1);
        router.push(`/b/${business.id}/ads/${draft.id}` as Route);
      } catch (error) {
        setNeedsAccounts(NEEDS_ACCOUNTS.has(moduleConflictReason(error)));
        throw error;
      }
    });
  const newCampaign = (
    <Button variant="primary" disabled={create.pending} onClick={start}>
      {create.pending ? 'Starting…' : 'New campaign'}
    </Button>
  );

  return (
    <>
      <AdsNav businessId={business.id} />
      <PageHeader
        title="Campaigns"
        description="Prepare Facebook and Instagram campaigns step by step, submit them, and see what becomes of them. A draft spends nothing."
        actions={canEdit && newCampaign}
      />
      {create.error !== null && (
        <p role="alert" className="mb-4 text-body text-danger-fg">
          {create.error}{' '}
          {needsAccounts && (
            <Link
              href={`/b/${business.id}/settings/connections` as Route}
              className="font-semibold text-brand hover:text-brand-hover"
            >
              Open connected accounts
            </Link>
          )}
        </p>
      )}
      <div className="flex flex-col gap-8">
        <SubmittedCampaigns businessId={business.id} />
        <section aria-labelledby="campaign-drafts" className="flex flex-col gap-3">
          <h2 id="campaign-drafts" className="text-subtitle font-semibold text-fg">
            Drafts
          </h2>
          {drafts.state.status === 'loading' && <PageLoading label="Loading your drafts…" />}
          {drafts.state.status === 'error' && (
            <PageError message={describeError(drafts.state.error)} onRetry={drafts.reload} />
          )}
          {drafts.state.status === 'success' &&
            (drafts.state.data.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<MegaphoneIcon />}
                  title="No drafts"
                  description={
                    canEdit
                      ? 'Start one and fill it in at your own pace: every step is saved.'
                      : 'Nobody is preparing a campaign at the moment.'
                  }
                />
              </Card>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <Table caption="Campaign drafts" hideCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campaign</TableHead>
                      <TableHead>Goal</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Last changed</TableHead>
                      {canEdit && (
                        <TableHead align="end">
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {drafts.state.data.map((draft) => (
                      <TableRow key={draft.id}>
                        <TableCell>
                          <Link
                            href={`/b/${business.id}/ads/${draft.id}` as Route}
                            className="font-semibold text-brand hover:text-brand-hover"
                          >
                            {nameOf(draft)}
                          </Link>
                          <span className="block text-caption text-fg-subtle">
                            {draft.adAccount.name}
                          </span>
                        </TableCell>
                        <TableCell>
                          {CAMPAIGN_GOAL_OPTIONS.find(({ value }) => value === draft.goal)?.label ??
                            'Not chosen'}
                        </TableCell>
                        <TableCell>
                          <Badge>Draft</Badge>
                          <span className="block text-caption text-fg-subtle">
                            {progressText(draft)}
                          </span>
                        </TableCell>
                        <TableCell>{formatDateTime(draft.updatedAt, business)}</TableCell>
                        {canEdit && (
                          <TableCell align="end">
                            <Button
                              size="sm"
                              variant="subtle"
                              aria-label={`Delete ${nameOf(draft)}`}
                              onClick={() => {
                                remove.clearError();
                                setDeleting(draft);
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
                {drafts.hasMore && (
                  <Button disabled={more.pending} onClick={() => void more.run(drafts.loadMore)}>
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
        </section>
      </div>
      <Modal
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !remove.pending) setDeleting(null);
        }}
        size="sm"
        title="Delete this campaign draft?"
        description={
          deleting === null
            ? undefined
            : `“${nameOf(deleting)}” is removed from Marketing OS. Nothing changes on Facebook.`
        }
        footer={
          <>
            <Button
              disabled={remove.pending}
              onClick={() => {
                setDeleting(null);
              }}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={remove.pending}
              onClick={() =>
                void remove.run(async () => {
                  if (deleting === null) return;
                  await api.deleteDraft(business.id, deleting.id);
                  setDeleting(null);
                  drafts.reload();
                })
              }
            >
              {remove.pending ? 'Deleting…' : 'Delete draft'}
            </Button>
          </>
        }
      >
        {remove.error !== null && (
          <p role="alert" className="text-body text-danger-fg">
            {remove.error}
          </p>
        )}
      </Modal>
    </>
  );
}
