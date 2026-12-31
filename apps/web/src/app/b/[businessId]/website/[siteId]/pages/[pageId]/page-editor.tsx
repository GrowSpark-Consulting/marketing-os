'use client';

/** One page of a site: its title and its sections (Week 4 plan day 23). */
import { useAuth } from '@clerk/nextjs';
import { hasPermission, type Page, type SectionTemplate } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Button, EmptyState, PageHeader, Skeleton, TextField, useToast } from '@/components/ui';
import type { FormOption, MediaOption } from '@/components/website/section-fields';
import { SectionEditor } from '@/components/website/section-editor';
import { isDraftChanged, websiteErrorText } from '@/components/website/website-errors';
import { createMediaEndpoints } from '@/lib/api/endpoints-media';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';

type State =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; page: Page };

export function PageEditor({ siteId, pageId }: { siteId: string; pageId: string }) {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const media = useMemo(() => createMediaEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const toast = useToast();
  const canEdit = hasPermission(business.role, 'drafts.write');

  const [state, setState] = useState<State>({ status: 'loading' });
  const [templates, setTemplates] = useState<SectionTemplate[]>([]);
  const [images, setImages] = useState<MediaOption[]>([]);
  const [forms, setForms] = useState<FormOption[]>([]);
  const [title, setTitle] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const page = await api.getPage(business.id, siteId, pageId, signal);
        setState({ status: 'ready', page });
        setTitle(page.title);
      } catch (error) {
        if (signal?.aborted === true) return;
        setState({ status: 'error', message: websiteErrorText(error) });
      }
    },
    [api, business.id, siteId, pageId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(controller.signal);
    })();
    // Templates and pictures only fill the choices; the page works without them.
    api
      .listTemplates(business.id)
      .then((list) => {
        setTemplates(list.data);
      })
      .catch(() => {
        setTemplates([]);
      });
    media
      .list(business.id, { kind: 'image', limit: 100 }, controller.signal)
      .then((list) => {
        setImages(
          list.data
            .filter((item) => item.status === 'ready')
            .map((item) => ({ id: item.id, label: item.fileName })),
        );
      })
      .catch(() => {
        setImages([]);
      });
    // Day 27: the business's forms, for contact form sections.
    api
      .listForms(business.id, controller.signal)
      .then((list) => {
        setForms(list.data.map((form) => ({ id: form.id, label: form.name })));
      })
      .catch(() => {
        setForms([]);
      });
    return () => {
      controller.abort();
    };
  }, [load, api, media, business.id]);

  const back = `/b/${business.id}/website/${siteId}` as Route;

  if (state.status === 'loading') {
    return (
      <div className="space-y-3" aria-label="Loading page">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <EmptyState
        title="This page didn't load"
        description={state.message}
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  }

  const { page } = state;

  async function saveTitle() {
    setSavingTitle(true);
    try {
      const next = await api.updatePage(business.id, siteId, page.id, {
        draftVersion: page.siteDraftVersion,
        title: title.trim(),
      });
      setState({ status: 'ready', page: next });
      toast.show({ title: 'Title saved', variant: 'success' });
    } catch (error) {
      if (isDraftChanged(error)) await load();
      toast.show({ title: 'Not saved', description: websiteErrorText(error), variant: 'danger' });
    } finally {
      setSavingTitle(false);
    }
  }

  return (
    <div>
      <p className="mb-2 text-caption">
        <Link href={back} className="text-brand underline">
          All pages
        </Link>
      </p>
      <PageHeader
        title={page.title}
        description={`${page.path}${page.hidden ? ' · Hidden' : ''}`}
      />

      {canEdit ? (
        <div className="mb-6 flex flex-wrap items-end gap-2">
          <TextField
            label="Page title"
            value={title}
            maxLength={80}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
          <Button
            disabled={savingTitle || title.trim() === '' || title.trim() === page.title}
            onClick={() => void saveTitle()}
          >
            Save title
          </Button>
        </div>
      ) : null}

      <SectionEditor
        businessId={business.id}
        page={page}
        onPage={(next) => {
          setState({ status: 'ready', page: next });
        }}
        reload={() => load()}
        api={api}
        templates={templates}
        images={images}
        forms={forms}
        canEdit={canEdit}
      />
    </div>
  );
}
