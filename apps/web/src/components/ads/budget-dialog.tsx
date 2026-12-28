'use client';

import type { Campaign } from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { TextField } from '@/components/ui/text-field';
import { moneyToInputText, parseMoneyInput } from '@/lib/format';
import { MONEY_PROBLEMS } from './campaign-model';
import { budgetText } from './campaign-status-model';
import { SpendLimitLink } from './spend-limit-link';

export type BudgetDialogProps = {
  businessId: string;
  campaign: Campaign;
  /** An Editor's large change waits for an Owner or Admin; the server says which one is large. */
  mayNeedApproval: boolean;
  saving: boolean;
  error: string | null;
  overLimit: boolean;
  onSave: (amountMinor: number) => void;
  onClose: () => void;
};

/** A new budget, of the same kind (a day, or in total) and in the same currency. */
export function BudgetDialog({
  businessId,
  campaign,
  mayNeedApproval,
  saving,
  error,
  overLimit,
  onSave,
  onClose,
}: BudgetDialogProps) {
  const { business } = useBusiness();
  const { budget, budgetType } = campaign;
  const [text, setText] = useState(() => moneyToInputText(budget));
  const [problem, setProblem] = useState<string | null>(null);
  const formId = useId();
  const save = () => {
    const parsed = parseMoneyInput(text, budget.currency);
    if (!parsed.ok) {
      setProblem(parsed.reason === 'empty' ? 'Give an amount.' : MONEY_PROBLEMS[parsed.reason]);
    } else if (parsed.amountMinor === 0) {
      setProblem('Set a budget above zero.');
    } else if (parsed.amountMinor === budget.amountMinor) {
      setProblem('This is the budget it has now.');
    } else {
      setProblem(null);
      onSave(parsed.amountMinor);
    }
  };
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      size="sm"
      title="Change the budget"
      description={`Now: ${budgetText(campaign, business.locale)}.`}
      footer={
        <>
          <Button disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={saving}
            aria-busy={saving || undefined}
          >
            {saving ? 'Sending…' : 'Change the budget'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving) save();
        }}
      >
        <TextField
          label={`New budget ${budgetType === 'daily' ? 'a day' : 'in total'} (${budget.currency})`}
          inputMode="decimal"
          autoComplete="off"
          value={text}
          error={problem ?? undefined}
          hint={
            mayNeedApproval
              ? 'A large change waits until an Owner or Admin approves it.'
              : 'Facebook uses it as soon as it has the change.'
          }
          onChange={(event) => {
            setText(event.target.value);
            setProblem(null);
          }}
        />
      </form>
      {error !== null && (
        <div role="alert" className="mt-3 text-body text-danger-fg">
          {error}
          {overLimit && <SpendLimitLink businessId={businessId} />}
        </div>
      )}
    </Modal>
  );
}
