import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { LeadsPage } from './leads-page';

export const metadata: Metadata = { title: 'Leads' };

/** `?leadId=` opens that lead: the "new lead" notification links here when there is no contact. */
export default async function BusinessLeadsPage({
  searchParams,
}: PageProps<'/b/[businessId]/leads'>) {
  await auth.protect();
  const { leadId } = await searchParams;
  return <LeadsPage initialLeadId={typeof leadId === 'string' ? leadId : null} />;
}
