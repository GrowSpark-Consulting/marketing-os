'use client';

/** The business's sites (Week 4 plan day 23): open one, or make a new one. */
import { useAuth } from '@clerk/nextjs';
import { SITE_LIMITS, hasPermission, type Site, type SiteKind } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  TextField,
} from '@/components/ui';
import { websiteErrorText } from '@/components/website/website-errors';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { newIdempotencyKey } from '@/lib/api/hooks';

type State =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; sites: Site[] };

function siteState(site: Site): { label: string; tone: 'neutral' | 'success' | 'warning' } {
  if (site.published === null) return { label: 'Not published', tone: 'neutral' };
  if (site.published.draftChanged)
    return { label: 'Live, with unpublished changes', tone: 'warning' };
  return { label: 'Live', tone: 'success' };
}

export function WebsiteHome() {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const router = useRouter();
  const canEdit = hasPermission(business.role, 'drafts.write');

  const [state, setState] = useState<State>({ status: 'loading' });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SiteKind>('website');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const list = await api.listSites(business.id, signal);
        setState({ status: 'ready', sites: list.data });
      } catch (error) {
        if (signal?.aborted === true) return;
        setState({ status: 'error', message: websiteErrorText(error) });
      }
    },
    [api, business.id],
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

  async function create() {
    setBusy(true);
    setProblem(null);
    try {
      const site = await api.createSite(
        business.id,
        { name: name.trim(), kind },
        newIdempotencyKey(),
      );
      router.push(`/b/${business.id}/website/${site.id}` as Route);
    } catch (error) {
      setProblem(websiteErrorText(error));
      setBusy(false);
    }
  }

  const sites = state.status === 'ready' ? state.sites : [];
  const atLimit = sites.length >= SITE_LIMITS.sitesPerBusiness;

  return (
    <div>
      <PageHeader
        title="Website"
        description="Your sites and landing pages. Changes stay in a draft until you publish."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={`/b/${business.id}/website/forms` as Route}
              className="text-sm text-brand-fg underline"
            >
              Forms
            </Link>
            {canEdit && state.status === 'ready' && sites.length > 0 ? (
            <Button
              variant="primary"
              disabled={atLimit}
              title={
                atLimit
                  ? `A business can have ${String(SITE_LIMITS.sitesPerBusiness)} sites.`
                  : undefined
              }
              onClick={() => {
                setName('');
                setKind('website');
                setProblem(null);
                setCreating(true);
              }}
            >
              New site
            </Button>
          ) : null}
          </div>
        }
      />

      <div className="space-y-6">
        {state.status === 'loading' ? (
          <div className="space-y-3" aria-label="Loading sites">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : state.status === 'error' ? (
          <EmptyState
            title="Your sites didn't load"
            description={state.message}
            action={<Button onClick={() => void load()}>Try again</Button>}
          />
        ) : sites.length === 0 ? (
          <EmptyState
            title="No website yet"
            description="Make a site with a home page, then add sections to it."
            action={
              canEdit ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setCreating(true);
                  }}
                >
                  Make a website
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {sites.map((site) => {
              const shown = siteState(site);
              return (
                <li key={site.id}>
                  <Card className="h-full p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          href={`/b/${business.id}/website/${site.id}` as Route}
                          className="text-body font-semibold text-fg hover:underline"
                        >
                          {site.name}
                        </Link>
                        <p className="truncate text-caption text-fg-subtle">{site.freeAddress}</p>
                      </div>
                      <Badge tone={shown.tone}>{shown.label}</Badge>
                    </div>
                    <p className="mt-3 text-caption text-fg-subtle">
                      {site.kind === 'landing' ? 'Landing page site' : 'Website'} ·{' '}
                      {site.pageCount === 1 ? '1 page' : `${String(site.pageCount)} pages`}
                    </p>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Modal
        open={creating}
        onOpenChange={(open) => {
          if (!open) setCreating(false);
        }}
        title="New site"
        description="It starts with an empty home page, your brand colours and your WhatsApp number."
        footer={
          <>
            <Button
              onClick={() => {
                setCreating(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || name.trim() === ''}
              onClick={() => void create()}
            >
              Make site
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextField
            label="Name"
            value={name}
            maxLength={SITE_LIMITS.nameMax}
            onChange={(e) => {
              setName(e.target.value);
            }}
            {...(problem === null ? {} : { error: problem })}
          />
          <Select
            label="Kind"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as SiteKind);
            }}
          >
            <option value="website">Website</option>
            <option value="landing">Landing page site</option>
          </Select>
        </div>
      </Modal>
    </div>
  );
}
