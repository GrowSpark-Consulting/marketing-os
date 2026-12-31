'use client';

import {
  hasPermission,
  type Autonomy,
  type AutonomyLevelName,
  type AutonomyLimits,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox, RadioGroup } from '@/components/ui/choice';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { createAiControlEndpoints } from '@/lib/api/endpoints-ai-control';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import {
  autopilotSummary,
  changesOf,
  DEFAULT_EXPIRY_HOURS,
  DEFAULT_PERCENT,
  GROUPS,
  LEVELS,
  OUTCOMES,
  valuesOf,
  type Errors,
  type Values,
} from './model';

/** How far the AI may go, and the limits that need no approval (V1 plan 9.7; D39). Owner and Admin change it; all read it. */
export function AutonomyPage() {
  const { business, reload: reloadBusiness } = useBusiness();
  const api = useEndpoints(createAiControlEndpoints);
  const { state, reload } = useApiData(`autonomy:${business.id}`, (signal) =>
    api.getAutonomy(business.id, signal),
  );
  return (
    <>
      <PageHeader
        title="Autonomy and limits"
        description="Decide what AI may do by itself, and what waits for an Owner or Admin."
      />
      {state.status === 'loading' && <PageLoading label="Loading the limits…" />}
      {state.status === 'error' && (
        <PageError message={describeError(state.error)} onRetry={reload} />
      )}
      {state.status === 'success' && (
        <AutonomyForm
          // A save reloads; the key resets the fields to what was saved.
          key={JSON.stringify([
            state.data.autonomyLevel,
            state.data.limits,
            state.data.approvalExpiryHours,
          ])}
          saved={state.data}
          onSaved={() => {
            reload();
            reloadBusiness();
          }}
        />
      )}
    </>
  );
}

