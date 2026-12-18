'use client';

import {
  hasPermission,
  type Contact,
  type ContactTimelineEvent,
  type CustomField,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { ContactDetail, type ContactDetailState } from '@/components/contacts/contact-detail';
import {
  contactFieldErrors,
  toContactDetail,
  toContractCustomFieldValues,
  toCustomFieldDefinition,
  toUpdateContactBody,
  withTag,
  withoutTag,
} from '@/components/contacts/contacts-adapter';
import { describeError, isNotFound } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';

type Loaded = {
  contact: Contact;
  fields: CustomField[];
  timeline: ContactTimelineEvent[];
  nextCursor: string | null;
  tagNames: string[];
};

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'not_found' }
  | { status: 'ready'; data: Loaded };

/**
 * One contact (D19): details, lead status, tags, custom fields, consent (recorded by hand with its
 * wording) and the timeline with notes. Every change waits for the server; the timeline is read
 * again after each change, since the server writes its events.
 */
export function ContactPage({ contactId }: { contactId: string }) {
  const { business } = useBusiness();
  const api = useApi();
  const router = useRouter();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const canDelete = hasPermission(business.role, 'contacts.delete');
  const base = `/b/${business.id}/contacts`;
  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchAll = useCallback(
    async (signal?: AbortSignal): Promise<PageState> => {
      try {
        const [contact, fields, timeline, tags] = await Promise.all([
          api.getContact(business.id, contactId, signal),
          api.listCustomFields(business.id, signal),
          api.getContactTimeline(business.id, contactId, { limit: 20 }, signal),
          api.listContactTags(business.id, { limit: 100 }, signal),
        ]);
        return {
          status: 'ready',
          data: {
            contact,
            fields: fields.data,
            timeline: timeline.data,
            nextCursor: timeline.nextCursor,
            tagNames: tags.data.map((tag) => tag.name),
          },
        };
      } catch (error) {
        // A missing, deleted or other business's contact is 404 (rule 4).
        if (isNotFound(error)) return { status: 'not_found' };
        return { status: 'error', message: describeError(error) };
      }
    },
    [api, business.id, contactId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchAll(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [fetchAll]);

  /** After a change: the saved contact, and the timeline's first page again. */
  const applyContact = useCallback(
    async (contact: Contact) => {
      const timeline = await api.getContactTimeline(business.id, contact.id, { limit: 20 });
      setState((current) =>
        current.status === 'ready'
          ? {
              status: 'ready',
              data: {
                ...current.data,
                contact,
                timeline: timeline.data,
                nextCursor: timeline.nextCursor,
              },
            }
          : current,
      );
    },
    [api, business.id],
  );

  const refresh = useCallback(async () => {
    await applyContact(await api.getContact(business.id, contactId));
  }, [api, applyContact, business.id, contactId]);

  const detailState: ContactDetailState =
    state.status === 'ready'
      ? {
          status: 'success',
          contact: toContactDetail(
            state.data.contact,
            state.data.fields,
            state.data.timeline,
            business.locale,
          ),
        }
      : state;

  const data = state.status === 'ready' ? state.data : null;

  return (
    <ContactDetail
      state={detailState}
      business={business}
      customFieldDefinitions={(data?.fields ?? []).map(toCustomFieldDefinition)}
      tagSuggestions={data?.tagNames}
      canEdit={canEdit}
      canDelete={canDelete}
      backHref={base}
      duplicatesHref={`${base}/duplicates`}
      customFieldSettingsHref={`${base}/fields`}
      onRetry={() => {
        setState({ status: 'loading' });
        void fetchAll().then(setState);
      }}
      onUpdateDetails={async (value) => {
        if (data === null) return undefined;
        const body = toUpdateContactBody(value, data.contact);
        if (body === null) return undefined;
        try {
          await applyContact(await api.updateContact(business.id, contactId, body));
          return undefined;
        } catch (error) {
          const fields = contactFieldErrors(error);
          if (fields) return fields;
          throw error;
        }
      }}
      onChangeLeadStatus={async (change) => {
        await applyContact(
          await api.setLeadStatus(
            business.id,
            contactId,
            change.status === 'customer' && change.customerValue
              ? { status: 'customer', customerValue: change.customerValue }
              : { status: change.status },
          ),
        );
      }}
      onAddTag={async (tag) => {
        if (data === null) return;
        await applyContact(
          await api.updateContact(business.id, contactId, {
            tags: withTag(data.contact.tags, tag),
          }),
        );
      }}
      onRemoveTag={async (tag) => {
        if (data === null) return;
        await applyContact(
          await api.updateContact(business.id, contactId, {
            tags: withoutTag(data.contact.tags, tag),
          }),
        );
      }}
      onSaveCustomFields={async (changes) => {
        if (data === null) return;
        await applyContact(
          await api.updateContact(business.id, contactId, {
            customFields: toContractCustomFieldValues(changes, data.fields),
          }),
        );
      }}
      onDelete={async () => {
        await api.deleteContact(business.id, contactId);
        router.push(`${base}?deleted=${encodeURIComponent(contactId)}` as Route);
      }}
      onRecordConsent={async (input) => {
        await api.recordContactConsent(business.id, contactId, input, newIdempotencyKey());
        await refresh();
      }}
      onAddNote={async (text) => {
        await api.addContactNote(business.id, contactId, text, newIdempotencyKey());
        await refresh();
      }}
      timelineHasMore={data !== null && data.nextCursor !== null}
      timelineLoadingMore={loadingMore}
      onLoadMoreTimeline={() => {
        if (data === null || data.nextCursor === null || loadingMore) return;
        const cursor = data.nextCursor;
        setLoadingMore(true);
        api
          .getContactTimeline(business.id, contactId, { limit: 20, cursor })
          .then((page) => {
            setState((current) =>
              current.status === 'ready'
                ? {
                    status: 'ready',
                    data: {
                      ...current.data,
                      timeline: [...current.data.timeline, ...page.data],
                      nextCursor: page.nextCursor,
                    },
                  }
                : current,
            );
          })
          .catch(() => undefined)
          .finally(() => {
            setLoadingMore(false);
          });
      }}
    />
  );
}
