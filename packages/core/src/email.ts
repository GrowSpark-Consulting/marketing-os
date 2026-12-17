/**
 * Outgoing email (Week 1 plan day 3). Everything that sends email depends on this interface.
 *
 * - **log** (APP_ENV=local only): writes the whole message to the log, because locally you need the
 *   link. The text can hold a one-time link (an invitation token), so creating it anywhere else
 *   throws, and the config refuses EMAIL_PROVIDER=log outside local (day 5).
 * - **resend** (day 7, staging and production): Resend's HTTP API with our platform key. The
 *   message text is never logged or put in an error. Without a verified domain, Resend sends only
 *   from onboarding@resend.dev and only to the Resend account owner's own address (403 otherwise),
 *   see docs/staging-runbook.md.
 */
import { ServiceUnavailableError, ValidationError } from './errors.js';
import type { Logger } from './logger.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Thrown when the log-only sender is created outside a local machine. */
export class EmailConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailConfigError';
  }
}

export function createLogEmailSender(options: {
  logger: Logger;
  appEnv: 'local' | 'staging' | 'production';
}): EmailSender {
  if (options.appEnv !== 'local') {
    throw new EmailConfigError(
      'The log-only email sender runs only with APP_ENV=local: it writes one-time links to the log.',
    );
  }
  return {
    send(message) {
      // Field names avoid the logger's secret redaction on purpose: locally you need the link.
      options.logger.info(
        { email: { to: message.to, subject: message.subject, body: message.text } },
        'email (log-only, local)',
      );
      return Promise.resolve();
    },
  };
}

export const RESEND_API_URL = 'https://api.resend.com/emails';

export interface ResendOptions {
  apiKey: string;
  /** Sender, e.g. "Marketing OS <onboarding@resend.dev>" (EMAIL_FROM). */
  from: string;
  /** For tests. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Per request. Default 10 s. */
  timeoutMs?: number;
}

/**
 * Resend sender. Errors carry only the HTTP status and Resend's error name (e.g. `validation_error`):
 * never the message text (it can hold an invitation link), the recipient, or Resend's message.
 *
 * - 2xx: sent.
 * - 429 (rate limit or quota), 5xx, timeout, network error: SERVICE_UNAVAILABLE, so the job retries.
 * - any other 4xx (unverified domain, recipient not allowed, bad key, invalid field): a final
 *   VALIDATION_ERROR; retrying the same message cannot help.
 */
export function createResendEmailSender(options: ResendOptions): EmailSender {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    async send(message) {
      let response: Response;
      try {
        response = await send(RESEND_API_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': 'marketing-os',
          },
          body: JSON.stringify({
            from: options.from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // The cause is not attached: a fetch error can echo the request.
        throw new ServiceUnavailableError('The email provider could not be reached.', {
          details: { provider: 'resend' },
        });
      }
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      let name: string | undefined;
      try {
        const body = (await response.json()) as { name?: unknown };
        if (typeof body.name === 'string' && /^[a-z_]{1,64}$/.test(body.name)) name = body.name;
      } catch {
        // Not JSON: keep the status only.
      }
      const details = { provider: 'resend', status: response.status, ...(name ? { name } : {}) };
      if (response.status === 429 || response.status >= 500) {
        throw new ServiceUnavailableError('The email provider is unavailable.', { details });
      }
      throw new ValidationError('The email provider refused the message.', { details }, 422);
    },
  };
}

export type EmailProvider = 'log' | 'resend';

/** The sender the config names (EMAIL_PROVIDER). */
export function createEmailSender(options: {
  provider: EmailProvider;
  logger: Logger;
  appEnv: 'local' | 'staging' | 'production';
  /** Required when provider is "resend" (the config enforces it). */
  resend?: { apiKey: string; from: string };
}): EmailSender {
  if (options.provider === 'resend') {
    if (options.resend === undefined) {
      throw new EmailConfigError('EMAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM.');
    }
    return createResendEmailSender(options.resend);
  }
  return createLogEmailSender(options);
}