function AutonomyForm({ saved, onSaved }: { saved: Autonomy; onSaved: () => void }) {
  const { business } = useBusiness();
  const api = useEndpoints(createAiControlEndpoints);
  const toast = useToast();
  const [values, setValues] = useState(() => valuesOf(saved));
  const [errors, setErrors] = useState<Errors>({});
  const [pending, setPending] = useState(false);
  const [asking, setAsking] = useState(false);

  const canChange = hasPermission(business.role, 'business.settings');
  const disabled = !canChange || pending;
  const { body, errors: problems } = changesOf(saved, values, business.currency);
  const invalid = Object.keys(problems).length > 0;
  const dirty = invalid || Object.keys(body).length > 0;
  const set = (part: Partial<Values>) => {
    setValues((current) => ({ ...current, ...part }));
  };
  const text = (name: Exclude<keyof Values, 'level' | 'live'>) => ({
    value: values[name],
    disabled,
    error: errors[name],
    className: 'sm:max-w-64',
    onChange: (event: { target: { value: string } }) => {
      set({ [name]: event.target.value });
    },
  });

  async function save() {
    if (pending) return;
    setPending(true);
    try {
      await api.updateAutonomy(business.id, body);
      toast.show({ title: 'Autonomy and limits saved', variant: 'success' });
      setAsking(false);
      onSaved();
    } catch (error) {
      toast.show({
        title: 'Autonomy and limits were not saved',
        description: describeError(error),
        variant: 'danger',
      });
    } finally {
      setPending(false);
    }
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !dirty) return;
    setErrors(problems);
    if (invalid) return;
    if (body.autonomyLevel === 'autopilot') setAsking(true);
    else void save();
  }

  const currency = saved.limits.budgetChangePerDay?.currency ?? business.currency;
  const autopilotCurrency = saved.limits.autopilotSpend?.currency ?? business.currency;
  const nextLimits: AutonomyLimits = { ...saved.limits };
  for (const [name, value] of Object.entries(body.limits ?? {})) {
    Object.assign(nextLimits, { [name]: value });
  }

  return (
    <div className="flex flex-col gap-4">
      {!canChange && (
        <p className="rounded-md bg-surface-subtle px-3 py-2 text-small text-fg-muted">
          Only Owners and Admins can change these settings.
        </p>
      )}
      <form noValidate className="flex flex-col gap-4" onSubmit={onSubmit}>
        <Card>
          <CardHeader title="How much AI does by itself" />
          <RadioGroup
            legend="Autonomy level"
            value={values.level}
            disabled={disabled}
            onChange={(level) => {
              set({ level });
            }}
            options={(Object.keys(LEVELS) as AutonomyLevelName[]).map((value) => ({
              value,
              label: LEVELS[value].label,
              description: (
                <>
                  <span className="block">{LEVELS[value].what}</span>
                  <span className="block">{LEVELS[value].example}</span>
                </>
              ),
            }))}
          />
          <AiMessage tone="info" title="Suggested: Assist" className="mt-3">
            It saves the most time while a person still sees everything that costs money or reaches
            many customers. Move to Autopilot once you have approved most of what AI asks for.
          </AiMessage>
        </Card>

        <Card>
          <CardHeader
            title="Budget changes without approval"
            description="How much the budget of a live ad may go up in one day before an Owner or Admin has to approve it. It counts for Editors, and for AI on Autopilot. Both limits apply together."
          />
          <div className="flex flex-col gap-5">
            <TextField
              {...text('percent')}
              label="Percent per day"
              inputMode="decimal"
              hint={`Of the budget at the start of the day. We suggest ${String(DEFAULT_PERCENT)}. With 0, every raise needs approval.`}
            />
            <TextField
              {...text('amount')}
              label={`Amount per day (${currency})`}
              inputMode="decimal"
              hint="New businesses start with ₹2,000. Leave it empty to go by the percentage alone."
            />
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Autopilot limits"
            description="What one action of AI may do without asking, on Autopilot only. Everything starts at zero, so AI asks until you raise a limit."
          />
          <div className="flex flex-col gap-5">
            <TextField
              {...text('spend')}
              label={`Most it may spend a month (${autopilotCurrency})`}
              inputMode="decimal"
              hint="0: nothing. Your monthly ad spend limit still applies on top."
            />
            <TextField
              {...text('people')}
              label="Most people it may reach"
              inputMode="numeric"
              hint="0: nobody. Only people who agreed to get messages are ever written to."
            />
            <Checkbox
              label="AI may change what is already live"
              description="Ads, automations and posts that are running. Off: it always asks first."
              checked={values.live}
              disabled={disabled}
              onChange={(live) => {
                set({ live });
              }}
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Approvals" />
          <TextField
            {...text('expiry')}
            label="A request expires after (hours)"
            inputMode="numeric"
            hint={`Leave it empty for the normal time, ${String(DEFAULT_EXPIRY_HOURS)} hours. After that nothing happens and it has to be asked again.`}
          />
        </Card>

        {canChange && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              disabled={!dirty || pending}
              onClick={() => {
                setValues(valuesOf(saved));
                setErrors({});
              }}
            >
              Discard changes
            </Button>
            <Button type="submit" variant="primary" disabled={!dirty || pending}>
              {pending ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        )}
      </form>

      <PolicyCard policy={saved.policy} level={values.level} />
      <p className="text-body text-fg-subtle">
        Every change here is written to the{' '}
        <Link
          href={`/b/${business.id}/activity` as Route}
          className="font-semibold text-brand underline"
        >
          activity log
        </Link>
        . An Owner can also{' '}
        <Link
          href={`/b/${business.id}/settings/ai` as Route}
          className="font-semibold text-brand underline"
        >
          pause AI completely
        </Link>
        .
      </p>

      <Modal
        open={asking}
        onOpenChange={setAsking}
        title="Turn on Autopilot?"
        description="AI will act by itself inside these limits, without asking first. You can go back at any time."
        footer={
          <>
            <Button
              data-autofocus
              onClick={() => {
                setAsking(false);
              }}
            >
              Not now
            </Button>
            <Button variant="primary" disabled={pending} onClick={() => void save()}>
              {pending ? 'Saving…' : 'Turn on Autopilot'}
            </Button>
          </>
        }
      >
        <ul className="flex list-disc flex-col gap-1 ps-5 text-body text-fg">
          {autopilotSummary(nextLimits, business.locale).map((line) => (
            <li key={line}>{line}</li>
          ))}
          <li>Websites, web addresses and connected accounts: never without a person.</li>
        </ul>
      </Modal>
    </div>
  );
}

/** The rules as the server applies them, at the level chosen above. The same for every business. */
function PolicyCard({ policy, level }: { policy: Autonomy['policy']; level: AutonomyLevelName }) {
  return (
    <Card>
      <CardHeader
        title={`Who may do what on ${LEVELS[level].label}`}
        description="The same rules for every business. An approval is given by an Owner or Admin."
      />
      <Table caption={`Who may do what on ${LEVELS[level].label}`} hideCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Action</TableHead>
            <TableHead>AI</TableHead>
            <TableHead>Editor</TableHead>
            <TableHead>Admin</TableHead>
            <TableHead>Owner</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {policy.map(({ actionType, label, group, rules }) => (
            <TableRow key={actionType}>
              <TableCell className="min-w-56">
                {label}
                <span className="block text-caption text-fg-subtle">{GROUPS[group]}</span>
              </TableCell>
              {(['ai', 'editor', 'admin', 'owner'] as const).map((actor) => (
                <TableCell key={actor}>{OUTCOMES[rules[level][actor]]}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
