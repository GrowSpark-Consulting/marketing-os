'use client';

/**
 * A site's pages and its menu (Week 4 plan day 23): add, copy, hide and delete pages, and choose which pages are in the
 * menu and in which order. Every change sends the site's draft version; when somebody else saved since, the list is
 * loaded again.
 */
import { useAuth } from '@clerk/nextjs';
import {
  SITE_LIMITS,
  hasPermission,
  pagePathProblem,
  type PageKind,
  type PageSummary,
  type Site,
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
  Select,
  Skeleton,
  TextField,
  useToast,
} from '@/components/ui';
import { slugForPath } from '@/components/website/page-path';
import { SiteGenerationPanel } from '@/components/website/site-generation';
import { SitePublishing } from '@/components/website/site-publishing';
import { isDraftChanged, websiteErrorText } from '@/components/website/website-errors';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { newIdempotencyKey } from '@/lib/api/hooks';

type Loaded = { site: Site; pages: PageSummary[]; draftVersion: number };
type State =
  { status: 'loading' } | { status: 'error'; message: string } | ({ status: 'ready' } & Loaded);

type PageForm = { mode: 'new' } | { mode: 'copy'; from: PageSummary };

const KIND_LABELS: Record<PageKind, string> = {
  page: 'Page',
  landing: 'Landing page',
  campaign: 'Campaign page',
};

/** The menu: pages with a place, in order. */
export function menuOf(pages: readonly PageSummary[]): PageSummary[] {
  return pages
    .filter((page) => page.menuOrder !== null)
    .sort((a, b) => (a.menuOrder ?? 0) - (b.menuOrder ?? 0));
}

