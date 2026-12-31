'use client';
/**
 * A form on a customer site (contracts `forms.ts`, public routes). It posts to our public endpoint only: the business
 * comes from the site's host and the form ID on our side, the consent wording from the live version, never from here.
 *
 * - `start` is called the first time the form is touched; the token it returns measures the fill time (F7).
 * - One `submissionId` per filled form, sent again on every try, so a retry never makes a second contact (F6).
 * - The hidden `company_website` box is the honeypot: people never see it, so anything in it is spam (F7).
 */
import { useRef, useState, type SyntheticEvent } from 'react';
import {
  WEBSITE_FORM_LIMITS,
  type ConsentChannel,
  type FormField,
  type PublishedForm,
} from '@marketing-os/contracts';

type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'error'; message: string; fields: Record<string, string> };

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
    gtag?: (...args: unknown[]) => void;
  }
}

const CHANNEL_LABELS: Readonly<Record<ConsentChannel, string>> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
};

function publicUrl(apiOrigin: string, formId: string, action: 'start' | 'submissions'): string {
  return new URL(
    `/api/v1/public/forms/${encodeURIComponent(formId)}/${action}`,
    apiOrigin,
  ).toString();
}

function fieldErrorsOf(body: unknown): Record<string, string> {
  if (typeof body !== 'object' || body === null) return {};
  const details = (body as { error?: { details?: { fields?: unknown } } }).error?.details?.fields;
  if (typeof details !== 'object' || details === null) return {};
  return Object.fromEntries(
    Object.entries(details).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

function FieldInput({ field, error }: { field: FormField; error: string | undefined }) {
  const id = `f-${field.id}`;
  const common = {
    id,
    name: field.id,
    required: field.required,
    placeholder: field.placeholder,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? undefined : `${id}-error`,
    maxLength: WEBSITE_FORM_LIMITS.valueMax,
  } as const;
  let control: React.ReactNode;
  switch (field.type) {
    case 'long_text':
      control = <textarea {...common} rows={4} />;
      break;
    case 'choice':
      control = (
        <select {...common} defaultValue="">
          <option value="" disabled={field.required}>
            Choose…
          </option>
          {(field.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
      break;
    case 'phone':
      control = <input {...common} type="tel" autoComplete="tel" />;
      break;
    case 'email':
      control = <input {...common} type="email" autoComplete="email" />;
      break;
    case 'number':
      control = <input {...common} type="text" inputMode="decimal" />;
      break;
    case 'date':
      control = <input {...common} type="date" />;
      break;
    case 'text':
      control = <input {...common} type="text" />;
      break;
  }
  return (
    <div className="s-field">
      <label htmlFor={id}>
        {field.label}
        {!field.required && <span className="s-muted"> (optional)</span>}
      </label>
      {control}
      {error !== undefined && (
        <p id={`${id}-error`} className="s-field-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function ContactForm({
  form,
  apiOrigin,
  whatsappHref,
}: {
  form: PublishedForm;
  apiOrigin: string;
  whatsappHref: string | null;
}) {
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const startToken = useRef<Promise<string | null> | null>(null);
  const submissionId = useRef<string | null>(null);

  function start(): Promise<string | null> {
    startToken.current ??= fetch(publicUrl(apiOrigin, form.id, 'start'), {
      method: 'POST',
      credentials: 'omit',
    })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = (await response.json()) as { token?: unknown };
        return typeof body.token === 'string' ? body.token : null;
      })
      .catch(() => null)
      .then((token) => {
        // Try again on the next touch when it failed.
        if (token === null) startToken.current = null;
        return token;
      });
    return startToken.current;
  }

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === 'sending') return;
    const data = new FormData(event.currentTarget);
    setStatus({ kind: 'sending' });
    const token = await start();
    if (token === null) {
      setStatus({
        kind: 'error',
        message: 'The form could not be sent. Please try again.',
        fields: {},
      });
      return;
    }
    submissionId.current ??= crypto.randomUUID();
    const answers: Record<string, string> = {};
    for (const field of form.fields) {
      const value = data.get(field.id);
      if (typeof value === 'string' && value.trim() !== '') answers[field.id] = value.trim();
    }
    const consents = form.consents
      .map((consent) => consent.channel)
      .filter((channel) => data.get(`consent_${channel}`) === 'yes');
    const honeypot = data.get('company_website');
    try {
      const response = await fetch(publicUrl(apiOrigin, form.id, 'submissions'), {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submissionId: submissionId.current,
          startToken: token,
          pageUrl: window.location.href.slice(0, WEBSITE_FORM_LIMITS.pagePathMax),
          answers,
          consents,
          honeypot: typeof honeypot === 'string' ? honeypot.slice(0, 500) : '',
        }),
      });
      if (response.ok) {
        setStatus({ kind: 'sent' });
        window.fbq?.('track', 'Lead');
        window.gtag?.('event', 'generate_lead');
        return;
      }
      if (response.status === 400) {
        const fields = fieldErrorsOf(await response.json().catch(() => null));
        setStatus({ kind: 'error', message: 'Please check the answers marked below.', fields });
        return;
      }
      setStatus({
        kind: 'error',
        message:
          response.status === 429
            ? 'Too many tries. Please wait a minute and send it again.'
            : 'The form could not be sent. Please try again.',
        fields: {},
      });
    } catch {
      setStatus({
        kind: 'error',
        message: 'The form could not be sent. Please check your connection and try again.',
        fields: {},
      });
    }
  }

  if (status.kind === 'sent') {
    return (
      <div className="s-form-done" role="status">
        <p>{form.successMessage}</p>
        {whatsappHref !== null && (
          <a className="s-button s-button-whatsapp" href={whatsappHref} rel="noopener noreferrer">
            Continue on WhatsApp
          </a>
        )}
      </div>
    );
  }

  const fieldErrors = status.kind === 'error' ? status.fields : {};
  return (
    <form className="s-form" onFocus={() => void start()} onSubmit={(event) => void submit(event)}>
      {form.fields.map((field) => (
        <FieldInput key={field.id} field={field} error={fieldErrors[field.id]} />
      ))}
      <div className="s-honeypot" aria-hidden="true">
        <label htmlFor={`f-${form.id}-website`}>Leave this empty</label>
        <input
          id={`f-${form.id}-website`}
          name="company_website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          defaultValue=""
        />
      </div>
      {form.consents.length > 0 && (
        <fieldset className="s-consents">
          <legend className="s-visually-hidden">Messages you agree to get</legend>
          {form.consents.map((consent) => (
            <label key={consent.channel} className="s-consent">
              <input type="checkbox" name={`consent_${consent.channel}`} value="yes" />
              <span>
                <span className="s-visually-hidden">{CHANNEL_LABELS[consent.channel]}: </span>
                {consent.wording}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {status.kind === 'error' && (
        <p className="s-form-error" role="alert">
          {status.message}
        </p>
      )}
      <button type="submit" className="s-button" disabled={status.kind === 'sending'}>
        {status.kind === 'sending' ? 'Sending…' : form.submitLabel}
      </button>
    </form>
  );
}
