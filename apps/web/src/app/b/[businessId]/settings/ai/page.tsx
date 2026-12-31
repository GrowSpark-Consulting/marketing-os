import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { AiPausePage } from './ai-pause-page';

export const metadata: Metadata = { title: 'Pause AI' };

export default async function BusinessAiPausePage() {
  await auth.protect();
  return <AiPausePage />;
}
