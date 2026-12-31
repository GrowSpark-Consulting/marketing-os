'use client';

/**
 * A site's own domains (Week 4 plan day 26; contracts modules/website/domains.ts): add one in the mode that fits the
 * business's current website (the scanned platform's modes come first), set the DNS records or the rewrite rule shown,
 * check, and put it live. Going live is the gateway's: an Owner or Admin confirms the summary, an Editor's request waits
 * in the Approvals inbox. Adding, changing and removing are for an Owner or Admin.
 */
import { useAuth } from '@clerk/nextjs';
import {
  DOMAIN_MODE_OPTIONS,
  hasPermission,
  type DomainMode,
  type GoLiveSummary,
  type SiteDomain,
  type SiteDomainList,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Modal,
  PageHeader,
  RadioGroup,
  Select,
  Skeleton,
  TextField,
  useToast,
} from '@/components/ui';
import { goLiveSummaryOf, websiteErrorText } from '@/components/website/website-errors';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { ApiRequestError } from '@/lib/api/errors';
import { newIdempotencyKey } from '@/lib/api/hooks';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | ({ status: 'ready' } & SiteDomainList);

/** What each mode means for the business, in a line under its name. */
export const MODE_DESCRIPTIONS: Readonly<Record<DomainMode, string>> = {
  full_site: 'Your domain shows this website. Best when you have no other website.',
  folder_proxy:
    'Your domain points to us. We show /blog and /offers and pass every other page to your current website.',
  folder_rewrite:
    'Your current website stays where it is. Your web developer adds a rule that sends /blog and /offers to us.',
  subdomain: 'An address like blog.yourdomain.com or go.yourdomain.com shows this website.',
};

/** The modes in the order to offer them: the recommended ones first. */
export function orderedModes(recommended: readonly DomainMode[]): DomainMode[] {
  const all = DOMAIN_MODE_OPTIONS.map((option) => option.value);
  return [...recommended, ...all.filter((mode) => !recommended.includes(mode))];
}

/** A sentence on where a domain stands. */
export function domainStatusText(domain: SiteDomain): string {
  switch (domain.live) {
    case 'live':
      return domain.pendingChange === null
        ? 'Live. Visitors see your website on this domain.'
        : 'Live. Your change goes live when you put it live again.';
    case 'waiting_approval':
      return 'Waiting for approval before it goes live.';
    case 'going_live':
      return 'Going live now.';
    case 'not_live':
      return domain.notReadyReason ?? 'Ready to go live.';
  }
}

const LIVE_BADGES: Readonly<
  Record<SiteDomain['live'], { tone: 'success' | 'warning' | 'neutral'; label: string }>
> = {
  live: { tone: 'success', label: 'Live' },
  waiting_approval: { tone: 'warning', label: 'Waiting for approval' },
  going_live: { tone: 'warning', label: 'Going live' },
  not_live: { tone: 'neutral', label: 'Not live' },
};

