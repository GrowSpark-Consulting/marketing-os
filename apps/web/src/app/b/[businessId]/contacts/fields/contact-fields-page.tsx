'use client';

import {
  CONTACT_LIMITS,
  hasPermission,
  type ContactTag,
  type CustomField,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import {
  swapFieldPositions,
  toCreateCustomFieldBody,
  toCustomFieldDefinition,
  toUpdateCustomFieldBody,
} from '@/components/contacts/contacts-adapter';
import { CustomFieldSettings } from '@/components/contacts/custom-field-settings';
import { TagSettings } from '@/components/contacts/tag-settings';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; fields: CustomField[]; tags: ContactTag[]; tagsCursor: string | null };

const TAG_PAGE = 100;

/**
 * Contact tags and custom fields (D19), managed by Owners and Admins (`business.settings`).
 * Fields: up to 50; add, rename, reorder, change choices, delete (archived: values kept but
 * hidden). Tags: rename, or delete (removed from every contact).
 */
export function ContactFieldsPage() {
  const { business } = useBusiness();
  const api = useApi();
  const [state, setState] = useState<PageState>({ status: 'loading' });

  const fetchFields = useCallback(
    async (signal?: AbortSignal): Promise<PageState> => {
      try {
        const [fields, tags] = await Promise.all([
          api.listCustomFields(business.id, signal),
          api.listContactTags(business.id, { limit: TAG_PAGE }, signal),
        ]);
        return {
          status: 'ready',
          fields: fields.data,
          tags: tags.data,
          tagsCursor: tags.nextCursor,
        };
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

  const [loadingMoreTags, setLoadingMoreTags] = useState(false);
  const [moreTagsError, setMoreTagsError] = useState<string | null>(null);
  const canManage = hasPermission(business.role, 'business.settings');

  // After a change, read everything again: a failed reload shows the page error with Try again.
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
        title="Tags and custom fields"
        description="How you group contacts, and the extra details you keep for each one."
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
        <>
          <Card>
            <CardHeader
              title="Custom fields"
              description="Extra details you keep for every contact, such as a preferred time or a membership number."
            />
            <CustomFieldSettings
              definitions={state.fields.map(toCustomFieldDefinition)}
              canManage={canManage}
              onCreate={async (definition) => {
                await api.createCustomField(business.id, toCreateCustomFieldBody(definition));
                await reload();
              }}
              onUpdate={async (id, edit) => {
                const field = state.fields.find((item) => item.id === id);
                if (!field) return;
                const body = toUpdateCustomFieldBody(edit, field);
                if (body === null) return;
                await api.updateCustomField(business.id, id, body);
                await reload();
              }}
              onMove={async (id, direction) => {
                const swap = swapFieldPositions(state.fields, id, direction);
                if (swap === null) return;
                try {
                  for (const change of swap) {
                    await api.updateCustomField(business.id, change.id, {
                      position: change.position,
                    });
                  }
                } finally {
                  // Even when the second call fails, show the order the server now has.
                  await reload();
                }
              }}
              onDelete={async (id) => {
                await api.deleteCustomField(business.id, id);
                await reload();
              }}
            />
          </Card>
          <Card>
            <CardHeader
              title="Tags"
              description="Tags are added from a contact's page. Rename or delete them here."
            />
            <TagSettings
              tags={state.tags}
              canManage={canManage}
              maxLength={CONTACT_LIMITS.tagMax}
              onRename={async (id, name) => {
                await api.renameContactTag(business.id, id, name);
                await reload();
              }}
              onDelete={async (id) => {
                await api.deleteContactTag(business.id, id);
                await reload();
              }}
              hasMore={state.tagsCursor !== null}
              loadingMore={loadingMoreTags}
              onLoadMore={() => {
                if (state.tagsCursor === null || loadingMoreTags) return;
                const cursor = state.tagsCursor;
                setLoadingMoreTags(true);
                setMoreTagsError(null);
                api
                  .listContactTags(business.id, { limit: TAG_PAGE, cursor })
                  .then((page) => {
                    setState((current) =>
                      // A rename or delete may have reloaded the list meanwhile.
                      current.status === 'ready' && current.tagsCursor === cursor
                        ? {
                            ...current,
                            tags: [...current.tags, ...page.data],
                            tagsCursor: page.nextCursor,
                          }
                        : current,
                    );
                  })
                  .catch((error: unknown) => {
                    setMoreTagsError(describeError(error));
                  })
                  .finally(() => {
                    setLoadingMoreTags(false);
                  });
              }}
            />
            {moreTagsError !== null && (
              <p role="alert" className="mt-2 text-caption text-danger-fg">
                {moreTagsError}
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
