import { Badge } from '@/components/ui/badge';
import { formatDateTime } from '@/lib/format';
import {
  CONSENT_CHANNELS,
  CONSENT_CHANNEL_LABELS,
  CONSENT_SOURCE_LABELS,
  consentFor,
  type ConsentRecord,
} from './contact-model';

export type ConsentPanelProps = {
  records: readonly ConsentRecord[];
  business: { locale: string; timezone: string };
};

/**
 * Consent per channel (V1 plan 9.1), display only: granted or withdrawn, with how and when it was
 * recorded, the exact wording shown and the IP address where we have it. With no record, the
 * business may not message on that channel. Consent comes from forms, imports, ad leads and the
 * unsubscribe link, or is recorded by hand with its wording (RecordConsentForm, D19).
 */
export function ConsentPanel({ records, business }: ConsentPanelProps) {
  return (
    <ul className="flex flex-col gap-3">
      {CONSENT_CHANNELS.map((channel) => {
        const record = consentFor(records, channel);
        const label = CONSENT_CHANNEL_LABELS[channel];
        return (
          <li
            key={channel}
            aria-label={`${label} consent`}
            className="rounded-md border border-stroke p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold text-fg">{label}</span>
              {record === null ? (
                <Badge>No consent recorded</Badge>
              ) : record.status === 'granted' ? (
                <Badge tone="success">Consent given</Badge>
              ) : (
                <Badge tone="danger">Consent withdrawn</Badge>
              )}
            </div>
            {record === null ? (
              <p className="mt-1 text-small text-fg-subtle">
                Messages on {label} are not sent to this contact.
              </p>
            ) : (
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-small">
                <dt className="text-fg-muted">How</dt>
                <dd className="text-fg">{CONSENT_SOURCE_LABELS[record.source]}</dd>
                <dt className="text-fg-muted">When</dt>
                <dd className="text-fg">{formatDateTime(record.recordedAt, business)}</dd>
                {record.wording && (
                  <>
                    <dt className="text-fg-muted">Wording shown</dt>
                    <dd className="text-fg">“{record.wording}”</dd>
                  </>
                )}
                {record.ipAddress && (
                  <>
                    <dt className="text-fg-muted">IP address</dt>
                    <dd className="text-fg tabular-nums">{record.ipAddress}</dd>
                  </>
                )}
              </dl>
            )}
          </li>
        );
      })}
    </ul>
  );
}
