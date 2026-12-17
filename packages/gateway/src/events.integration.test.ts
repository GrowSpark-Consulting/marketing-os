/**
 * The vault's onChange hook and the AI layer's event hooks (Week 1 plan days 4–6), against the real
 * PostgreSQL:
 * - every secret add, replace, revoke and status change is in the activity log (no value), and add,
 *   replace and revoke email every Owner (only Owners) through the outbox, with a link into the app;
 * - AI allowance levels and AI paused are recorded as the system.
 */
import { randomBytes } from 'node:crypto';
import { getContext, parseVaultKeys } from '@marketing-os/core';
import { createVault, type Vault } from '@marketing-os/vault';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiEventRecorder, vaultChangeRecorder } from './events.js';
import { emailAlertHandler } from './jobs/email-alert.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  outbox,
  testDatabase,
  type TestBusiness,
} from './test/support.js';

const database = testDatabase();
const keys = parseVaultKeys(`v1:${randomBytes(32).toString('base64')}`, 'v1');
if (!keys.ok) throw new Error('test keyring');
const vault: Vault = createVault({
  keyring: keys.keyring,
  database,
  onChange: vaultChangeRecorder(),
});
const mail = outbox(database);
const alertJob = emailAlertHandler({ email: mail.sender, webAppUrl: 'http://app.test' });
const TOKEN = 'EAAB' + 'q'.repeat(60);

let business: TestBusiness;

beforeAll(async () => {
  business = await createTestBusiness(database, 'events');
});
afterAll(() => database.close());

describe('vault changes', () => {
  it('logs add, replace, status change and revoke, and emails only the Owners', async () => {
    const coOwner = await business.member('owner', 'co-owner');
    const admin = await business.member('admin');
    const { businessId, owner } = business;

    const info = await asPerson(
      database,
      businessId,
      owner,
      () => vault.put({ kind: 'meta', provider: 'meta', externalRef: 'act_123', value: TOKEN }),
      { recentLogin: true },
    );
    await asPerson(
      database,
      businessId,
      owner,
      () => vault.rotate(info.id, { value: TOKEN + 'x' }),
      { recentLogin: true },
    );
    await asSystemTest(database, businessId, () =>
      vault.markStatus(info.id, { status: 'needs_reconnect' }),
    );
    await asPerson(database, businessId, owner, () => vault.revoke(info.id), {
      recentLogin: true,
    });

    const entries = (await activityOf(database, businessId)).filter((e) =>
      e.action.startsWith('secret.'),
    );
    expect(entries.map((e) => [e.action, e.actorType, e.actorUserId])).toEqual([
      ['secret.created', 'user', owner.userId],
      ['secret.replaced', 'user', owner.userId],
      ['secret.status_changed', 'system', null],
      ['secret.revoked', 'user', owner.userId],
    ]);
    expect(entries[0]).toMatchObject({
      entityType: 'secret',
      entityId: info.id,
      metadata: { kind: 'meta', provider: 'meta', externalRef: 'act_123', status: 'active' },
    });
    expect(JSON.stringify(entries)).not.toContain(TOKEN);

    // Three alerts (add, replace, revoke), each to both Owners, never to the Admin.
    await mail.deliver(businessId, [alertJob]);
    expect(mail.emails).toHaveLength(6);
    expect(new Set(mail.emails.map((m) => m.to))).toEqual(new Set([owner.email, coOwner.email]));
    expect(mail.emails.some((m) => m.to === admin.email)).toBe(false);
    for (const message of mail.emails) {
      expect(message.text).toContain(`http://app.test/b/${businessId}/activity`);
      expect(message.text).not.toContain(TOKEN);
    }
    expect(mail.emails.map((m) => m.text).join('\n')).toMatch(/was connected/);
    expect(mail.emails.map((m) => m.text).join('\n')).toMatch(/was disconnected/);

    // Delivered once: the deterministic job IDs and sent outbox rows never send it again.
    expect(await mail.deliver(businessId, [alertJob])).toBe(0);
  });
});

describe('AI events', () => {
  it('records allowance levels and AI paused as the system, without the user', async () => {
    const { businessId, owner } = business;
    const events = aiEventRecorder(database);
    await asAi(database, businessId, owner, async () => {
      await events.onAllowanceLevel?.({
        level: 'warning',
        creditsUsed: 80_000,
        allowanceCredits: 100_000,
        periodStart: '2026-11-30T18:30:00.000Z',
        periodEnd: '2026-12-31T18:30:00.000Z',
      });
      await events.onPaused?.({
        since: '2026-12-16T10:00:00.000Z',
        providerCode: 'insufficient_quota',
      });
      // The AI's own context is unchanged by the hooks.
      expect(getContext().actorType).toBe('ai');
    });
    const entries = (await activityOf(database, businessId)).filter((e) =>
      e.action.startsWith('ai.'),
    );
    expect(entries.map((e) => [e.action, e.actorType, e.actorUserId])).toEqual([
      ['ai.allowance_warning', 'system', null],
      ['ai.paused', 'system', null],
    ]);
    expect(entries[0]?.metadata).toEqual({
      level: 'warning',
      creditsUsed: 80_000,
      allowanceCredits: 100_000,
      periodStart: '2026-11-30T18:30:00.000Z',
    });
    expect(entries[1]?.metadata).toEqual({
      since: '2026-12-16T10:00:00.000Z',
      providerCode: 'insufficient_quota',
    });
  });

  it('notifies Owners and Admins once per level per month; a repeat writes nothing more', async () => {
    const other = await createTestBusiness(database, 'events-dedupe');
    const admin = await other.member('admin');
    const editor = await other.member('editor');
    const events = aiEventRecorder(database);
    const reached = {
      level: 'reached' as const,
      creditsUsed: 1,
      allowanceCredits: 1,
      periodStart: '2026-11-30T18:30:00.000Z',
      periodEnd: '2026-12-31T18:30:00.000Z',
    };
    for (let i = 0; i < 2; i += 1) {
      await asAi(
        database,
        other.businessId,
        other.owner,
        () => events.onAllowanceLevel?.(reached) ?? Promise.resolve(),
      );
    }
    const entries = await activityOf(database, other.businessId);
    expect(entries.map((e) => e.action)).toEqual(['business.created', 'ai.allowance_reached']);

    const notes = await asSystemTest(database, other.businessId, () =>
      getContext().db.notification.findMany({
        select: { membershipId: true, type: true, link: true },
      }),
    );
    expect(notes.map((n) => n.membershipId).sort()).toEqual(
      [other.owner.membershipId, admin.membershipId].sort(),
    );
    expect(notes.every((n) => n.type === 'ai.allowance_reached')).toBe(true);
    expect(notes[0]?.link).toBe(`/b/${other.businessId}/settings`);
    expect(notes.some((n) => n.membershipId === editor.membershipId)).toBe(false);
  });
});
