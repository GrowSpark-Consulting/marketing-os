'use client';

import { hasPermission } from '@marketing-os/contracts';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { AdsNav } from '@/components/ads/ads-nav';
import { useBusiness } from '@/components/business/business-context';
import { PageError } from '@/components/business/page-states';
import { LeadFormCreator } from '@/components/leads';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';

export function NewLeadFormPage() {
  const { business } = useBusiness();
  const router = useRouter();
  const toast = useToast();
  const list = `/b/${business.id}/ads/lead-forms` as Route;
  return (
    <>
      <AdsNav businessId={business.id} />
      <PageHeader title="New lead form" />
      {hasPermission(business.role, 'drafts.write') ? (
        <LeadFormCreator
          businessId={business.id}
          onCreated={(form) => {
            toast.show({ title: `“${form.name}” is on Facebook`, variant: 'success' });
            router.push(list);
          }}
          onCancel={() => {
            router.push(list);
          }}
        />
      ) : (
        <PageError message="Your role can look at lead forms, but not make them. Ask an Owner, Admin or Editor." />
      )}
    </>
  );
}
