import { auth } from '@clerk/nextjs/server';
import { ApprovalsPage } from './approvals-page';

/** `?approvalId=`: the item a notification or a campaign leads to. */
export default async function BusinessApprovalsPage({
  searchParams,
}: PageProps<'/b/[businessId]/approvals'>) {
  await auth.protect();
  const { approvalId } = await searchParams;
  return <ApprovalsPage approvalId={typeof approvalId === 'string' ? approvalId : null} />;
}
