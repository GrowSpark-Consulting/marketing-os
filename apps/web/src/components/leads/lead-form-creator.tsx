'use client';

import type { LeadForm } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { LinkIcon } from '@/components/ui/icons';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { createLeadFormsEndpoints } from '@/lib/api/endpoints-lead-forms';
import { describeError } from '@/lib/api/errors';
import { useApi, useApiData, useContentKey, useEndpoints } from '@/lib/api/hooks';
import { LeadFormBuilder } from './lead-form-builder';

export type LeadFormCreatorProps = {
  businessId: string;
  onCreated: (form: LeadForm) => void;
  onCancel: () => void;
};

/** The builder with what it needs: the Pages in use, text contact fields and the privacy link. */
export function LeadFormCreator({ businessId, onCreated, onCancel }: LeadFormCreatorProps) {
  const api = useApi();
  const connections = useEndpoints(createConnectionsEndpoints);
  const leadForms = useEndpoints(createLeadFormsEndpoints);
  const keyFor = useContentKey();

  const { state, reload } = useApiData(`lead-form-builder:${businessId}`, async (signal) => {
    const [assets, defaults, fields, brain] = await Promise.all([
      connections.getMetaAssets(businessId, signal),
      // Only choices to start from: the form can be made without them.
      connections.getMetaDefaults(businessId, signal).catch(() => null),
      api.listCustomFields(businessId, signal).catch(() => null),
      api.getBrain(businessId, signal).catch(() => null),
    ]);
    const privacy = brain?.fields['links.privacyPolicy']?.value;
    return {
      pages: assets.assets.flatMap((asset) =>
        asset.kind === 'page' && asset.selected && asset.usable
          ? [{ id: asset.id, name: asset.name }]
          : [],
      ),
      defaultPageId: defaults?.pageId ?? null,
      textFields: (fields?.data ?? []).filter((field) => field.type === 'text'),
      privacyUrl: typeof privacy === 'string' ? privacy : '',
    };
  });

  if (state.status === 'loading') return <PageLoading label="Loading your Facebook Pages…" />;
  if (state.status === 'error') {
    return <PageError message={describeError(state.error)} onRetry={reload} />;
  }
  if (state.data.pages.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<LinkIcon />}
          title="Choose a Facebook Page first"
          description="A lead form belongs to a Facebook Page. An Owner connects Facebook and chooses the Page in Connected accounts."
          action={
            <Link
              href={`/b/${businessId}/settings/connections` as Route}
              className="text-body font-semibold text-brand hover:text-brand-hover"
            >
              Open connected accounts
            </Link>
          }
        />
      </Card>
    );
  }
  return (
    <LeadFormBuilder
      {...state.data}
      onCreate={async (body) => {
        onCreated(await leadForms.createLeadForm(businessId, body, keyFor(body)));
      }}
      onCancel={onCancel}
    />
  );
}
