/**
 * The `brain.write` job (Write with AI, Week 2 plan day 9; D17 item 7) on a real database with the
 * fake AI provider: the new draft supersedes the field's pending one and never the accepted value,
 * only accepted text is sent to the model, "nothing to write", the lock, re-runs, failures and
 * another business's lock.
 */
import { randomUUID } from 'node:crypto';
import { getContext } from '@marketing-os/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { brainWriteHandler } from './write.js';

const { database, provider, ai, createBusiness, as, run, base } = createBrainHarness('write');
const handler = brainWriteHandler({ ai });

afterEach(() => {
  provider.reset();
});
afterAll(() => database.close());

const accepted = (value: unknown, userId: string) => ({
  value,
  source: 'person',
  updatedAt: '2026-12-18T00:00:00.000Z',
  updatedByType: 'user',
  updatedByUserId: userId,
});

async function setUp(business: TestBusiness, fields: Record<string, unknown> = {}) {
  await as(business, () =>
    getContext().db.businessBrain.upsert({
      where: { businessId: business.businessId },
      create: { businessId: business.businessId, fields: fields as object },
      update: { fields: fields as object },
    }),
  );
}

async function lock(business: TestBusiness, fieldKey: string, instruction: string | null = null) {
  const jobId = `brain-write-${randomUUID()}`;
  const row = await as(business, () =>
    getContext().db.brainFieldWrite.create({
      data: {
        businessId: business.businessId,
        fieldKey,
        jobId,
        instruction,
        createdByUserId: business.userId,
      },
    }),
  );
  return { writeId: row.id, jobId };
}

const runWrite = (
  business: TestBusiness,
  write: { writeId: string; jobId: string },
  attempt?: { attemptsMade: number; maxAttempts: number },
) =>
  run<{ draft: { fieldKey: string; draftId: string; value: unknown } | null }>(
    handler,
    { ...base(business), writeId: write.writeId },
    attempt,
    write.jobId,
  );

const state = (business: TestBusiness) =>
  as(business, async () => {
    const db = getContext().db;
    const [brain, drafts, locks, activity] = await Promise.all([
      db.businessBrain.findFirst(),
      db.brainDraft.findMany({ orderBy: { createdAt: 'asc' } }),
      db.brainFieldWrite.findMany(),
      db.activityLog.findMany({ where: { action: 'brain.draft_written' } }),
    ]);
    return { brain, drafts, locks, activity };
  });

describe('brain.write', () => {
  it('writes a pending draft that supersedes the old one; the accepted value is untouched', async () => {
    const business = await createBusiness('draft');
    const fields = {
      'profile.tagline': accepted('Smiles for all', business.userId),
      'locations.city': accepted('Chennai', business.userId),
    };
    await setUp(business, fields);
    const old = await as(business, () =>
      getContext().db.brainDraft.create({
        data: {
          businessId: business.businessId,
          fieldKey: 'profile.tagline',
          value: 'SECRET-OLD-DRAFT',
          createdByType: 'ai',
        },
      }),
    );
    const write = await lock(business, 'profile.tagline', 'shorter');
    provider.answerJson({ value: 'Gentle care in Chennai' });

    const result = await runWrite(business, write);
    expect(result.draft).toEqual({
      fieldKey: 'profile.tagline',
      draftId: expect.any(String) as string,
      value: 'Gentle care in Chennai',
    });

    const after = await state(business);
    expect(after.brain?.fields).toEqual(fields);
    expect(after.drafts.map((d) => [d.id === old.id ? 'old' : 'new', d.status])).toEqual([
      ['old', 'superseded'],
      ['new', 'pending'],
    ]);
    expect(after.drafts[1]).toMatchObject({
      id: result.draft?.draftId,
      instruction: 'shorter',
      createdByType: 'ai',
      createdByUserId: business.userId,
      jobId: write.jobId,
    });
    expect(after.locks).toEqual([
      expect.objectContaining({
        id: write.writeId,
        active: false,
        releasedAt: expect.any(Date) as Date,
      }),
    ]);
    expect(after.activity).toEqual([
      expect.objectContaining({
        actorType: 'ai',
        entityId: result.draft?.draftId,
        reason: expect.stringContaining('Write with AI') as string,
      }),
    ]);

    // Only accepted text reached the model, the instruction as quoted data; the task is brain.write.
    const call = provider.calls[0];
    expect(call?.input).toContain('Chennai');
    expect(call?.input).toContain('<<<WISH>>>\nshorter\n<<<END WISH>>>');
    expect(call?.input).not.toContain('SECRET-OLD-DRAFT');
    const usage = await as(business, () => getContext().db.aiUsage.findMany());
    expect(usage.map((row) => [row.task, row.credits, row.jobId])).toEqual([
      ['brain.write', 1, write.jobId],
    ]);
  });

  it('"nothing to write": draft null, the earlier draft stays, the lock is released', async () => {
    const business = await createBusiness('nothing');
    await setUp(business);
    await as(business, () =>
      getContext().db.brainDraft.create({
        data: {
          businessId: business.businessId,
          fieldKey: 'profile.customers',
          value: 'Earlier draft',
          createdByType: 'ai',
        },
      }),
    );
    const write = await lock(business, 'profile.customers');
    provider.answerJson({ value: null });
    expect(await runWrite(business, write)).toEqual({ draft: null });
    const after = await state(business);
    expect(after.drafts.map((d) => d.status)).toEqual(['pending']);
    expect(after.locks[0]?.active).toBe(false);
  });

  it('a re-run of a finished job reports the same draft and calls the AI once', async () => {
    const business = await createBusiness('rerun');
    await setUp(business);
    const write = await lock(business, 'profile.differentiator');
    provider.answerJson({ value: 'Open on Sundays' });
    const first = await runWrite(business, write);
    const again = await runWrite(business, write);
    expect(again).toEqual(first);
    expect(provider.calls).toHaveLength(1);
    expect((await state(business)).drafts).toHaveLength(1);
  });

  it('keeps the lock while a retry is coming, releases it on the final failure', async () => {
    const business = await createBusiness('fail');
    await setUp(business);
    const write = await lock(business, 'profile.offerings');
    provider.failWith('unavailable', 'server_error');
    await expect(runWrite(business, write)).rejects.toThrow('SERVICE_UNAVAILABLE');
    expect((await state(business)).locks[0]?.active).toBe(true);
    await expect(runWrite(business, write, { attemptsMade: 4, maxAttempts: 5 })).rejects.toThrow(
      'SERVICE_UNAVAILABLE',
    );
    const after = await state(business);
    expect(after.locks[0]?.active).toBe(false);
    expect(after.drafts).toHaveLength(0);
  });

  it("never reads or releases another business's lock", async () => {
    const a = await createBusiness('iso-a');
    const b = await createBusiness('iso-b');
    const write = await lock(a, 'tone.wordsToUse');
    expect(await runWrite(b, write)).toEqual({ draft: null });
    expect((await state(a)).locks[0]?.active).toBe(true);
    expect(provider.calls).toHaveLength(0);
  });
});
