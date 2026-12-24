'use client';

import { useId, useState, type ReactNode } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ContactsIcon, ErrorIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { cx } from '@/lib/cx';
import { formatDate } from '@/lib/format';
import { ApiRequestError } from '@/lib/api/errors';
import { isReverificationCancelled } from '@/lib/api/hooks';
import { AddNoteForm } from './add-note-form';
import { ConsentPanel } from './consent-panel';
import { ContactFormDialog } from './contact-form-dialog';
import {
  CONTACT_SOURCE_LABELS,
  contactDisplayName,
  type ContactDetail as ContactDetailModel,
  type ContactInputErrors,
  type ContactInputValue,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type LeadStatusChange,
} from './contact-model';
import { ContactTags } from './contact-tags';
import { ContactTimeline } from './contact-timeline';
import { RecordConsentForm, type ConsentInput } from './record-consent-form';
import { CustomFieldValues } from './custom-field-values';
import { LeadStatusControl } from './lead-status-control';

export type ContactDetailState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** Missing, deleted, or another business's contact: the API answers 404 for all three. */
  | { status: 'not_found' }
  | { status: 'success'; contact: ContactDetailModel };

export type ContactDetailProps = {
  state: ContactDetailState;
  business: { locale: string; timezone: string; currency: string };
  customFieldDefinitions: readonly CustomFieldDefinition[];
  tagSuggestions?: readonly string[] | undefined;
  /** drafts.write (Owner, Admin, Editor): edit details, status, tags and custom fields. */
  canEdit: boolean;
  /** Admin and above (Week 2 Backend Plan day 11): soft delete. */
  canDelete: boolean;
  /** Owner only (D19): permanent erasure. */
  canErase?: boolean | undefined;
  backHref: string;
  /** Shown while the contact has an open duplicate flag. */
  duplicatesHref?: string | undefined;
  customFieldSettingsHref?: string | undefined;
  onRetry?: (() => void) | undefined;
  onUpdateDetails: (value: ContactInputValue) => Promise<ContactInputErrors | undefined>;
  onChangeLeadStatus: (change: LeadStatusChange) => MaybePromise;
  onAddTag: (tag: string) => MaybePromise;
  onRemoveTag: (tag: string) => MaybePromise;
  onSaveCustomFields: (changes: Record<string, CustomFieldValue>) => MaybePromise;
  /** Soft delete; the parent navigates back to the list after it succeeds. */
  onDelete: () => MaybePromise;
  onErase?: (() => MaybePromise) | undefined;
  timelineHasMore?: boolean | undefined;
  timelineLoadingMore?: boolean | undefined;
  timelineError?: string | null | undefined;
  onLoadMoreTimeline?: (() => void) | undefined;
  /** Records consent or a withdrawal by hand (shown with `canEdit`). */
  onRecordConsent?: ((input: ConsentInput) => MaybePromise) | undefined;
  /** Adds a note to the timeline (shown with `canEdit`). */
  onAddNote?: ((text: string) => MaybePromise) | undefined;
  /** Every consent record (`ConsentHistory`), shown under the latest per channel. */
  consentHistory?: ReactNode;
  className?: string | undefined;
};

/**
 * A contact's page (Week 2 Frontend Plan, day 11): details, lead status control, tags, custom
 * fields, consent per channel and the timeline. Every change is a callback the page awaits, and
 * what is shown comes from `state`, so nothing changes on screen before the server confirms.
 */
