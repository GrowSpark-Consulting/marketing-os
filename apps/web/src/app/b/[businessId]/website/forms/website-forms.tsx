'use client';

/**
 * The business's website forms (Week 4 plan day 27; contracts modules/website/forms.ts). A form is shown by a contact form
 * section; its answers become contacts. "New form" makes a starter form (name and phone) and opens it to change.
 */
import { useAuth } from '@clerk/nextjs';
import { FORM_LIMITS, hasPermission, type CreateFormRequest, type Form } from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { websiteErrorText } from '@/components/website/website-errors';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { newIdempotencyKey } from '@/lib/api/hooks';

type State =
  { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; forms: Form[] };

/** What "New form" makes: the two questions most enquiries need. */
export const STARTER_FORM: CreateFormRequest = {
  name: 'Contact us',
  fields: [
    { id: 'name', label: 'Your name', type: 'text', required: true, contactField: 'name' },
    { id: 'phone', label: 'Phone number', type: 'phone', required: true, contactField: 'phone' },
  ],
  successMessage: 'Thank you. We will get back to you soon.',
};

export function WebsiteForms() {
  const { getToken } = useAuth();
  const api = useMemo(() => createWebsiteEndpoints(() => getToken()), [getToken]);
  const { business } = useBusiness();
  const router = useRouter();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const [state, setState] = useState<State>({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const list = await api.listForms(business.id, signal);
        setState({ status: 'ready', forms: list.data });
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
      const form = await api.createForm(business.id, STARTER_FORM, newIdempotencyKey());
      router.push(`/b/${business.id}/website/forms/${form.id}` as Route);
    } catch (error) {
      setProblem(websiteErrorText(error));
      setBusy(false);
    }
  }

  const forms = state.status === 'ready' ? state.forms : [];
  const atLimit = forms.length >= FORM_LIMITS.formsPerBusiness;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Forms"
        description="Forms on your website. Each answer becomes a contact, with the consent the visitor gave."
        actions={
          <div className="flex gap-2">
            <Link href={`/b/${business.id}/website` as Route} className="text-sm text-brand-fg underline">
              Back to website
            </Link>
            {canEdit && state.status === 'ready' ? (
              <Button variant="primary" disabled={busy || atLimit} onClick={() => void create()}>
                New form
              </Button>
            ) : null}
          </div>
        }
      />
      {problem === null ? null : (
        <p role="alert" className="text-sm text-danger-fg">
          {problem}
        </p>
      )}
      {state.status === 'loading' ? <Skeleton className="h-24" /> : null}
      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-danger-fg">
          {state.message}
        </p>
      ) : null}
      {state.status === 'ready' && forms.length === 0 ? (
        <EmptyState
          title="No forms yet"
          description="Make a form, then add a contact form section to a page to show it."
          action={
            canEdit ? (
              <Button variant="primary" disabled={busy} onClick={() => void create()}>
                New form
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <ul className="space-y-3">
        {forms.map((form) => (
          <li key={form.id}>
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <Link
                    href={`/b/${business.id}/website/forms/${form.id}` as Route}
                    className="font-medium text-fg underline"
                  >
                    {form.name}
                  </Link>
                  <p className="text-sm text-fg-muted">
                    {form.fields.length === 1 ? '1 question' : `${String(form.fields.length)} questions`}
                    {' · '}
                    {form.submissionCount === 1
                      ? '1 submission'
                      : `${String(form.submissionCount)} submissions`}
                  </p>
                </div>
                {form.usedOn.length === 0 ? (
                  <Badge tone="neutral">Not on a page</Badge>
                ) : (
                  <Badge tone="success">
                    {form.usedOn.length === 1 ? 'On 1 page' : `On ${String(form.usedOn.length)} pages`}
                  </Badge>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
