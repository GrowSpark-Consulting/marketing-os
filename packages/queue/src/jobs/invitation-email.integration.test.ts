/**
 * The invitation email job against the real PostgreSQL (day 5, D14): the token is minted when the
 * email is sent, only its hash is stored, a retry mints a new token (the old link stops working),
 * and an invitation that is no longer pending gets no email.
 */
import { randomUUID } from 'node:crypto';
import {
  getContext,
  hashInvitationSecret,
  newInvitationSecret,
  parseInvitationToken,
  type EmailMessage,
} from '@marketing-os/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runJob } from '../define-job.js';
import {
  asSystem,
  captureLogs,
  createTestBusiness,
  recordingReporter,
  testDatabase,
} from '../test/support.js';
import { invitationEmailHandler, invitationEmailJob } from './invitation-email.js';

const database = testDatabase();
const logs = captureLogs();
let businessId: string;
let userId: string;

beforeAll(async () => {
  ({ businessId, userId } = await createTestBusiness(database, 'invite-mail'));
});
afterAll(() => database.close());

async function createInvitation(change: { expiresAt?: Date; revokedAt?: Date } = {}) {
  return asSystem(database, businessId, () =>
    getContext().db.invitation.create({
      data: {
        businessId,
        email: `guest.${randomUUID().slice(0, 8)}@example.com`,
        role: 'editor',
        tokenHash: newInvitationSecret().tokenHash,
        expiresAt: change.expiresAt ?? new Date(Date.now() + 86_400_000),
        invitedByUserId: userId,
        ...(change.revokedAt === undefined ? {} : { revokedAt: change.revokedAt }),
      },
    }),
  );
}

const storedHash = (id: string) =>
  asSystem(database, businessId, async () => {
    const row = await getContext().db.invitation.findFirst({ where: { id } });
    return row?.tokenHash;
  });

function run(emails: EmailMessage[], failSends = 0) {
  let failures = failSends;
  const definition = invitationEmailHandler({
    email: {
      send(message) {
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new Error('provider down'));
        }
        emails.push(message);
        return Promise.resolve();
      },
    },
    webAppUrl: 'https://app.example.com',
  });
  return (invitationId: string, attemptsMade = 0) =>
    runJob(
      definition,
      {
        id: `email-invitation-${invitationId}`,
        name: invitationEmailJob.name,
        data: { businessId, correlationId: 'req-1', userId, invitationId },
        attemptsMade,
        maxAttempts: 5,
      },
      { database, logger: logs.logger, errorReporter: recordingReporter() },
    );
}

const tokenIn = (message: EmailMessage | undefined) =>
  /#token=(\S+)/.exec(message?.text ?? '')?.[1] ?? '';

describe('email.invitation job', () => {
  it('mints the token at send time and stores only its hash', async () => {
    const invitation = await createInvitation();
    const before = await storedHash(invitation.id);
    const emails: EmailMessage[] = [];
    await expect(run(emails)(invitation.id)).resolves.toEqual({ sent: true });

    expect(emails).toHaveLength(1);
    expect(emails[0]?.to).toBe(invitation.email);
    expect(emails[0]?.text).toContain('as Editor');
    expect(emails[0]?.text).toContain('https://app.example.com/invitations/accept#token=');
    const { invitationId, secret } = parseInvitationToken(tokenIn(emails[0]));
    expect(invitationId).toBe(invitation.id);
    const after = await storedHash(invitation.id);
    expect(after).not.toBe(before);
    expect(after).toBe(hashInvitationSecret(secret));
    // The token is in no log line.
    expect(logs.text()).not.toContain(secret);
  });

  it('a retry after a failed send mints a new token; only the delivered link works', async () => {
    const invitation = await createInvitation();
    const emails: EmailMessage[] = [];
    const send = run(emails, 1);
    await expect(send(invitation.id, 0)).rejects.toThrow('INTERNAL');
    const hashAfterFailure = await storedHash(invitation.id);
    await expect(send(invitation.id, 1)).resolves.toEqual({ sent: true });
    const { secret } = parseInvitationToken(tokenIn(emails[0]));
    const hash = await storedHash(invitation.id);
    expect(hash).toBe(hashInvitationSecret(secret));
    expect(hash).not.toBe(hashAfterFailure);
  });

  it.each([
    ['cancelled', { revokedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 1000) }],
  ])('sends nothing for a %s invitation', async (_what, change) => {
    const invitation = await createInvitation(change);
    const before = await storedHash(invitation.id);
    const emails: EmailMessage[] = [];
    await expect(run(emails)(invitation.id)).resolves.toEqual({
      sent: false,
      reason: 'not_pending',
    });
    expect(emails).toHaveLength(0);
    expect(await storedHash(invitation.id)).toBe(before);
  });

  it("an invitation ID of another business is not found in this business's context", async () => {
    const { businessId: other, userId: otherUser } = await createTestBusiness(
      database,
      'mail-other',
    );
    const foreign = await asSystem(database, other, () =>
      getContext().db.invitation.create({
        data: {
          businessId: other,
          email: 'x@example.com',
          role: 'viewer',
          tokenHash: newInvitationSecret().tokenHash,
          expiresAt: new Date(Date.now() + 86_400_000),
          invitedByUserId: otherUser,
        },
      }),
    );
    const emails: EmailMessage[] = [];
    await expect(run(emails)(foreign.id)).resolves.toEqual({ sent: false, reason: 'not_pending' });
    expect(emails).toHaveLength(0);
  });

  it('has a deterministic job ID per invitation', () => {
    const id = randomUUID();
    expect(invitationEmailJob.jobId?.({ businessId, correlationId: 'r', invitationId: id })).toBe(
      `email-invitation-${id}`,
    );
  });
});
