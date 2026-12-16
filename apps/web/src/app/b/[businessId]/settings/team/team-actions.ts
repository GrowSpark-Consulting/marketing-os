'use client';

import type { Role } from '@marketing-os/contracts';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { isReverificationCancelled, useApi, useReverifiedAction } from '@/lib/api/hooks';

/**
 * Team changes that may need a recent sign-in (making or removing an Owner, inviting an Owner):
 * each one goes through Clerk's re-verification and is retried once on `reauth_required`.
 */
export function useTeamActions(businessId: string) {
  const api = useApi();
  const toast = useToast();

  const updateRole = useReverifiedAction((memberId: string, role: Role) =>
    api.updateMember(businessId, memberId, { role }),
  );
  const removeMember = useReverifiedAction((memberId: string) =>
    api.removeMember(businessId, memberId),
  );
  const invite = useReverifiedAction((email: string, role: Role, idempotencyKey: string) =>
    api.createInvitation(businessId, { email, role }, idempotencyKey),
  );
  const revoke = useReverifiedAction((invitationId: string) =>
    api.revokeInvitation(businessId, invitationId),
  );

  /** Shows the failure as a toast; a cancelled re-verification is not an error. */
  function reportFailure(title: string, error: unknown) {
    if (isReverificationCancelled(error)) {
      toast.show({ title: 'Nothing was changed', description: 'You did not confirm it was you.' });
      return;
    }
    toast.show({ title, description: describeError(error), variant: 'danger' });
  }

  return { updateRole, removeMember, invite, revoke, reportFailure, toast };
}
