/**
 * Outgoing email (Week 1 plan day 3). Everything that sends email depends on this interface; the
 * Resend implementation replaces the log-only one once the account is ready.
 *
 * The log-only sender writes the message to the log *only on a local machine*, because the text can
 * hold a one-time link (an invitation token). Anywhere else it logs that a message was dropped,
 * without the text, so a staging deploy without an email provider never leaks a token into logs.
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

export function createLogEmailSender(options: {
  logger: Logger;
  appEnv: 'local' | 'staging' | 'production';
}): EmailSender {
  return {
    send(message) {
      if (options.appEnv === 'local') {
        // Field names avoid the logger's secret redaction on purpose: locally you need the link.
        options.logger.info(
          { email: { to: message.to, subject: message.subject, body: message.text } },
          'email (log-only, local)',
        );
      } else {
        options.logger.warn(
          { email: { subject: message.subject } },
          'email dropped: no email provider configured',
        );
      }
      return Promise.resolve();
    },
  };
}
