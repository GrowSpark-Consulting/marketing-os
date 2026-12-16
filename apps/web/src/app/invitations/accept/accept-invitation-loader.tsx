'use client';

import dynamic from 'next/dynamic';

/**
 * The invitation token is in the URL fragment, which the browser never sends to a server. The page
 * is rendered only in the browser (ssr: false), so no server-rendered code ever handles the token.
 */
export const AcceptInvitationLoader = dynamic(
  () => import('./accept-invitation').then((module) => module.AcceptInvitation),
  { ssr: false },
);
