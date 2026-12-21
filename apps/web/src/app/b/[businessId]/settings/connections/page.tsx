import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { ConnectionsPage } from './connections-page';

export const metadata: Metadata = { title: 'Connected accounts' };

export default async function BusinessConnectionsPage() {
  await auth.protect();
  return <ConnectionsPage />;
}
