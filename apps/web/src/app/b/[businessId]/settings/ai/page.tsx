import type { Metadata } from 'next';
import { AiPausePage } from './ai-pause-page';

export const metadata: Metadata = { title: 'Pause AI' };

export default function BusinessAiPausePage() {
  return <AiPausePage />;
}
