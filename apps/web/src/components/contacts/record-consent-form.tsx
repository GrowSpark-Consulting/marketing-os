'use client';

import { useState, type SubmitEvent } from 'react';
import { usePendingAction, type MaybePromise } from '@/components/brain/use-pending-action';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { CONSENT_CHANNELS, CONSENT_CHANNEL_LABELS, type ConsentChannel } from './contact-model';

export type ConsentInput = {
  channel: ConsentChannel;
  status: 'granted' | 'withdrawn';
  /** How and when the person agreed or asked to stop, in their words where possible. */
  wording: string;
};

export type RecordConsentFormProps = {
  /** POST …/consents (`source: manual`). Throw to show a failure; the text is kept. */
  onRecord: (input: ConsentInput) => MaybePromise;
};

const WORDING_MIN = 5;
const WORDING_MAX = 500;

/**
 * Records consent or a withdrawal by hand (D19: Owner, Admin, Editor). The wording is required, so
 * the record says how the person agreed ("Agreed on a call, 18 Dec") or asked to stop. Nothing is
 * shown as recorded until the server confirms.
 */
export function RecordConsentForm({ onRecord }: RecordConsentFormProps) {
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<ConsentChannel>('whatsapp');
  const [status, setStatus] = useState<ConsentInput['status']>('granted');
  const [wording, setWording] = useState('');
  const [error, setError] = useState<string | null>(null);
  const action = usePendingAction();

  if (!open) {
    return (
      <Button
        size="sm"
        className="self-start"
        onClick={() => {
          setOpen(true);
        }}
      >
        Record consent
      </Button>
    );
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = wording.trim();
    if (text.length < WORDING_MIN) {
      setError('Say how and when, for example “Agreed on a call, 18 Dec”.');
      return;
    }
    setError(null);
    const done = await action.run(() => onRecord({ channel, status, wording: text }));
    if (done) {
      setWording('');
      setOpen(false);
    }
  }

  return (
    <form
      aria-label="Record consent"
      className="flex flex-col gap-3"
      onSubmit={(event) => void submit(event)}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Channel"
          value={channel}
          disabled={action.pending}
          onChange={(event) => {
            setChannel(event.target.value as ConsentChannel);
          }}
        >
          {CONSENT_CHANNELS.map((value) => (
            <option key={value} value={value}>
              {CONSENT_CHANNEL_LABELS[value]}
            </option>
          ))}
        </Select>
        <Select
          label="What happened"
          value={status}
          disabled={action.pending}
          onChange={(event) => {
            setStatus(event.target.value === 'withdrawn' ? 'withdrawn' : 'granted');
          }}
        >
          <option value="granted">They agreed</option>
          <option value="withdrawn">They asked to stop</option>
        </Select>
      </div>
      <TextAreaField
        label="How and when"
        hint="Their words where possible. This is kept as the record."
        rows={2}
        maxLength={WORDING_MAX}
        value={wording}
        disabled={action.pending}
        error={error ?? undefined}
        onChange={(event) => {
          setWording(event.target.value);
          setError(null);
        }}
      />
      {action.error && (
        <p role="alert" className="text-caption text-danger">
          {action.error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="subtle"
          disabled={action.pending}
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={action.pending}>
          Save
        </Button>
      </div>
    </form>
  );
}
