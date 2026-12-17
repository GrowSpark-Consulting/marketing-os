/**
 * recordActivity (day 6; CLAUDE.md rule 18): the actor comes from the context, an AI action needs a
 * reason, metadata can never carry a secret. The database side (append-only trigger, CHECKs) is
 * tested against PostgreSQL in packages/db (activity-log.integration.test.ts).
 */
import type { ActorType } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { recordActivity, type ActivityWriter } from './activity.js';
import { runWithContext, type TenantDatabase } from './context.js';
import { ValidationError } from './errors.js';

const BUSINESS = '01980000-0000-7000-8000-0000000000aa';
const USER = '01980000-0000-7000-8000-0000000000bb';

interface Captured {
  data: Record<string, unknown>;
}

function writer(captured: Captured[]): ActivityWriter {
  return {
    activityLog: {
      create: (args: Captured) => {
        captured.push(args);
        return Promise.resolve({ id: 'entry-1' });
      },
    },
  } as unknown as ActivityWriter;
}

function run<T>(
  actorType: ActorType,
  captured: Captured[],
  fn: () => Promise<T>,
  userId: string | null = USER,
): Promise<T> {
  const database = { forBusiness: () => writer(captured) } as unknown as TenantDatabase;
  return runWithContext(
    {
      requestId: 'req-1',
      correlationId: 'corr-1',
      actorType,
      database,
      businessId: BUSINESS,
      ...(userId === null ? {} : { userId }),
    },
    fn,
  );
}

function issueCode(error: unknown): string | undefined {
  const details = (error as ValidationError).details as { issues: { code: string }[] };
  return details.issues[0]?.code;
}

describe('recordActivity', () => {
  it('takes the actor, business, request and correlation IDs from the context', async () => {
    const captured: Captured[] = [];
    const entry = await run('user', captured, () =>
      recordActivity('member.invited', { type: 'invitation', id: 'inv-1' }, null, {
        role: 'editor',
      }),
    );
    expect(entry).toEqual({ id: 'entry-1' });
    expect(captured[0]?.data).toEqual({
      businessId: BUSINESS,
      actorType: 'user',
      actorUserId: USER,
      action: 'member.invited',
      entityType: 'invitation',
      entityId: 'inv-1',
      reason: null,
      requestId: 'req-1',
      correlationId: 'corr-1',
      metadata: { role: 'editor' },
    });
  });

  it('writes through the transaction it is given, not ctx.db', async () => {
    const viaContext: Captured[] = [];
    const viaTx: Captured[] = [];
    await run('system', viaContext, () =>
      recordActivity('approval.expired', null, null, {}, writer(viaTx)),
    );
    expect(viaContext).toHaveLength(0);
    expect(viaTx).toHaveLength(1);
    expect(viaTx[0]?.data).toMatchObject({ actorType: 'system', actorUserId: USER });
  });

  it('refuses an AI action without a reason, and keeps the reason of one that has it', async () => {
    const captured: Captured[] = [];
    for (const reason of [null, '', '   ']) {
      const error = await run('ai', captured, () =>
        recordActivity('test.broadcast', null, reason),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(issueCode(error)).toBe('ai_reason_required');
    }
    expect(captured).toHaveLength(0);
    await run('ai', captured, () =>
      recordActivity('test.broadcast', null, '  Weekly offer to engaged customers  '),
    );
    expect(captured[0]?.data).toMatchObject({
      actorType: 'ai',
      reason: 'Weekly offer to engaged customers',
    });
  });

  it('refuses malformed actions, entities and long reasons', async () => {
    const captured: Captured[] = [];
    const cases: [() => Promise<unknown>, string][] = [
      [() => recordActivity('Member Invited', null, null), 'invalid_action'],
      [() => recordActivity('member', null, null), 'invalid_action'],
      [
        () => recordActivity('member.invited', { type: 'Invitation', id: 'x' }, null),
        'invalid_entity',
      ],
      [
        () => recordActivity('member.invited', { type: 'invitation', id: '' }, null),
        'invalid_entity',
      ],
      [() => recordActivity('member.invited', null, 'x'.repeat(1001)), 'too_big'],
    ];
    for (const [call, code] of cases) {
      const error = await run('user', captured, call).catch((e: unknown) => e);
      expect(issueCode(error)).toBe(code);
    }
    expect(captured).toHaveLength(0);
  });

  it('never stores a secret: secret-like keys, token-shaped values, huge metadata', async () => {
    const captured: Captured[] = [];
    const cases: [Record<string, unknown>, string][] = [
      [{ accessToken: 'abc' }, 'secret_key'],
      [{ nested: { apiKey: 'abc' } }, 'secret_key'],
      [{ note: 'EAAB' + 'x'.repeat(40) }, 'secret_value'],
      [{ list: ['ok', 'sk-' + 'a'.repeat(30)] }, 'secret_value'],
      [{ when: new Date() }, 'not_json'],
      [{ big: 'x'.repeat(9000) }, 'too_big'],
    ];
    for (const [metadata, code] of cases) {
      const error = await run('user', captured, () =>
        // @ts-expect-error -- deliberately invalid metadata (a Date) in one case
        recordActivity('secret.created', null, null, metadata),
      ).catch((e: unknown) => e);
      expect(issueCode(error)).toBe(code);
    }
    const reason = await run('ai', captured, () =>
      recordActivity('test.broadcast', null, 'use EAAB' + 'y'.repeat(40)),
    ).catch((e: unknown) => e);
    expect(issueCode(reason)).toBe('secret_value');
    expect(captured).toHaveLength(0);
  });

  it('needs a business, and a user for a user action', async () => {
    const captured: Captured[] = [];
    const noUser = await run(
      'user',
      captured,
      () => recordActivity('member.invited', null, null),
      null,
    ).catch((e: unknown) => e);
    expect(issueCode(noUser)).toBe('no_user');
    await expect(
      runWithContext(
        {
          requestId: 'r',
          actorType: 'system',
          database: { forBusiness: () => writer(captured) } as unknown as TenantDatabase,
        },
        () => recordActivity('ai.paused', null, null),
      ),
    ).rejects.toThrow('No business');
  });
});
