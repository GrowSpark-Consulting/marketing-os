import { auth } from '@clerk/nextjs/server';
import { ApprovalsPage } from './approvals-page';

export default async function BusinessApprovalsPage() {
  await auth.protect();
  return <ApprovalsPage />;
}
