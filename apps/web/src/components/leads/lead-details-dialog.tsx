import type { Lead } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Modal } from '@/components/ui/modal';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { formatDate, formatDateTime } from '@/lib/format';
import { answerLabel } from './lead-form-model';
import { leadName, leadSourceText } from './lead-model';

export type LeadDetailsState =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; lead: Lead };

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[10rem_1fr] sm:gap-3">
      <dt className="text-body text-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-body break-words text-fg">{children}</dd>
    </div>
  );
}

/** One lead: what the person answered, where it came from and the contact it belongs to. */
export function LeadDetailsDialog({
  state,
  businessId,
  business,
  onClose,
}: {
  /** Null while no lead is open. */
  state: LeadDetailsState | null;
  businessId: string;
  business: { locale: string; timezone: string };
  onClose: () => void;
}) {
  const lead = state?.status === 'ready' ? state.lead : null;
  return (
    <Modal
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={lead === null ? 'Lead' : leadName(lead)}
    >
      {state?.status === 'loading' && (
        <SkeletonGroup label="Loading the lead…">
          <SkeletonText lines={4} />
        </SkeletonGroup>
      )}
      {state?.status === 'error' && (
        <p role="alert" className="text-body text-danger-fg">
          {state.message}
        </p>
      )}
      {lead !== null && (
        <div className="flex flex-col gap-4">
          <dl className="flex flex-col divide-y divide-stroke">
            <Row label="Contact">
              {lead.contact === null ? (
                'No contact was made: the form had no phone number or email we could use.'
              ) : (
                <Link
                  href={`/b/${businessId}/contacts/${lead.contact.id}` as Route}
                  className="font-semibold text-brand hover:text-brand-hover"
                >
                  Open the contact
                </Link>
              )}
            </Row>
            {lead.contact?.phone && <Row label="Phone">{lead.contact.phone}</Row>}
            {lead.contact?.email && <Row label="Email">{lead.contact.email}</Row>}
            <Row label="Sent">{formatDateTime(lead.submittedAt, business)}</Row>
            <Row label="Received">{formatDateTime(lead.receivedAt, business)}</Row>
            <Row label="Form">{lead.form.name ?? lead.form.metaFormId}</Row>
            <Row label="Source">{leadSourceText(lead)}</Row>
            <Row label="Consent given">
              {[
                ...(lead.consentGiven.whatsapp ? ['WhatsApp'] : []),
                ...(lead.consentGiven.email ? ['Email'] : []),
              ].join(', ') || 'None'}
            </Row>
          </dl>
          <section aria-labelledby="lead-answers">
            <h3 id="lead-answers" className="text-subtitle font-semibold text-fg">
              Answers
            </h3>
            {lead.answers === null ? (
              <p className="mt-1 text-body text-fg-muted">
                Form answers are kept for 30 days. The contact keeps what the form collected.
              </p>
            ) : (
              <>
                <dl className="flex flex-col divide-y divide-stroke">
                  {lead.answers.map((item, index) => (
                    <Row key={index} label={answerLabel(item.question)}>
                      {item.answer}
                    </Row>
                  ))}
                </dl>
                {lead.answersKeptUntil !== null && (
                  <p className="mt-1 text-caption text-fg-subtle">
                    Kept here until {formatDate(lead.answersKeptUntil, business)}.
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
