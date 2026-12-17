'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { TextField } from '@/components/ui/text-field';
import {
  validateContactInput,
  type ContactInput,
  type ContactInputErrors,
  type ContactInputValue,
} from './contact-model';

export type ContactFormDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Editing an existing contact: its current values. Creating: omit. */
  initial?: ContactInputValue | undefined;
  /**
   * Saves the contact. Server-side field errors (VALIDATION_ERROR details, e.g. a phone that does
   * not normalise to E.164) should be returned so they show on the right field; anything thrown
   * shows as a message above the buttons.
   */
  onSubmit: (value: ContactInputValue) => Promise<ContactInputErrors | undefined>;
};

function toInput(value: ContactInputValue | undefined): ContactInput {
  return {
    name: value?.name ?? '',
    phone: value?.phone ?? '',
    email: value?.email ?? '',
    city: value?.city ?? '',
  };
}

/**
 * Add or edit a contact: name, phone, email, city. The browser only checks the shape; the server
 * normalises phones to E.164 (business country first) and lower-cases emails, and flags a
 * duplicate when the result matches another contact. Nothing is merged.
 */
export function ContactFormDialog({
  open,
  onOpenChange,
  initial,
  onSubmit,
}: ContactFormDialogProps) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={initial ? 'Edit contact' : 'Add contact'}
      description="A phone number or an email is needed."
      closeOnBackdropClick={false}
    >
      <ContactFormBody
        initial={initial}
        onSubmit={onSubmit}
        onCancel={() => {
          onOpenChange(false);
        }}
      />
    </Modal>
  );
}

function ContactFormBody({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: ContactInputValue | undefined;
  onSubmit: ContactFormDialogProps['onSubmit'];
  onCancel: () => void;
}) {
  const [input, setInput] = useState<ContactInput>(() => toInput(initial));
  const [errors, setErrors] = useState<ContactInputErrors>({});
  const action = usePendingAction();

  function set(key: keyof ContactInput, text: string) {
    setInput((current) => ({ ...current, [key]: text }));
    if (key === 'phone' || key === 'email') {
      // Clear only the edited field's error; keep the other one.
      setErrors(({ phone, email }) => {
        const kept = key === 'phone' ? email : phone;
        const otherKey = key === 'phone' ? 'email' : 'phone';
        return kept === undefined ? {} : { [otherKey]: kept };
      });
    }
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = validateContactInput(input);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    const answer: { errors: ContactInputErrors | null } = { errors: null };
    const ok = await action.run(async () => {
      answer.errors = (await onSubmit(result.value)) ?? null;
    });
    if (!ok) return;
    if (answer.errors && Object.keys(answer.errors).length > 0) {
      setErrors(answer.errors);
      return;
    }
    onCancel();
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3" noValidate>
      <TextField
        label="Name"
        autoComplete="off"
        data-autofocus=""
        value={input.name}
        disabled={action.pending}
        onChange={(event) => {
          set('name', event.target.value);
        }}
      />
      <TextField
        label="Phone"
        type="tel"
        autoComplete="off"
        value={input.phone}
        disabled={action.pending}
        error={errors.phone}
        hint="With the country code, e.g. +91 98765 43210."
        onChange={(event) => {
          set('phone', event.target.value);
        }}
      />
      <TextField
        label="Email"
        type="email"
        autoComplete="off"
        value={input.email}
        disabled={action.pending}
        error={errors.email}
        onChange={(event) => {
          set('email', event.target.value);
        }}
      />
      <TextField
        label="City"
        autoComplete="off"
        value={input.city}
        disabled={action.pending}
        onChange={(event) => {
          set('city', event.target.value);
        }}
      />
      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button disabled={action.pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={action.pending}>
          {action.pending ? 'Saving…' : 'Save contact'}
        </Button>
      </div>
    </form>
  );
}
