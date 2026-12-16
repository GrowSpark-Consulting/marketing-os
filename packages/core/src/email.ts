/**
 * Outgoing email (Week 1 plan day 3). Everything that sends email depends on this interface; the
 * Resend implementation replaces the log-only one once the account is ready.
 *
 * The log-only sender writes the whole message to the log, because locally you need the link. The
 * text can hold a one-time link (an invitation token), so it exists ONLY on a local machine
 * (APP_ENV=local): creating it anywhere else throws, and the config refuses to start outside local
 * while EMAIL_PROVIDER is "log" (day 5). Invitation links never reach staging or production logs.
 */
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

/** The sender the config names (EMAIL_PROVIDER). Only "log" exists until Resend is set up. */
export function createEmailSender(options: {
  provider: 'log';
  logger: Logger;
  appEnv: 'local' | 'staging' | 'production';
}): EmailSender {
  // Only "log" today; Resend adds a branch here.
  return createLogEmailSender(options);
}
