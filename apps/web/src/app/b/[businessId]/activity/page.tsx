import { auth } from '@clerk/nextjs/server';
import { ActivityPage } from './activity-page';

export default async function BusinessActivityPage() {
  await auth.protect();
  return <ActivityPage />;
}
