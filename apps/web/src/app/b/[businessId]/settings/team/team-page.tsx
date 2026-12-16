'use client';

import {
  hasPermission,
  roleRank,
  type BusinessResponse,
  type InvitationResponse,
  type Member,
  type Role,
} from '@marketing-os/contracts';
import { useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { LoadError } from '@/components/business/business-frame';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { PeopleIcon } from '@/components/ui/icons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { SkeletonGroup, SkeletonText } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { describeError } from '@/lib/api/errors';
import { isReverificationCancelled, useApi, usePagedList, type PagedList } from '@/lib/api/hooks';
import { formatDate, grantableRoles, ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/lib/format';
import { InviteDialog } from './invite-dialog';
import { useTeamActions } from './team-actions';

/*
 * Dialogs here only collect a choice. The page closes the dialog first and then runs the action,
 * because these actions can open Clerk's re-verification window, and a modal <dialog> makes
 * everything outside it inert, including that window.
 */

/**
 * Whether the signed-in user may change this member (comfort only; the API is the real check):
 * members.manage, not themself, and not someone above their own role (an Admin cannot change an
 * Owner, D2).
 */
function canManage(me: { role: Role; userId: string }, member: Member): boolean {
  return (
    hasPermission(me.role, 'members.manage') &&
    member.userId !== me.userId &&
    roleRank(member.role) <= roleRank(me.role)
  );
}

const displayName = (person: { name: string | null; email: string }) => person.name ?? person.email;

function ShowMore<T>({ list, label }: { list: PagedList<T>; label: string }) {
  const toast = useToast();
  if (!list.hasMore) return null;
  return (
    <div className="flex justify-center pt-3">
      <Button
        disabled={list.loadingMore}
        onClick={() => {
          list.loadMore().catch((error: unknown) => {
            toast.show({
              title: `More ${label} could not be loaded`,
              description: describeError(error),
              variant: 'danger',
            });
          });
        }}
      >
        {list.loadingMore ? 'Loading…' : `Show more ${label}`}
      </Button>
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      size="sm"
      title={title}
      description={description}
      footer={
        <>
          <Button onClick={onClose} data-autofocus>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}

// ---- Members -----------------------------------------------------------------------------------

type MemberDialog = { kind: 'role'; member: Member } | { kind: 'remove'; member: Member } | null;

function ChangeRoleDialog({
  member,
  myRole,
  onClose,
  onSave,
}: {
  member: Member | undefined;
  myRole: Role;
  onClose: () => void;
  onSave: (member: Member, role: Role) => void;
}) {
  const roles = grantableRoles(myRole);
  // The choice belongs to one member; opening the dialog for someone else starts from their role.
  // (The dialog stays mounted, so it closes normally and focus returns to the button.)
  const [choice, setChoice] = useState<{ memberId: string; role: Role }>();
  const selected =
    member && choice?.memberId === member.id ? choice.role : (member?.role ?? 'viewer');

  return (
    <Modal
      open={member !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      title="Change role"
      description={member ? `${displayName(member)} · now ${ROLE_LABELS[member.role]}` : undefined}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={member === undefined || selected === member.role}
            onClick={() => {
              if (member) onSave(member, selected);
            }}
          >
            Save role
          </Button>
        </>
      }
    >
      <Select
        label="Role"
        value={selected}
        hint={ROLE_DESCRIPTIONS[selected]}
        data-autofocus
        onChange={(event) => {
          const role = roles.find((option) => option === event.target.value);
          if (member && role) setChoice({ memberId: member.id, role });
        }}
      >
        {roles.map((option) => (
          <option key={option} value={option}>
            {ROLE_LABELS[option]}
          </option>
        ))}
      </Select>
      {(selected === 'owner' || member?.role === 'owner') && (
        <p className="mt-3 text-small text-fg-muted">
          Ownership changes ask you to confirm it is you first.
        </p>
      )}
    </Modal>
  );
}

function MembersCard({ business, userId }: { business: BusinessResponse; userId: string }) {
  const api = useApi();
  const actions = useTeamActions(business.id);
  const members = usePagedList(business.id, (cursor, signal) =>
    api.listMembers(business.id, { cursor }, signal),
  );
  const [dialog, setDialog] = useState<MemberDialog>(null);
  // The member whose change is being sent: their buttons are disabled until it finishes.
  const [busyId, setBusyId] = useState<string | null>(null);
  const me = { role: business.role, userId };

  function run(member: Member, action: () => Promise<unknown>, done: string, failed: string) {
    setDialog(null);
    setBusyId(member.id);
    action()
      .then(
        () => {
          actions.toast.show({ title: done, variant: 'success' });
          members.reload();
        },
        (error: unknown) => {
          actions.reportFailure(failed, error);
        },
      )
      .finally(() => {
        setBusyId(null);
      });
  }

  return (
    <Card>
      <CardHeader
        title="Members"
        description="People who can open this business, and their roles."
      />
      {members.state.status === 'loading' && (
        <SkeletonGroup label="Loading members">
          <SkeletonText lines={4} />
        </SkeletonGroup>
      )}
      {members.state.status === 'error' && (
        <LoadError error={members.state.error} onRetry={members.reload} />
      )}
      {members.state.status === 'success' && (
        <>
          <Table caption="Members" hideCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead align="end">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.state.data.map((member) => {
                const busy = busyId === member.id;
                return (
                  <TableRow key={member.id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-semibold">
                          {displayName(member)}
                          {member.userId === userId && (
                            <Badge tone="brand" className="ms-2">
                              You
                            </Badge>
                          )}
                        </span>
                        {member.name && (
                          <span className="text-small text-fg-muted">{member.email}</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>{ROLE_LABELS[member.role]}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(member.joinedAt, business)}
                    </TableCell>
                    <TableCell align="end">
                      {canManage(me, member) && (
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="subtle"
                            disabled={busy}
                            aria-label={`Change role of ${displayName(member)}`}
                            onClick={() => {
                              setDialog({ kind: 'role', member });
                            }}
                          >
                            {busy ? 'Saving…' : 'Change role'}
                          </Button>
                          <Button
                            size="sm"
                            variant="subtle"
                            disabled={busy}
                            aria-label={`Remove ${displayName(member)}`}
                            onClick={() => {
                              setDialog({ kind: 'remove', member });
                            }}
                          >
                            Remove
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <ShowMore list={members} label="members" />
        </>
      )}

      <ChangeRoleDialog
        member={dialog?.kind === 'role' ? dialog.member : undefined}
        myRole={business.role}
        onClose={() => {
          setDialog(null);
        }}
        onSave={(member, role) => {
          run(
            member,
            () => actions.updateRole(member.id, role),
            `${displayName(member)} is now ${ROLE_LABELS[role]}`,
            'The role was not changed',
          );
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === 'remove'}
        title="Remove this member?"
        description={
          dialog?.kind === 'remove'
            ? `${displayName(dialog.member)} will lose access to ${business.name} straight away.`
            : ''
        }
        confirmLabel="Remove member"
        onClose={() => {
          setDialog(null);
        }}
        onConfirm={() => {
          if (dialog?.kind !== 'remove') return;
          const member = dialog.member;
          run(
            member,
            () => actions.removeMember(member.id),
            `${displayName(member)} was removed`,
            'The member was not removed',
          );
        }}
      />
    </Card>
  );
}

// ---- Invitations -------------------------------------------------------------------------------

function InvitationsCard({
  business,
  canInvite,
}: {
  business: BusinessResponse;
  canInvite: boolean;
}) {
  const api = useApi();
  const actions = useTeamActions(business.id);
  const invitations = usePagedList(business.id, (cursor, signal) =>
    api.listInvitations(business.id, { cursor, status: 'pending' }, signal),
  );
  const [inviteOpen, setInviteOpen] = useState(false);
  const [sending, setSending] = useState(false);
  // A new key gives the next invitation an empty form and a new Idempotency-Key (after a success
  // or a cancel); after a failure the same form (and key) is reopened for a retry. The key only
  // changes while the dialog is closed, so it always closes normally and returns focus.
  const [inviteForm, setInviteForm] = useState(0);
  const [discardForm, setDiscardForm] = useState(false);
  const [revoking, setRevoking] = useState<InvitationResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  function invite(email: string, role: Role, idempotencyKey: string) {
    setInviteOpen(false);
    setSending(true);
    actions
      .invite(email, role, idempotencyKey)
      .then(
        () => {
          actions.toast.show({ title: `Invitation sent to ${email}`, variant: 'success' });
          setInviteForm((n) => n + 1);
          invitations.reload();
        },
        (error: unknown) => {
          actions.reportFailure('The invitation was not sent', error);
          if (!isReverificationCancelled(error)) setInviteOpen(true);
        },
      )
      .finally(() => {
        setSending(false);
      });
  }

  function revoke(invitation: InvitationResponse) {
    setRevoking(null);
    setBusyId(invitation.id);
    actions
      .revoke(invitation.id)
      .then(
        () => {
          actions.toast.show({
            title: `Invitation to ${invitation.email} cancelled`,
            variant: 'success',
          });
          invitations.reload();
        },
        (error: unknown) => {
          actions.reportFailure('The invitation was not cancelled', error);
        },
      )
      .finally(() => {
        setBusyId(null);
      });
  }

  return (
    <Card>
      <CardHeader
        title="Pending invitations"
        description="Invitations that have not been accepted yet."
        actions={
          canInvite ? (
            <Button
              variant="primary"
              disabled={sending}
              onClick={() => {
                if (discardForm) {
                  setInviteForm((n) => n + 1);
                  setDiscardForm(false);
                }
                setInviteOpen(true);
              }}
            >
              {sending ? 'Sending…' : 'Invite teammate'}
            </Button>
          ) : undefined
        }
      />
      {invitations.state.status === 'loading' && (
        <SkeletonGroup label="Loading invitations">
          <SkeletonText lines={2} />
        </SkeletonGroup>
      )}
      {invitations.state.status === 'error' && (
        <LoadError error={invitations.state.error} onRetry={invitations.reload} />
      )}
      {invitations.state.status === 'success' &&
        (invitations.state.data.length === 0 ? (
          <EmptyState
            icon={<PeopleIcon />}
            title="No pending invitations"
            description={
              canInvite
                ? 'Invite a teammate to work on this business with you.'
                : 'Owners and Admins can invite teammates.'
            }
          />
        ) : (
          <>
            <Table caption="Pending invitations" hideCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead align="end">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.state.data.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell className="break-all">{invitation.email}</TableCell>
                    <TableCell>{ROLE_LABELS[invitation.role]}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatDate(invitation.expiresAt, business)}
                    </TableCell>
                    <TableCell align="end">
                      {canInvite && (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busyId === invitation.id}
                          aria-label={`Cancel invitation to ${invitation.email}`}
                          onClick={() => {
                            setRevoking(invitation);
                          }}
                        >
                          {busyId === invitation.id ? 'Cancelling…' : 'Cancel invitation'}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <ShowMore list={invitations} label="invitations" />
          </>
        ))}

      {canInvite && (
        <InviteDialog
          key={inviteForm}
          open={inviteOpen}
          onCancel={() => {
            setInviteOpen(false);
            setDiscardForm(true);
          }}
          myRole={business.role}
          onSubmit={invite}
        />
      )}
      <ConfirmDialog
        open={revoking !== null}
        title="Cancel this invitation?"
        description={revoking ? `The link sent to ${revoking.email} will stop working.` : ''}
        confirmLabel="Cancel invitation"
        onClose={() => {
          setRevoking(null);
        }}
        onConfirm={() => {
          if (revoking) revoke(revoking);
        }}
      />
    </Card>
  );
}

/** Team (Frontend Plan, day 5): members and roles, remove member, invite, pending invitations. */
export function TeamPage() {
  const { business, me } = useBusiness();
  const canInvite = hasPermission(business.role, 'members.manage');
  return (
    <>
      <PageHeader
        title="Team"
        description={`Who can work on ${business.name}. Owners and Admins manage the team.`}
      />
      <div className="flex flex-col gap-6">
        <MembersCard business={business} userId={me.user.id} />
        <InvitationsCard business={business} canInvite={canInvite} />
      </div>
    </>
  );
}
