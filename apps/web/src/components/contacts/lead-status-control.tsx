'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { formatMoney, moneyToInputText, type Money } from '@/lib/format';
import {
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  validateLeadStatus,
  type LeadStatus,
  type LeadStatusChange,
} from './contact-model';
import { LeadStatusBadge } from './lead-status-badge';

export type LeadStatusControlProps = {
  status: LeadStatus;
  customerValue: Money | null;
  /** The business currency, used for a new customer value (CLAUDE.md rule 16). */
  currency: string;
  locale: string;
  /** drafts.write (Owner, Admin, Editor). Viewers see the status only. */
  canEdit: boolean;
  /** Saves the change; the server writes the timeline event and the activity entry. */
  onChange: (change: LeadStatusChange) => MaybePromise;
};

/**
 * Lead status control (V1 plan 9.2): New → Contacted → Customer (with value) → Lost. Choosing
 * Customer asks for the value; nothing is saved until "Save status". The shown status is the
 * parent's, so it changes only after the server confirms (no optimistic update).
 */
export function LeadStatusControl({
  status,
  customerValue,
  currency,
  locale,
  canEdit,
  onChange,
}: LeadStatusControlProps) {
  const [selected, setSelected] = useState<LeadStatus>(status);
  const [valueText, setValueText] = useState(customerValue ? moneyToInputText(customerValue) : '');
  const [valueError, setValueError] = useState<string | null>(null);
  const action = usePendingAction();

  const valueCurrency = customerValue?.currency ?? currency;
  const unchanged =
    selected === status &&
    (selected !== 'customer' ||
      valueText.trim() === (customerValue ? moneyToInputText(customerValue) : ''));

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = validateLeadStatus({ status: selected, valueText, currency: valueCurrency });
    if (!result.ok) {
      setValueError(result.error);
      return;
    }
    setValueError(null);
    await action.run(() => onChange(result.value));
  }

  if (!canEdit) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <LeadStatusBadge status={status} />
        {status === 'customer' && customerValue && (
          <span className="text-body text-fg tabular-nums">
            {formatMoney(customerValue, locale)}
          </span>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-small text-fg-muted">Now:</span>
        <LeadStatusBadge status={status} />
        {status === 'customer' && customerValue && (
          <span className="text-body text-fg tabular-nums">
            {formatMoney(customerValue, locale)}
          </span>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Lead status"
          value={selected}
          disabled={action.pending}
          onChange={(event) => {
            setSelected(event.target.value as LeadStatus);
            setValueError(null);
            action.clearError();
          }}
        >
          {LEAD_STATUSES.map((option) => (
            <option key={option} value={option}>
              {LEAD_STATUS_LABELS[option]}
            </option>
          ))}
        </Select>
        {selected === 'customer' && (
          <TextField
            label={`Customer value (${valueCurrency})`}
            inputMode="decimal"
            value={valueText}
            disabled={action.pending}
            error={valueError ?? undefined}
            hint="What this customer is worth to you, for revenue reports."
            onChange={(event) => {
              setValueText(event.target.value);
              setValueError(null);
            }}
          />
        )}
      </div>
      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
      <div>
        <Button type="submit" variant="primary" disabled={unchanged || action.pending}>
          {action.pending ? 'Saving…' : 'Save status'}
        </Button>
      </div>
    </form>
  );
}
