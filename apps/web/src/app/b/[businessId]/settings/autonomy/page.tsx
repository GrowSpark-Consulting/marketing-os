import type { Metadata } from 'next';
import { AutonomyPage } from './autonomy-page';

export const metadata: Metadata = { title: 'Autonomy and limits' };

export default function BusinessAutonomyPage() {
  return <AutonomyPage />;
}
