import type { Metadata } from 'next';
import { AcceptInvitationLoader } from './accept-invitation-loader';

export const metadata: Metadata = { title: 'Accept invitation' };

export default function AcceptInvitationPage() {
  return <AcceptInvitationLoader />;
}