export function SitePages({ siteId }: { siteId: string }) {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const toast = useToast();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const base = `/b/${business.id}/website/${siteId}`;

  const [state, setState] = useState<State>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<PageForm | null>(null);
  const [title, setTitle] = useState('');
  const [path, setPath] = useState('');
  const [kind, setKind] = useState<PageKind>('page');
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PageSummary | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [site, list] = await Promise.all([
          api.getSite(business.id, siteId, signal),
          api.listPages(business.id, siteId, signal),
        ]);
        setState({ status: 'ready', site, pages: list.data, draftVersion: list.siteDraftVersion });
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

  if (state.status === 'loading') {
    return (
      <div className="space-y-3" aria-label="Loading pages">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState
        title="This site didn't load"
        description={state.message}
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  }

  const { site, pages, draftVersion } = state;
  const menu = menuOf(pages);

  /** Runs one change; reloads the list after it, or when somebody else saved first. */
  async function change(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      await load();
      toast.show({ title: done, variant: 'success' });
      return true;
    } catch (error) {
      if (isDraftChanged(error)) {
        await load();
        toast.show({
          title: 'Somebody else changed this site',
          description: 'The list is up to date now. Make your change again.',
          variant: 'warning',
        });
      } else {
        toast.show({ title: 'Not saved', description: websiteErrorText(error), variant: 'danger' });
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  const setMenu = (ids: string[]) =>
    void change(
      () => api.updateNavigation(business.id, siteId, { draftVersion, pageIds: ids }),
      'Menu saved',
    );

  const moveInMenu = (index: number, by: -1 | 1) => {
    const ids = menu.map((p) => p.id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + by, 0, moved);
    setMenu(ids);
  };

  function openForm(next: PageForm) {
    setForm(next);
    setFormProblem(null);
    if (next.mode === 'copy') {
      setTitle(`${next.from.title} (copy)`);
      setPath(`${next.from.path === '/' ? '/home' : next.from.path}-copy`);
      setKind(next.from.kind);
    } else {
      setTitle('');
      setPath('');
      setKind('page');
    }
  }

  async function submitForm() {
    if (form === null) return;
    const problem = pagePathProblem(path, kind);
    if (problem !== null) {
      setFormProblem(problem);
      return;
    }
    const saved = await change(
      () =>
        form.mode === 'copy'
          ? api.duplicatePage(
              business.id,
              siteId,
              form.from.id,
              { draftVersion, title: title.trim(), path },
              newIdempotencyKey(),
            )
          : api.createPage(
              business.id,
              siteId,
              { draftVersion, title: title.trim(), path, kind },
              newIdempotencyKey(),
            ),
      form.mode === 'copy' ? 'Page copied' : 'Page added',
    );
    if (saved) setForm(null);
  }

  const atPageLimit = pages.length >= SITE_LIMITS.pagesPerSite;

  return (
    <div>
      <PageHeader
        title={site.name}
        description={site.freeAddress}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link href={`${base}/domains` as Route} className="text-body text-brand underline">
              Domains
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                disabled={busy || atPageLimit}
                onClick={() => {
                  openForm({ mode: 'new' });
                }}
              >
                Add a page
              </Button>
            ) : null}
          </div>
        }
      />

      <SitePublishing
        businessId={business.id}
        site={site}
        draftVersion={draftVersion}
        canEdit={canEdit}
        api={api}
        onChanged={() => load()}
      />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <SiteGenerationPanel
          businessId={business.id}
          siteId={siteId}
          draftVersion={draftVersion}
          locale={business.locale}
          canEdit={canEdit}
          api={api}
          onGenerated={() => load()}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <section aria-labelledby="pages-heading" className="space-y-3">
          <h2 id="pages-heading" className="text-body font-semibold text-fg">
            Pages
          </h2>
          <ul className="space-y-2">
            {pages.map((page) => (
              <li key={page.id}>
                <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <Link
                      href={`${base}/pages/${page.id}` as Route}
                      className="text-body font-semibold text-fg hover:underline"
                    >
                      {page.title}
                    </Link>{' '}
                    {page.hidden ? <Badge tone="neutral">Hidden</Badge> : null}
                    {page.kind === 'page' ? null : (
                      <Badge tone="brand">{KIND_LABELS[page.kind]}</Badge>
                    )}
                    <p className="text-caption text-fg-subtle">
                      {page.path} ·{' '}
                      {page.sectionCount === 1
                        ? '1 section'
                        : `${String(page.sectionCount)} sections`}
                    </p>
                  </div>
                  {canEdit ? (
                    <div className="flex flex-wrap gap-2">
                      {page.menuOrder === null ? (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy || menu.length >= 12}
                          onClick={() => {
                            setMenu([...menu.map((p) => p.id), page.id]);
                          }}
                        >
                          Add to menu
                        </Button>
                      ) : null}
                      {page.path === '/' ? null : (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy}
                          onClick={() =>
                            void change(
                              () =>
                                api.updatePage(business.id, siteId, page.id, {
                                  draftVersion,
                                  hidden: !page.hidden,
                                }),
                              page.hidden ? 'Page shown' : 'Page hidden',
                            )
                          }
                        >
                          {page.hidden ? 'Show' : 'Hide'}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy || atPageLimit}
                        onClick={() => {
                          openForm({ mode: 'copy', from: page });
                        }}
                      >
                        Copy
                      </Button>
                      {page.path === '/' ? null : (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => {
                            setDeleting(page);
                          }}
                        >
                          Delete
                        </Button>
                      )}
                    </div>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="menu-heading" className="space-y-3">
          <h2 id="menu-heading" className="text-body font-semibold text-fg">
            Menu
          </h2>
          {menu.length === 0 ? (
            <p className="text-body text-fg-subtle">No pages in the menu yet.</p>
          ) : (
            <ol className="space-y-2">
              {menu.map((page, index) => (
                <li key={page.id}>
                  <Card className="flex items-center justify-between gap-2 p-3">
                    <span className="truncate text-body">{page.title}</span>
                    {canEdit ? (
                      <span className="flex gap-1">
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy || index === 0}
                          onClick={() => {
                            moveInMenu(index, -1);
                          }}
                          aria-label={`Move ${page.title} up`}
                        >
                          Up
                        </Button>
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy || index === menu.length - 1}
                          onClick={() => {
                            moveInMenu(index, 1);
                          }}
                          aria-label={`Move ${page.title} down`}
                        >
                          Down
                        </Button>
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy}
                          onClick={() => {
                            setMenu(menu.filter((p) => p.id !== page.id).map((p) => p.id));
                          }}
                          aria-label={`Take ${page.title} out of the menu`}
                        >
                          Remove
                        </Button>
                      </span>
                    ) : null}
                  </Card>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <Modal
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) setForm(null);
        }}
        title={form?.mode === 'copy' ? 'Copy page' : 'Add a page'}
        footer={
          <>
            <Button
              onClick={() => {
                setForm(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || title.trim() === '' || path === ''}
              onClick={() => void submitForm()}
            >
              {form?.mode === 'copy' ? 'Copy page' : 'Add page'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <TextField
            label="Title"
            value={title}
            maxLength={80}
            onChange={(e) => {
              const next = e.target.value;
              if (form?.mode === 'new' && (path === '' || path === slugForPath(title)))
                setPath(slugForPath(next));
              setTitle(next);
            }}
          />
          <TextField
            label="Address"
            value={path}
            hint="Starts with /, for example /about. Lower case letters, digits and hyphens."
            onChange={(e) => {
              setPath(e.target.value.trim().toLowerCase());
              setFormProblem(null);
            }}
            {...(formProblem === null ? {} : { error: formProblem })}
          />
          {form?.mode === 'new' ? (
            <Select
              label="Kind"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as PageKind);
              }}
            >
              {(Object.keys(KIND_LABELS) as PageKind[]).map((value) => (
                <option key={value} value={value}>
                  {KIND_LABELS[value]}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete ${deleting?.title ?? 'this page'}?`}
        description="It leaves the draft and the menu. The live site changes only when you publish."
        footer={
          <>
            <Button
              onClick={() => {
                setDeleting(null);
              }}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                if (deleting === null) return;
                void change(
                  () => api.deletePage(business.id, siteId, deleting.id, draftVersion),
                  'Page deleted',
                ).then(() => {
                  setDeleting(null);
                });
              }}
            >
              Delete page
            </Button>
          </>
        }
      />
    </div>
  );
}
