import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createEmailSender, createLogEmailSender, EmailConfigError } from './email.js';
import { createLogger } from './logger.js';

function capture() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _e, cb) {
      lines.push(chunk.toString('utf8'));
      cb();
    },
  });
  return { logger: createLogger({ level: 'info', destination }), text: () => lines.join('') };
}

const message = { to: 'a@example.com', subject: 'Invite', text: 'link #token=SECRET123' };

describe('log-only email sender', () => {
  it('logs the full message locally', async () => {
    const { logger, text } = capture();
    await createLogEmailSender({ logger, appEnv: 'local' }).send(message);
    expect(text()).toContain('SECRET123');
  });

  it.each(['staging', 'production'] as const)(
    'cannot be created on %s, so invitation links never reach those logs',
    (appEnv) => {
      const { logger, text } = capture();
      expect(() => createLogEmailSender({ logger, appEnv })).toThrow(EmailConfigError);
      expect(() => createEmailSender({ provider: 'log', logger, appEnv })).toThrow(
        EmailConfigError,
      );
      expect(text()).toBe('');
    },
  );
});
