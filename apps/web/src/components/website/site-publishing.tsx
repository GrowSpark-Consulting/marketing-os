'use client';

/**
 * Publish, the publishing state and the version history of a site (Week 4 plan day 24; D33). The API decides who may: an
 * Owner or Admin sees a summary of exactly what goes live and confirms it; an Editor's request waits in the Approvals
 * inbox. A rollback publishes an earlier version again as a new one.
 */
import type { GoLiveSummary, Site, SiteVersion } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, Modal, useToast } from '@/components/ui';
import type { WebsiteEndpoints } from '@/lib/api/endpoints-website';
import { newIdempotencyKey } from '@/lib/api/hooks';
import { goLiveSummaryOf, isDraftChanged, websiteErrorText } from './website-errors';

type Props = {
  businessId: string;
  site: Site;
  draftVersion: number;
  canEdit: boolean;
  api: Pick<WebsiteEndpoints, 'publishSite' | 'listVersions' | 'rollbackSite'>;
  /** The site changed (publish state, live version): load it again. */
  onChanged: () => Promise<void>;
};

/** What to send again once the summary is confirmed. */
type Pending = { kind: 'publish' } | { kind: 'rollback'; versionId: string };

/** A sentence on where the site's publishing stands. */
export function publishingText(site: Site): string | null {
  switch (site.publishing.state) {
    case 'queued':
      return 'Publishing now. Visitors see the new version in a minute.';
    case 'waiting_approval':
      return 'Waiting for approval before it goes live.';
    case 'failed':
      return site.publishing.failureReason ?? 'The last publish did not work.';
    case 'idle':
      if (site.published === null) return 'Not published yet.';
      return site.published.draftChanged
        ? `Version ${String(site.published.number)} is live. You have changes that are not published.`
        : `Version ${String(site.published.number)} is live.`;
  }
}

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

export function SitePublishing({ businessId, site, draftVersion, canEdit, api, onChanged }: Props) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<{ summary: GoLiveSummary; pending: Pending } | null>(null);
  const [versions, setVersions] = useState<SiteVersion[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const loadVersions = useCallback(async () => {
    try {
      setVersions((await api.listVersions(businessId, site.id)).data);
    } catch {
      setVersions([]);
    }
  }, [api, businessId, site.id]);

  useEffect(() => {
    if (!showHistory) return;
    void (async () => {
      await loadVersions();
    })();
  }, [showHistory, loadVersions]);

  async function send(pending: Pending, confirmed: GoLiveSummary | null) {
    setBusy(true);
    const confirmation =
      confirmed === null ? {} : { confirm: true as const, summaryVersion: confirmed.version };
    try {
      const result =
        pending.kind === 'publish'
          ? await api.publishSite(
              businessId,
              site.id,
              { draftVersion, ...confirmation },
              newIdempotencyKey(),
            )
          : await api.rollbackSite(
              businessId,
              site.id,
              pending.versionId,
              confirmation,
              newIdempotencyKey(),
            );
      setSummary(null);
      toast.show(
        result.outcome === 'queued'
          ? { title: 'Publishing', description: 'Visitors see it in a minute.', variant: 'success' }
          : {
              title: 'Sent for approval',
              description: 'An Owner or Admin approves it in Approvals.',
              variant: 'info',
            },
      );
      await onChanged();
      if (showHistory) await loadVersions();
    } catch (error) {
      const next = goLiveSummaryOf(error);
      if (next !== null) {
        // Something changed since the summary was shown: show the new one.
        setSummary({ summary: next, pending });
      } else {
        setSummary(null);
        if (isDraftChanged(error)) await onChanged();
        toast.show({
          title: 'Not published',
          description: websiteErrorText(error),
          variant: 'danger',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const state = publishingText(site);
  const working =
    site.publishing.state === 'queued' || site.publishing.state === 'waiting_approval';

  return (
    <Card className="mb-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p role="status" className="text-body text-fg">
            {state}
          </p>
          {site.publishing.state === 'waiting_approval' && site.publishing.approvalId !== null ? (
            <Link
              href={`/b/${businessId}/approvals?approvalId=${site.publishing.approvalId}` as Route}
              className="text-caption text-brand underline"
            >
              Open the approval
            </Link>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="subtle"
            onClick={() => {
              setShowHistory((open) => !open);
            }}
          >
            {showHistory ? 'Hide versions' : 'Versions'}
          </Button>
          {canEdit ? (
            <Button
              variant="primary"
              disabled={busy || working}
              onClick={() => void send({ kind: 'publish' }, null)}
            >
              Publish
            </Button>
          ) : null}
        </div>
      </div>

      {showHistory ? (
        <div className="mt-4 space-y-2">
          {versions === null ? (
            <p className="text-caption text-fg-subtle">Loading versions…</p>
          ) : versions.length === 0 ? (
            <p className="text-caption text-fg-subtle">No version is published yet.</p>
          ) : (
            <ol className="space-y-2">
              {versions.map((version) => (
                <li key={version.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-body">
                    Version {version.number}
                    {version.kind === 'rollback' && version.rolledBackFrom !== null
                      ? ` (version ${String(version.rolledBackFrom)} again)`
                      : ''}{' '}
                    · {when(version.publishedAt)} ·{' '}
                    {version.pageCount === 1 ? '1 page' : `${String(version.pageCount)} pages`}{' '}
                    {version.live ? <Badge tone="success">Live</Badge> : null}
                  </span>
                  {canEdit && !version.live ? (
                    <Button
                      size="sm"
                      variant="subtle"
                      disabled={busy || working}
                      onClick={() => void send({ kind: 'rollback', versionId: version.id }, null)}
                      aria-label={`Go back to version ${String(version.number)}`}
                    >
                      Go back to this
                    </Button>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}

      <Modal
        open={summary !== null}
        onOpenChange={(open) => {
          if (!open) setSummary(null);
        }}
        title={
          summary?.summary.firstPublish === true
            ? 'Put your website live?'
            : 'Publish these changes?'
        }
        description="This is exactly what visitors will see."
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
              disabled={busy || summary === null}
              onClick={() => {
                if (summary !== null) void send(summary.pending, summary.summary);
              }}
            >
              Go live
            </Button>
          </>
        }
      >
        {summary === null ? null : (
          <div className="space-y-3">
            <p className="text-body">
              {summary.summary.snapshot.kind === 'draft'
                ? `The draft of ${summary.summary.siteName}`
                : `Version ${String(summary.summary.snapshot.version)} of ${summary.summary.siteName}`}
              {', '}
              {summary.summary.pageCount === 1
                ? '1 page'
                : `${String(summary.summary.pageCount)} pages`}
              :
            </p>
            <ul className="list-disc ps-5 text-body">
              {summary.summary.pages.slice(0, 10).map((page) => (
                <li key={page.path}>
                  {page.title} <span className="text-fg-subtle">({page.path})</span>
                </li>
              ))}
            </ul>
            {summary.summary.domains.length > 0 ? (
              <p className="text-body">
                Live at: {summary.summary.domains.map((d) => d.domain).join(', ')}
              </p>
            ) : null}
          </div>
        )}
      </Modal>
    </Card>
  );
}