export function ContactDetail({
  state,
  business,
  customFieldDefinitions,
  tagSuggestions,
  canEdit,
  canDelete,
  canErase = false,
  backHref,
  duplicatesHref,
  customFieldSettingsHref,
  onRetry,
  onUpdateDetails,
  onChangeLeadStatus,
  onAddTag,
  onRemoveTag,
  onSaveCustomFields,
  onDelete,
  onErase,
  timelineHasMore,
  timelineLoadingMore,
  timelineError,
  onLoadMoreTimeline,
  onRecordConsent,
  onAddNote,
  consentHistory,
  className,
}: ContactDetailProps) {
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingErase, setConfirmingErase] = useState(false);
  const deletion = usePendingAction();
  const erasure = usePendingAction();

  const back = (
    <a href={backHref} className="text-body font-semibold text-brand hover:underline">
      ← All contacts
    </a>
  );

  if (state.status === 'loading') {
    return (
      <div className={cx('flex flex-col gap-4', className)}>
        {back}
        <SkeletonGroup label="Loading contact…">
          <Skeleton className="h-8 w-64" />
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        </SkeletonGroup>
      </div>
    );
  }

  if (state.status === 'error' || state.status === 'not_found') {
    return (
      <div className={cx('flex flex-col gap-4', className)}>
        {back}
        <Card>
          {state.status === 'error' ? (
            <EmptyState
              icon={<ErrorIcon />}
              title="This contact could not be loaded"
              description={state.message}
              action={onRetry && <Button onClick={onRetry}>Try again</Button>}
            />
          ) : (
            <EmptyState
              icon={<ContactsIcon />}
              title="Contact not found"
              description="It may have been deleted, or the link is wrong."
            />
          )}
        </Card>
      </div>
    );
  }

  const { contact } = state;
  const name = contactDisplayName(contact);

  return (
    <section aria-labelledby={headingId} className={cx('flex min-w-0 flex-col gap-4', className)}>
      {back}
      <PageHeader
        className="mb-0"
        title={<span id={headingId}>{name}</span>}
        description={`${CONTACT_SOURCE_LABELS[contact.source]} · added ${formatDate(contact.createdAt, business)}`}
        actions={
          <>
            {canEdit && (
              <Button
                onClick={() => {
                  setEditing(true);
                }}
              >
                Edit details
              </Button>
            )}
            {canDelete && (
              <Button
                variant="danger"
                onClick={() => {
                  deletion.clearError();
                  setConfirmingDelete(true);
                }}
              >
                Delete
              </Button>
            )}
            {canErase && onErase && (
              <Button
                variant="subtle"
                onClick={() => {
                  erasure.clearError();
                  setConfirmingErase(true);
                }}
              >
                Erase permanently
              </Button>
            )}
          </>
        }
      />

      {contact.possibleDuplicate && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-warning bg-warning-tint">
          <p className="text-body text-fg">
            <Badge tone="warning" className="me-2">
              Possible duplicate
            </Badge>
            Another contact has the same phone or email. Nothing is merged automatically.
          </p>
          {duplicatesHref && (
            <a href={duplicatesHref} className="text-body font-semibold text-brand hover:underline">
              Review duplicates
            </a>
          )}
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardHeader title="Details" />
            <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-body">
              <dt className="text-fg-muted">Phone</dt>
              <dd className="text-fg tabular-nums">{contact.phone ?? '—'}</dd>
              <dt className="text-fg-muted">Email</dt>
              <dd className="break-all text-fg">{contact.email ?? '—'}</dd>
              <dt className="text-fg-muted">City</dt>
              <dd className="text-fg">{contact.city ?? '—'}</dd>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Lead status" description="New, Contacted, Customer or Lost." />
            <LeadStatusControl
              // A new status from the server resets the control's form.
              key={`${contact.leadStatus}:${String(contact.customerValue?.amountMinor ?? '')}`}
              status={contact.leadStatus}
              customerValue={contact.customerValue}
              currency={business.currency}
              locale={business.locale}
              canEdit={canEdit}
              onChange={onChangeLeadStatus}
            />
          </Card>

          <Card>
            <CardHeader title="Tags" />
            <ContactTags
              tags={contact.tags}
              suggestions={tagSuggestions}
              canEdit={canEdit}
              onAdd={onAddTag}
              onRemove={onRemoveTag}
            />
          </Card>

          <Card>
            <CardHeader title="Custom fields" />
            <CustomFieldValues
              definitions={customFieldDefinitions}
              values={contact.customFields}
              locale={business.locale}
              canEdit={canEdit}
              onSave={onSaveCustomFields}
              settingsHref={customFieldSettingsHref}
            />
          </Card>

          <Card>
            <CardHeader
              title="Consent"
              description="Whether this contact agreed to hear from you on each channel."
            />
            <div className="flex flex-col gap-4">
              <ConsentPanel records={contact.consent} business={business} />
              {canEdit && onRecordConsent && <RecordConsentForm onRecord={onRecordConsent} />}
              {consentHistory}
            </div>
          </Card>
        </div>

        <Card className="min-w-0">
          <CardHeader title="Timeline" description="Newest first." />
          {canEdit && onAddNote && (
            <div className="mb-4">
              <AddNoteForm onAdd={onAddNote} />
            </div>
          )}
          <ContactTimeline
            events={contact.timeline}
            business={business}
            hasMore={timelineHasMore}
            loadingMore={timelineLoadingMore}
            onLoadMore={onLoadMoreTimeline}
            error={timelineError}
          />
        </Card>
      </div>

      {canEdit && (
        <ContactFormDialog
          open={editing}
          onOpenChange={setEditing}
          initial={{
            name: contact.name,
            phone: contact.phone,
            email: contact.email,
            city: contact.city,
          }}
          onSubmit={onUpdateDetails}
        />
      )}

      <Modal
        open={confirmingDelete}
        onOpenChange={(open) => {
          if (!deletion.pending) setConfirmingDelete(open);
        }}
        title={`Delete ${name}?`}
        description="The contact is removed from every list and is no longer messaged."
        size="sm"
        footer={
          <>
            <Button
              disabled={deletion.pending}
              onClick={() => {
                setConfirmingDelete(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deletion.pending}
              onClick={() => {
                void deletion.run(onDelete).then((ok) => {
                  if (ok) setConfirmingDelete(false);
                });
              }}
            >
              {deletion.pending ? 'Deleting…' : 'Delete contact'}
            </Button>
          </>
        }
      >
        {deletion.error && (
          <p role="alert" className="text-caption text-danger">
            {deletion.error}
          </p>
        )}
      </Modal>
      <Modal
        open={confirmingErase}
        onOpenChange={(open) => {
          if (!erasure.pending) setConfirmingErase(open);
        }}
        title={`Erase ${name} permanently?`}
        description="This removes the contact and their history immediately and cannot be undone. You may be asked to confirm it is you first."
        size="sm"
        footer={
          <>
            <Button
              disabled={erasure.pending}
              onClick={() => {
                setConfirmingErase(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={erasure.pending || !onErase}
              onClick={() => {
                if (!onErase) return;
                void erasure
                  .run(async () => {
                    try {
                      await onErase();
                    } catch (error) {
                      if (!isReverificationCancelled(error)) throw error;
                      throw new ApiRequestError({
                        status: 403,
                        code: 'FORBIDDEN',
                        message: 'Please confirm it is you to continue.',
                        details: { reason: 'reauth_required' },
                        requestId: null,
                      });
                    }
                  })
                  .then((ok) => {
                    if (ok) setConfirmingErase(false);
                  });
              }}
            >
              {erasure.pending ? 'Erasing…' : 'Erase permanently'}
            </Button>
          </>
        }
      >
        {erasure.error && (
          <p role="alert" className="text-caption text-danger">
            {erasure.error}
          </p>
        )}
      </Modal>
    </section>
  );
}
