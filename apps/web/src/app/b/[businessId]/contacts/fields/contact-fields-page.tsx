'use client';

import { hasPermission, type CustomField } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import {
  toCreateCustomFieldBody,
  toCustomFieldDefinition,
} from '@/components/contacts/contacts-adapter';
import { CustomFieldSettings } from '@/components/contacts/custom-field-settings';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; fields: CustomField[] };

/**
 * Custom contact fields (D19): up to 50, managed by Owners and Admins (`business.settings`).
 * Deleting a field archives it: its values are kept but hidden.
 */
export function ContactFieldsPage() {
  const { business } = useBusiness();
  const api = useApi();
  const [state, setState] = useState<PageState>({ status: 'loading' });

  const fetchFields = useCallback(
    async (signal?: AbortSignal): Promise<PageState> => {
      try {
        return { status: 'ready', fields: (await api.listCustomFields(business.id, signal)).data };
      } catch (error) {
        return { status: 'error', message: describeError(error) };
      }
    },
    [api, business.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchFields(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [fetchFields]);

  const reload = async () => {
    setState(await fetchFields());
  };

  return (
    <div className="flex flex-col gap-4">
      <Link
        href={`/b/${business.id}/contacts` as Route}
        className="text-body font-semibold text-brand hover:underline"
      >
        ← All contacts
      </Link>
      <PageHeader
        title="Custom contact fields"
        description="Extra details you keep for every contact, such as a preferred time or a membership number."
      />
      {state.status === 'loading' && <PageLoading label="Loading fields…" />}
      {state.status === 'error' && (
        <PageError
          message={state.message}
          onRetry={() => {
            setState({ status: 'loading' });
            void reload();
          }}
        />
      )}
      {state.status === 'ready' && (
        <Card>
          <CustomFieldSettings
            definitions={state.fields.map(toCustomFieldDefinition)}
            canManage={hasPermission(business.role, 'business.settings')}
            onCreate={async (definition) => {
              await api.createCustomField(business.id, toCreateCustomFieldBody(definition));
              await reload();
            }}
            onDelete={async (id) => {
              await api.deleteCustomField(business.id, id);
              await reload();
            }}
          />
        </Card>
      )}
    </div>
  );
}
