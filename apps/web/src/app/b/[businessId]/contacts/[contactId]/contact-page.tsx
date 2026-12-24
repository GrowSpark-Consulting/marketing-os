'use client';

import {
  hasPermission,
  type Contact,
  type ContactTimelineEvent,
  type CustomField,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { ConsentHistory } from '@/components/contacts/consent-history';
import { ContactDetail, type ContactDetailState } from '@/components/contacts/contact-detail';
import {
  contactFieldErrors,
  toConsentHistoryEntry,
  toContactDetail,
  toContractCustomFieldValues,
  toCustomFieldDefinition,
  toUpdateContactBody,
  withTag,
  withoutTag,
} from '@/components/contacts/contacts-adapter';
import { Card, CardHeader } from '@/components/ui/card';
import { describeError, isNotFound } from '@/lib/api/errors';
import { newIdempotencyKey, useApi, useReverifiedAction } from '@/lib/api/hooks';
import { useJobStatus } from '@/lib/api/jobs';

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
  const canErase = hasPermission(business.role, 'business.owner');
  const base = `/b/${business.id}/contacts`;
  const [state, setState] = useState<PageState>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  /** A change was saved, but reading the page again failed. */
  const [stale, setStale] = useState(false);
  const [erasedJobId, setErasedJobId] = useState<string | null>(null);
  const [consentReloadKey, setConsentReloadKey] = useState(0);
  const eraseKeyRef = useRef<string>(newIdempotencyKey());
  const eraseJob = useJobStatus(business.id, erasedJobId);

  const runErase = useReverifiedAction(async () => {
    const { jobId } = await api.eraseContact(business.id, contactId, eraseKeyRef.current);
    eraseKeyRef.current = newIdempotencyKey();
    setErasedJobId(jobId);
  });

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

  /**
   * After a change: the saved contact, and the timeline's first page again. The change is saved by
   * then, so a failed read is not a failed change: it must not invite a second note or consent record.
   */
  const applyContact = useCallback(
    async (contact: Contact) => {
      const timeline = await api
        .getContactTimeline(business.id, contact.id, { limit: 20 })
        .catch(() => null);
      setState((current) =>
        current.status === 'ready'
          ? {
              status: 'ready',
              data: {
                ...current.data,
                contact,
                ...(timeline === null
                  ? {}
                  : { timeline: timeline.data, nextCursor: timeline.nextCursor }),
              },
            }
          : current,
      );
      setStale(timeline === null);
    },
    [api, business.id],
  );

  const refresh = useCallback(async () => {
    const contact = await api.getContact(business.id, contactId).catch(() => null);
    if (contact === null) setStale(true);
    else await applyContact(contact);
  }, [api, applyContact, business.id, contactId]);

  const loadConsentHistory = useCallback(
    async (cursor: string | null) => {
      const page = await api.getContactConsents(
        business.id,
        contactId,
        cursor === null ? { limit: 20 } : { limit: 20, cursor },
      );
      return { entries: page.data.map(toConsentHistoryEntry), nextCursor: page.nextCursor };
    },
    [api, business.id, contactId],
  );

  if (erasedJobId !== null) {
    const done = eraseJob.status === 'completed';
    const failed = eraseJob.status === 'failed';
    // Reading the job failed or took too long: the erase may still finish, so claim neither.
    const unknown = ['error', 'gone', 'timed_out'].includes(eraseJob.status);
    return (
      <Card className="mx-auto max-w-lg">
        <CardHeader
          title={
            done
              ? 'Contact permanently erased'
              : failed
                ? 'Could not finish erasing'
                : unknown
                  ? 'The erase is not confirmed yet'
                  : 'Erasing contact…'
          }
          description={
            done
              ? 'The contact and their history have been permanently removed.'
              : failed
                ? `The contact is hidden from everyone, but their data has not been fully deleted. Ask for help and quote this reference: ${erasedJobId}`
                : unknown
                  ? `The contact is hidden from everyone. We could not confirm that their data is deleted yet; it may still be in progress. If you need proof, quote this reference: ${erasedJobId}`
                  : 'The contact is hidden from everyone now. Their data is being deleted; keep this page open to see when it is done.'
          }
        />
        <Link href={base as Route} className="text-body font-semibold text-brand underline">
          Back to contacts
        </Link>
      </Card>
    );
  }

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
      canErase={canErase}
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
      onErase={() => runErase()}
      onRecordConsent={async (input) => {
        await api.recordContactConsent(business.id, contactId, input, newIdempotencyKey());
        await refresh();
        setConsentReloadKey((key) => key + 1);
      }}
      onAddNote={async (text) => {
        await api.addContactNote(business.id, contactId, text, newIdempotencyKey());
        await refresh();
      }}
      consentHistory={
        <ConsentHistory
          business={business}
          onLoad={loadConsentHistory}
          reloadKey={consentReloadKey}
        />
      }
      timelineHasMore={data !== null && data.nextCursor !== null}
      timelineLoadingMore={loadingMore}
      timelineError={
        olderError ??
        (stale
          ? 'Your change is saved, but the latest details could not be loaded. Reload the page to see them.'
          : null)
      }
      onLoadMoreTimeline={() => {
        if (data === null || data.nextCursor === null || loadingMore) return;
        const cursor = data.nextCursor;
        setLoadingMore(true);
        setOlderError(null);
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
          .catch((error: unknown) => {
            setOlderError(describeError(error));
          })
          .finally(() => {
            setLoadingMore(false);
          });
      }}
    />
  );
}
