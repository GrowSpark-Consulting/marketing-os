'use client';

import { hasPermission } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { AdsNav } from '@/components/ads/ads-nav';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { LeadFormList } from '@/components/leads';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InboxIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { createLeadFormsEndpoints } from '@/lib/api/endpoints-lead-forms';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints, usePagedList } from '@/lib/api/hooks';

/** The lead forms on the business's Facebook Pages, made here or in Meta's own tools. */
export function LeadFormsPage() {
  const { business } = useBusiness();
  const api = useEndpoints(createLeadFormsEndpoints);
  const canEdit = hasPermission(business.role, 'drafts.write');
  const [importing, setImporting] = useState(false);
  const more = usePendingAction();
  const forms = usePagedList(
    `lead-forms:${business.id}`,
    useCallback(
      (cursor: string | undefined, signal?: AbortSignal) =>
        api.listLeadForms(business.id, { cursor }, signal),
      [api, business.id],
    ),
  );
  const newForm = (
    <Link
      href={`/b/${business.id}/ads/lead-forms/new` as Route}
      className="inline-flex h-8 items-center rounded-md bg-brand px-4 text-body font-semibold text-white hover:bg-brand-hover"
    >
      New lead form
    </Link>
  );

  return (
    <>
      <AdsNav businessId={business.id} />
      <PageHeader
        title="Lead forms"
        description="Forms people fill in inside Facebook and Instagram. Each answer becomes a lead."
        actions={
          canEdit && (
            <>
              <Button
                onClick={() => {
                  setImporting(true);
                }}
              >
                Get forms from Facebook
              </Button>
              {newForm}
            </>
          )
        }
      />
      {forms.state.status === 'loading' && <PageLoading label="Loading your lead forms…" />}
      {forms.state.status === 'error' && (
        <PageError message={describeError(forms.state.error)} onRetry={forms.reload} />
      )}
      {forms.state.status === 'success' &&
        (forms.state.data.length === 0 ? (
          <Card>
            <EmptyState
              icon={<InboxIcon />}
              title="No lead forms yet"
              description={
                canEdit
                  ? 'Make one here, or get the forms already on your Facebook Page.'
                  : 'Nobody has made a lead form yet.'
              }
              action={canEdit ? newForm : undefined}
            />
          </Card>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <LeadFormList forms={forms.state.data} business={business} />
            {forms.hasMore && (
              <Button disabled={more.pending} onClick={() => void more.run(forms.loadMore)}>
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
      <Modal
        open={importing}
        onOpenChange={setImporting}
        title="Get forms from Facebook"
        description="Adds the forms already on a Page. Leads from them arrive here too, but their consent boxes never count as consent in Marketing OS."
      >
        <GetForms
          onDone={() => {
            setImporting(false);
            forms.reload();
          }}
        />
      </Modal>
    </>
  );
}

function GetForms({ onDone }: { onDone: () => void }) {
  const { business } = useBusiness();
  const connections = useEndpoints(createConnectionsEndpoints);
  const api = useEndpoints(createLeadFormsEndpoints);
  const { state, reload } = useApiData(`pages:${business.id}`, async (signal) => {
    const { assets } = await connections.getMetaAssets(business.id, signal);
    return assets.filter((asset) => asset.kind === 'page' && asset.selected && asset.usable);
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const refresh = usePendingAction();

  if (state.status === 'loading') return <p className="text-body text-fg-muted">Loading Pages…</p>;
  if (state.status === 'error') {
    return <PageError message={describeError(state.error)} onRetry={reload} />;
  }
  const pageId = chosen ?? state.data[0]?.id;
  if (pageId === undefined) {
    return (
      <p className="text-body text-fg">
        No Facebook Page is in use. An Owner chooses one in Connected accounts first.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Select
        label="Facebook Page"
        value={pageId}
        disabled={refresh.pending}
        onChange={(event) => {
          setChosen(event.target.value);
        }}
      >
        {state.data.map((page) => (
          <option key={page.id} value={page.id}>
            {page.name}
          </option>
        ))}
      </Select>
      {refresh.error !== null && (
        <p role="alert" className="text-body text-danger-fg">
          {refresh.error}
        </p>
      )}
      <div className="flex justify-end">
        <Button
          variant="primary"
          disabled={refresh.pending}
          onClick={() =>
            void refresh.run(async () => {
              await api.refreshLeadForms(business.id, pageId);
              onDone();
            })
          }
        >
          {refresh.pending ? 'Asking Facebook…' : 'Get forms'}
        </Button>
      </div>
    </div>
  );
}
