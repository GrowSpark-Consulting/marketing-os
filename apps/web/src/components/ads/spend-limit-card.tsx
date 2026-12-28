'use client';

import { hasPermission, type AdSpendLimit } from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { describeError, issueTextAt } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { cx } from '@/lib/cx';
import {
  formatDateTime,
  formatMoney,
  formatPercent,
  moneyToInputText,
  parseMoneyInput,
} from '@/lib/format';
import { MONEY_PROBLEMS } from './campaign-model';

export type SpendLimitCardProps = {
  businessId: string;
  /** Our asset ID of the ad account. */
  adAccountId: string;
  /** Says which ad account it is, where several are shown. */
  showAccount?: boolean;
  onSaved?: () => Promise<void>;
  /** For a link that leads here. */
  id?: string;
};

/**
 * The most an ad account may plan to spend in a month (D27): nothing is published without it. The
 * onboarding answer only fills in the field; it counts once an Owner or Admin saves it.
 */
export function SpendLimitCard({
  businessId,
  adAccountId,
  showAccount = false,
  onSaved,
  id,
}: SpendLimitCardProps) {
  const { business } = useBusiness();
  const api = useEndpoints(createConnectionsEndpoints);
  const { state, reload } = useApiData(`spend-limit:${businessId}:${adAccountId}`, (signal) =>
    api.getSpendLimit(businessId, adAccountId, signal),
  );
  /** The newest answer after a save. */
  const [saved, setSaved] = useState<AdSpendLimit | null>(null);
  const current = saved ?? (state.status === 'success' ? state.data : null);
  return (
    <Card id={id} tabIndex={-1} className="flex scroll-mt-16 flex-col gap-3">
      <CardHeader
        className="mb-0"
        title="Monthly spend limit"
        description={
          showAccount && current !== null
            ? `The most all campaigns of ${current.adAccount.name} (${current.adAccount.externalId}) together may plan to spend in a month.`
            : 'The most all campaigns of this ad account together may plan to spend in a month.'
        }
        actions={
          current !== null && current.limit === null ? (
            <Badge tone="warning">Not set</Badge>
          ) : undefined
        }
      />
      {current?.spentThisMonth && <SpentThisMonth spent={current.spentThisMonth} />}
      {current !== null ? (
        <LimitBody
          current={current}
          canSave={hasPermission(business.role, 'business.settings')}
          onSave={async (amountMinor) => {
            const { currency } = current.adAccount;
            setSaved(
              await api.setSpendLimit(businessId, adAccountId, {
                limit: { amountMinor, currency },
              }),
            );
            // The limit is saved already; the page only shows what follows from it.
            await onSaved?.().catch(() => undefined);
          }}
        />
      ) : state.status === 'error' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-danger-fg">
          {describeError(state.error)}
          <Button size="sm" onClick={reload}>
            Try again
          </Button>
        </div>
      ) : (
        <SkeletonGroup label="Loading the spend limit…">
          <SkeletonText lines={2} />
        </SkeletonGroup>
      )}
    </Card>
  );
}

/** What the whole ad account spent, from Facebook's numbers. The server warns and pauses, not this bar. */
function SpentThisMonth({ spent }: { spent: NonNullable<AdSpendLimit['spentThisMonth']> }) {
  const { business } = useBusiness();
  const labelId = useId();
  const { percent } = spent;
  const amount = formatMoney(spent.spent, business.locale);
  return (
    <div className="text-body">
      <p id={labelId} className="flex flex-wrap items-baseline justify-between gap-x-3 text-fg">
        <span>
          Spent this month: <span className="font-semibold tabular-nums">{amount}</span>
        </span>
        {percent !== null && (
          <span className="tabular-nums">
            {formatPercent(percent, business.locale)} of the limit
          </span>
        )}
      </p>
      {percent !== null && (
        <div
          role="meter"
          aria-labelledby={labelId}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(percent, 100)}
          aria-valuetext={`${formatPercent(percent, business.locale)} of the monthly limit`}
          className="mt-1.5 h-2 overflow-hidden rounded-full bg-stroke"
        >
          <div
            className={cx('h-full rounded-full', percent >= 100 ? 'bg-danger' : 'bg-brand')}
            style={{ width: `${String(Math.min(percent, 100))}%` }}
          />
        </div>
      )}
      <p className="mt-1 text-caption text-fg-subtle">
        Updated {formatDateTime(spent.syncedAt, business)}
      </p>
    </div>
  );
}

function LimitBody({
  current,
  canSave,
  onSave,
}: {
  current: AdSpendLimit;
  canSave: boolean;
  onSave: (amountMinor: number) => Promise<void>;
}) {
  const { business } = useBusiness();
  const { limit, suggestion, setAt, setBy, adAccount } = current;
  /** Null until someone types: the field shows the limit, or the suggestion to start from. */
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const saving = usePendingAction();
  const start = limit ?? suggestion?.limit ?? null;
  const text = typed ?? (start === null ? '' : moneyToInputText(start));
  const setText =
    setAt === null
      ? null
      : `Set on ${formatDateTime(setAt, business)}${setBy?.name ? ` by ${setBy.name}` : ''}.`;

  if (!canSave) {
    return (
      <p className="text-body text-fg">
        {limit === null ? (
          'No limit is set, so nothing can be published yet. '
        ) : (
          <>
            <span className="font-semibold">{formatMoney(limit, business.locale)}</span> a month.{' '}
            {setText}{' '}
          </>
        )}
        <span className="text-fg-muted">
          Ask an Owner or Admin to {limit === null ? 'set' : 'change'} it.
        </span>
      </p>
    );
  }

  const save = () => {
    const parsed = parseMoneyInput(text, adAccount.currency);
    if (!parsed.ok) {
      setProblem(parsed.reason === 'empty' ? 'Give an amount.' : MONEY_PROBLEMS[parsed.reason]);
      return;
    }
    if (parsed.amountMinor === 0) {
      setProblem('Set a limit above zero.');
      return;
    }
    setProblem(null);
    void saving.run(async () => {
      try {
        await onSave(parsed.amountMinor);
        setTyped(null);
      } catch (error) {
        const onField =
          issueTextAt(error, 'limit.amountMinor') ?? issueTextAt(error, 'limit.currency');
        if (onField === undefined) throw error;
        setProblem(onField);
      }
    });
  };

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <TextField
          label={`Limit per month (${adAccount.currency})`}
          className="w-full sm:w-72"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          error={problem ?? undefined}
          hint={
            limit !== null
              ? setText
              : suggestion !== null && typed === null
                ? `From your answer: ${suggestion.basedOn}. It counts only after you save it.`
                : 'Nothing can be published before a limit is saved.'
          }
          onChange={(event) => {
            setTyped(event.target.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            // Inside the wizard's form, Enter would press "Next".
            if (event.key !== 'Enter') return;
            event.preventDefault();
            save();
          }}
        />
        <Button
          // In line with the field, under its label.
          className="sm:mt-6"
          disabled={saving.pending || (limit !== null && typed === null)}
          onClick={save}
        >
          {saving.pending ? 'Saving…' : 'Save limit'}
        </Button>
      </div>
      {saving.error !== null && (
        <p role="alert" className="text-body text-danger-fg">
          The limit was not saved. {saving.error}
        </p>
      )}
    </>
  );
}
