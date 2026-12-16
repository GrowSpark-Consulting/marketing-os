'use client';

import { createInvitationRequestSchema, type Role } from '@marketing-os/contracts';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { newIdempotencyKey } from '@/lib/api/hooks';
import { grantableRoles, ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/lib/format';

export type InviteDialogProps = {
  open: boolean;
  /** Cancel, Escape or the backdrop. */
  onCancel: () => void;
  /** The inviter's role: nobody may invite above their own role (D2). */
  myRole: Role;
  /**
   * Called with valid input. The caller closes the dialog before sending, so that Clerk's
   * re-verification window (an Owner invitation) is not behind this modal and inert.
   */
  onSubmit: (email: string, role: Role, idempotencyKey: string) => void;
};

/**
 * Invite a teammate by email (Frontend Plan, day 5). The link goes out in the email only.
 * The values and the Idempotency-Key survive closing, so a failed invitation can be reopened and
 * sent again unchanged; the caller remounts the dialog (key) after a successful one.
 */
export function InviteDialog({ open, onCancel, myRole, onSubmit }: InviteDialogProps) {
  const formId = useId();
  const roles = grantableRoles(myRole);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>(roles.includes('editor') ? 'editor' : 'viewer');
  const [error, setError] = useState<string>();
  const idempotencyKey = useRef<string | null>(null);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = createInvitationRequestSchema.safeParse({ email, role });
    if (!parsed.success) {
      setError('Enter a valid email address.');
      return;
    }
    setError(undefined);
    idempotencyKey.current ??= newIdempotencyKey();
    onSubmit(parsed.data.email, parsed.data.role, idempotencyKey.current);
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      title="Invite a teammate"
      description="They get an email with a link that is valid for a limited time."
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary">
            Send invitation
          </Button>
        </>
      }
    >
      <form id={formId} noValidate className="flex flex-col gap-4" onSubmit={submit}>
        <TextField
          label="Email"
          type="email"
          name="email"
          required
          autoComplete="off"
          data-autofocus
          value={email}
          error={error}
          onChange={(event) => {
            setEmail(event.target.value);
            idempotencyKey.current = null;
          }}
        />
        <Select
          label="Role"
          name="role"
          value={role}
          hint={ROLE_DESCRIPTIONS[role]}
          onChange={(event) => {
            setRole(roles.find((option) => option === event.target.value) ?? role);
            idempotencyKey.current = null;
          }}
        >
          {roles.map((option) => (
            <option key={option} value={option}>
              {ROLE_LABELS[option]}
            </option>
          ))}
        </Select>
      </form>
    </Modal>
  );
}