const fieldErrorOf = (error: unknown, field: string): string | null => {
  if (!(error instanceof ApiRequestError) || error.code !== 'VALIDATION_ERROR') return null;
  const issues = (error.details as { issues?: { path?: unknown[]; message?: string }[] } | null)
    ?.issues;
  const issue = issues?.find((i) => Array.isArray(i.path) && i.path[0] === field);
  return issue?.message ?? null;
};

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function SiteDomains({ siteId }: { siteId: string }) {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const toast = useToast();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const canManage = hasPermission(business.role, 'business.settings');

  const [state, setState] = useState<State>({ status: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [domainText, setDomainText] = useState('');
  const [mode, setMode] = useState<DomainMode | null>(null);
  const [originText, setOriginText] = useState('');
  const [errors, setErrors] = useState<{ domain?: string; originHost?: string; form?: string }>({});
  const [summary, setSummary] = useState<{ summary: GoLiveSummary; domain: SiteDomain } | null>(
    null,
  );
  const [removing, setRemoving] = useState<SiteDomain | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const list = await api.listDomains(business.id, siteId, signal);
        setState({ status: 'ready', ...list });
      } catch (error) {
        if (signal?.aborted === true) return;
        setState({ status: 'error', message: websiteErrorText(error) });
      }
    },
    [api, business.id, siteId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(controller.signal);
    })();
    return () => {
      controller.abort();
    };
  }, [load]);

  function replace(domain: SiteDomain) {
    setState((current) =>
      current.status === 'ready'
        ? { ...current, data: current.data.map((d) => (d.id === domain.id ? domain : d)) }
        : current,
    );
  }

  async function add() {
    if (mode === null) {
      setErrors({ form: 'Choose how your domain should work.' });
      return;
    }
    setBusy('add');
    setErrors({});
    try {
      await api.addDomain(
        business.id,
        siteId,
        {
          domain: domainText,
          mode,
          originHost: mode === 'folder_proxy' ? originText : null,
        },
        newIdempotencyKey(),
      );
      setAdding(false);
      setDomainText('');
      setOriginText('');
      toast.show({
        title: 'Domain added',
        description: 'Set the records shown at your domain provider, then check again.',
        variant: 'success',
      });
      await load();
    } catch (error) {
      const domainError = fieldErrorOf(error, 'domain');
      const originError = fieldErrorOf(error, 'originHost');
      setErrors({
        ...(domainError === null ? {} : { domain: domainError }),
        ...(originError === null ? {} : { originHost: originError }),
        // A field's own message is enough; anything else is said once under the form.
        ...(domainError === null && originError === null ? { form: websiteErrorText(error) } : {}),
      });
    } finally {
      setBusy(null);
    }
  }

  async function check(domain: SiteDomain) {
    setBusy(domain.id);
    try {
      const checked = await api.checkDomain(business.id, siteId, domain.id);
      replace(checked);
      toast.show(
        checked.notReadyReason === null
          ? { title: 'All set', description: `${checked.domain} can go live.`, variant: 'success' }
          : { title: 'Not ready yet', description: checked.notReadyReason, variant: 'info' },
      );
    } catch (error) {
      toast.show({ title: 'Not checked', description: websiteErrorText(error), variant: 'danger' });
    } finally {
      setBusy(null);
    }
  }

  async function goLive(domain: SiteDomain, confirmed: GoLiveSummary | null) {
    setBusy(domain.id);
    try {
      const result = await api.goLiveDomain(
        business.id,
        siteId,
        domain.id,
        confirmed === null ? {} : { confirm: true, summaryVersion: confirmed.version },
        newIdempotencyKey(),
      );
      setSummary(null);
      toast.show(
        result.outcome === 'queued'
          ? {
              title: 'Going live',
              description: `Visitors see your website on ${domain.domain} in a minute.`,
              variant: 'success',
            }
          : {
              title: 'Sent for approval',
              description: 'An Owner or Admin approves it in Approvals.',
              variant: 'info',
            },
      );
      await load();
    } catch (error) {
      const next = goLiveSummaryOf(error);
      if (next !== null) {
        setSummary({ summary: next, domain });
      } else {
        setSummary(null);
        toast.show({ title: 'Not live', description: websiteErrorText(error), variant: 'danger' });
      }
    } finally {
      setBusy(null);
    }
  }

  async function remove(domain: SiteDomain) {
    setBusy(domain.id);
    try {
      await api.deleteDomain(business.id, siteId, domain.id);
      setRemoving(null);
      toast.show({ title: 'Domain removed', variant: 'success' });
      await load();
    } catch (error) {
      toast.show({
        title: 'Not removed',
        description: websiteErrorText(error),
        variant: 'danger',
      });
    } finally {
      setBusy(null);
    }
  }

  const back = `/b/${business.id}/website/${siteId}` as Route;

  if (state.status === 'loading') {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState
        title="The domains could not be loaded"
        description={state.message}
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  }

  const modes = orderedModes(state.recommendedModes);

  return (
    <div>
      <PageHeader
        title="Domains"
        description="Show your website on your own domain, with a free security certificate."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={back} className="text-body text-brand underline">
              Back to the pages
            </Link>
            {canManage ? (
              <Button
                variant="primary"
                onClick={() => {
                  setMode(modes[0] ?? null);
                  setErrors({});
                  setAdding(true);
                }}
              >
                Add a domain
              </Button>
            ) : null}
          </div>
        }
      />

      {state.data.length === 0 ? (
        <EmptyState
          title="No domain yet"
          description="Your website already works on its free address. Add your own domain when you are ready."
        />
      ) : (
        <ul className="space-y-4">
          {state.data.map((domain) => (
            <li key={domain.id}>
              <DomainCard
                domain={domain}
                businessId={business.id}
                busy={busy === domain.id}
                canEdit={canEdit}
                canManage={canManage}
                onCheck={() => void check(domain)}
                onGoLive={() => void goLive(domain, null)}
                onRemove={() => {
                  setRemoving(domain);
                }}
                onCopied={(ok) => {
                  toast.show(
                    ok
                      ? { title: 'Copied', variant: 'success' }
                      : {
                          title: 'Copy did not work',
                          description: 'Select the text and copy it.',
                          variant: 'danger',
                        },
                  );
                }}
              />
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={adding}
        onOpenChange={(open) => {
          if (!open) setAdding(false);
        }}
        title="Add a domain"
        description="We show you exactly what to set at your domain provider next."
        footer={
          <>
            <Button
              onClick={() => {
                setAdding(false);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" disabled={busy === 'add'} onClick={() => void add()}>
              Add domain
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextField
            label="Domain"
            placeholder="www.yourbusiness.com"
            value={domainText}
            error={errors.domain}
            onChange={(event) => {
              setDomainText(event.target.value);
            }}
            autoComplete="off"
            spellCheck={false}
          />
          <RadioGroup
            legend="How should it work?"
            value={mode}
            onChange={setMode}
            options={modes.map((value, index) => ({
              value,
              label:
                index === 0 && state.recommendedModes.length > 0
                  ? `${DOMAIN_MODE_OPTIONS.find((o) => o.value === value)?.label ?? value} (suggested for your website)`
                  : (DOMAIN_MODE_OPTIONS.find((o) => o.value === value)?.label ?? value),
              description: MODE_DESCRIPTIONS[value],
            }))}
          />
          {mode === 'folder_proxy' ? (
            <TextField
              label="Address of your current website's server"
              hint="Ask your web host for it, for example origin.yourbusiness.com."
              placeholder="origin.yourbusiness.com"
              value={originText}
              error={errors.originHost}
              onChange={(event) => {
                setOriginText(event.target.value);
              }}
              autoComplete="off"
              spellCheck={false}
            />
          ) : null}
          {errors.form !== undefined ? (
            <p role="alert" className="text-caption text-danger-fg">
              {errors.form}
            </p>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={summary !== null}
        onOpenChange={(open) => {
          if (!open) setSummary(null);
        }}
        title={summary === null ? '' : `Put ${summary.domain.domain} live?`}
        description="Visitors of this domain see this version of your website from then on."
        footer={
          <>
            <Button
              onClick={() => {
                setSummary(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={summary === null || busy !== null}
              onClick={() => {
                if (summary !== null) void goLive(summary.domain, summary.summary);
              }}
            >
              Go live
            </Button>
          </>
        }
      >
        {summary === null ? null : (
          <div className="space-y-2 text-body">
            <p>
              {summary.summary.snapshot.kind === 'published_version'
                ? `Version ${String(summary.summary.snapshot.version)} of ${summary.summary.siteName}`
                : summary.summary.siteName}
              ,{' '}
              {summary.summary.pageCount === 1
                ? '1 page'
                : `${String(summary.summary.pageCount)} pages`}
              .
            </p>
            {summary.summary.domains.map((d) => (
              <p key={d.domain}>
                {d.domain}: {d.modeLabel}
                {d.originAddress === null ? '' : `, other pages from ${d.originAddress}`}
              </p>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing === null ? '' : `Remove ${removing.domain}?`}
        description={
          removing?.live === 'live'
            ? 'Visitors no longer see your website on this domain from now on.'
            : 'You can add it again later.'
        }
        footer={
          <>
            <Button
              onClick={() => {
                setRemoving(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={removing === null || busy !== null}
              onClick={() => {
                if (removing !== null) void remove(removing);
              }}
            >
              Remove
            </Button>
          </>
        }
      />
    </div>
  );
}

function DomainCard({
  domain,
  businessId,
  busy,
  canEdit,
  canManage,
  onCheck,
  onGoLive,
  onRemove,
  onCopied,
}: {
  domain: SiteDomain;
  businessId: string;
  busy: boolean;
  canEdit: boolean;
  canManage: boolean;
  onCheck: () => void;
  onGoLive: () => void;
  onRemove: () => void;
  onCopied: (ok: boolean) => void;
}) {
  const [rule, setRule] = useState(domain.rewriteRules[0]?.target ?? '');
  const shownRule = domain.rewriteRules.find((r) => r.target === rule) ?? domain.rewriteRules[0];
  const badge = LIVE_BADGES[domain.live];
  const readyToGoLive =
    domain.notReadyReason === null &&
    (domain.live === 'not_live' || (domain.live === 'live' && domain.pendingChange !== null));

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-body font-semibold text-fg break-all">{domain.domain}</h2>
          <p className="text-caption text-fg-subtle">{domain.modeLabel}</p>
          {domain.originHost !== null ? (
            <p className="text-caption text-fg-subtle">Other pages come from {domain.originHost}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge tone={badge.tone}>{badge.label}</Badge>
          <Badge
            tone={
              domain.verification === 'verified'
                ? 'success'
                : domain.verification === 'failed'
                  ? 'danger'
                  : 'neutral'
            }
          >
            {domain.verification === 'verified'
              ? 'Set up'
              : domain.verification === 'failed'
                ? 'Problem'
                : 'Waiting for set-up'}
          </Badge>
          <Badge tone={domain.ssl === 'issued' ? 'success' : 'neutral'}>
            {domain.ssl === 'issued' ? 'Secure (https)' : 'Certificate pending'}
          </Badge>
        </div>
      </div>

      <p role="status" className="mt-3 text-body text-fg">
        {domainStatusText(domain)}
      </p>
      {domain.live === 'waiting_approval' && domain.approvalId !== null ? (
        <Link
          href={`/b/${businessId}/approvals?approvalId=${domain.approvalId}` as Route}
          className="text-caption text-brand underline"
        >
          Open the approval
        </Link>
      ) : null}
      {domain.pendingChange !== null ? (
        <p className="mt-1 text-caption text-fg-subtle">
          Waiting change:{' '}
          {DOMAIN_MODE_OPTIONS.find((o) => o.value === domain.pendingChange?.mode)?.label}
        </p>
      ) : null}

      {domain.dnsRecords.length > 0 ? (
        <div className="mt-4">
          <h3 className="mb-2 text-caption font-semibold text-fg">
            DNS records to set at your domain provider
          </h3>
          <ul className="space-y-2">
            {domain.dnsRecords.map((record) => (
              <li
                key={`${record.type} ${record.name} ${record.value}`}
                className="flex flex-wrap items-center gap-2 rounded-md bg-surface-subtle p-2 text-caption"
              >
                <span className="font-semibold">{record.type}</span>
                <span>Name: {record.name}</span>
                <code className="break-all">{record.value}</code>
                <Badge tone={record.status === 'ok' ? 'success' : 'warning'}>
                  {record.status === 'ok'
                    ? 'Found'
                    : record.status === 'wrong'
                      ? 'Different value'
                      : 'Not found yet'}
                </Badge>
                <Button
                  size="sm"
                  variant="subtle"
                  aria-label={`Copy the ${record.type} value`}
                  onClick={() => void copy(record.value).then(onCopied)}
                >
                  Copy
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {shownRule !== undefined ? (
        <div className="mt-4 space-y-2">
          <h3 className="text-caption font-semibold text-fg">
            Rewrite rule for your web developer
          </h3>
          <Select
            label="Your server"
            value={shownRule.target}
            onChange={(event) => {
              setRule(event.target.value);
            }}
          >
            {domain.rewriteRules.map((r) => (
              <option key={r.target} value={r.target}>
                {r.label}
              </option>
            ))}
          </Select>
          <pre className="overflow-x-auto rounded-md bg-surface-subtle p-3 text-caption">
            <code>{shownRule.text}</code>
          </pre>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => void copy(shownRule.text).then(onCopied)}
          >
            Copy the rule
          </Button>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {canEdit ? (
          <Button size="sm" disabled={busy} onClick={onCheck}>
            Check now
          </Button>
        ) : null}
        {canEdit && readyToGoLive ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={onGoLive}>
            {domain.live === 'live' ? 'Put the change live' : 'Go live'}
          </Button>
        ) : null}
        {canManage ? (
          <Button size="sm" variant="danger" disabled={busy} onClick={onRemove}>
            Remove
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
