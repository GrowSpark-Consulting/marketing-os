'use client';

import { UserButton } from '@clerk/nextjs';
import { createBusinessRequestSchema } from '@marketing-os/contracts';
import { useRouter } from 'next/navigation';
import { useRef, useState, type SubmitEvent } from 'react';
import {
  BUSINESS_DEFAULTS,
  BusinessFields,
  fieldErrors,
  type BusinessFormErrors,
  type BusinessFormValues,
} from '@/components/business/business-fields';
import { BusinessSwitcher } from '@/components/business/business-switcher';
import { AppShell } from '@/components/shell/app-shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { newIdempotencyKey, useApi, useApiData } from '@/lib/api/hooks';

/** Create a business (Frontend Plan, day 5): the signed-in user becomes its Owner. */
export function CreateBusinessForm() {
  const api = useApi();
  const router = useRouter();
  const toast = useToast();
  const me = useApiData('me', (signal) => api.getMe(signal));
  const [values, setValues] = useState<BusinessFormValues>({ name: '', ...BUSINESS_DEFAULTS });
  const [errors, setErrors] = useState<BusinessFormErrors>({});
  const [pending, setPending] = useState(false);
  // One key per filled-in form: a double click or a retry after a network error sends the same key.
  const idempotencyKey = useRef<string | null>(null);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const parsed = createBusinessRequestSchema.safeParse(values);
    if (!parsed.success) {
      const next = fieldErrors<keyof BusinessFormValues>(parsed.error.issues);
      if (next.name) next.name = 'Enter a business name (up to 100 characters).';
      setErrors(next);
      return;
    }
    setErrors({});
    setPending(true);
    idempotencyKey.current ??= newIdempotencyKey();
    try {
      const business = await api.createBusiness(parsed.data, idempotencyKey.current);
      toast.show({ title: `${business.name} is ready`, variant: 'success' });
      router.push(`/b/${business.id}`);
    } catch (error) {
      toast.show({
        title: 'The business was not created',
        description: describeError(error),
        variant: 'danger',
      });
      setPending(false);
    }
  }

  const businesses = me.state.status === 'success' ? me.state.data.businesses : [];

  return (
    <AppShell
      topBarEnd={
        <>
          {businesses.length > 0 && <BusinessSwitcher businesses={businesses} />}
          <UserButton />
        </>
      }
    >
      <div className="mx-auto max-w-2xl">
        <PageHeader
          title="Create a business"
          description="You will be its Owner. You can change these details later in Settings."
        />
        <Card>
          <form noValidate onSubmit={(event) => void onSubmit(event)}>
            <BusinessFields
              values={values}
              errors={errors}
              disabled={pending}
              onChange={(next) => {
                setValues(next);
                idempotencyKey.current = null;
              }}
            />
            <div className="mt-6 flex justify-end">
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? 'Creating…' : 'Create business'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </AppShell>
  );
}
