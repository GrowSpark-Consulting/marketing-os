/** getMediaForAds against the real PostgreSQL: what is found, what is left out, and nothing written. */
import { randomUUID } from 'node:crypto';
import { getContext, runWithContext, type ExecutionContext } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getMediaForAds } from './ads.js';

const connectionString = process.env.DATABASE_URL ?? '';
if (connectionString === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}
const database = createDatabase({ connectionString });
afterAll(() => database.close());

const inBusiness = <T>(businessId: string, fn: (ctx: ExecutionContext) => Promise<T>) =>
  runWithContext(
    { requestId: `media-${randomUUID()}`, actorType: 'system', database, businessId },
    () => fn(getContext()),
  );

async function newBusiness(label: string): Promise<string> {
  const run = randomUUID().slice(0, 8);
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `media-${label}-${run}`,
    email: `media-${label}.${run}@example.com`,
    name: `Owner ${label}`,
  });
  const business = await database.identity.createBusinessWithOwner(user.id, {
    name: `Media ${label} ${run}`,
    slug: `media-${label}-${run}`,
  });
  return business.id;
}

type NewItem = {
  status?: 'uploading' | 'processing' | 'ready' | 'failed';
  contentType?: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  deletedAt?: Date;
};
function addItem(businessId: string, item: NewItem = {}): Promise<{ id: string; key: string }> {
  return inBusiness(businessId, async (ctx) => {
    const key = `businesses/${businessId}/media/${randomUUID()}/original`;
    const { id } = await ctx.db.mediaAsset.create({
      data: {
        businessId: ctx.requireBusinessId(),
        kind: item.contentType === 'video/mp4' ? 'video' : 'image',
        fileName: 'photo.jpg',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        storageKey: key,
        status: 'ready',
        width: 1080,
        height: 1080,
        ...item,
      },
      select: { id: true },
    });
    return { id, key };
  });
}

let mine: string;
let other: string;
beforeAll(async () => {
  [mine, other] = await Promise.all([newBusiness('mine'), newBusiness('other')]);
});
const ask = (ids: readonly string[], businessId = mine) =>
  inBusiness(businessId, (ctx) => getMediaForAds(ctx, ids));

describe('getMediaForAds', () => {
  it('gives exactly the agreed fields of an item', async () => {
    const { id, key } = await addItem(mine);
    expect(await ask([id])).toEqual([
      {
        id,
        mimeType: 'image/jpeg',
        width: 1080,
        height: 1080,
        sizeBytes: 1000,
        status: 'ready',
        storageKey: key,
      },
    ]);
  });

  it('gives only the items asked for, each once, in the order asked for', async () => {
    const [a, , c] = [await addItem(mine), await addItem(mine), await addItem(mine)];
    expect((await ask([c.id, a.id, c.id])).map(({ id }) => id)).toEqual([c.id, a.id]);
  });

  it('leaves out unknown, deleted and other businesses’ items', async () => {
    const found = await addItem(mine);
    const deleted = await addItem(mine, { deletedAt: new Date() });
    const theirs = await addItem(other);
    const ids = [randomUUID(), deleted.id, theirs.id, found.id];
    expect((await ask(ids)).map(({ id }) => id)).toEqual([found.id]);
    expect((await ask(ids, other)).map(({ id }) => id)).toEqual([theirs.id]);
  });

  it('gives an item that is not ready, or not an image Ads can use, with its state', async () => {
    const processing = await addItem(mine, { status: 'processing', width: null, height: null });
    const failed = await addItem(mine, { status: 'failed', width: null, height: null });
    const video = await addItem(mine, { contentType: 'video/mp4', width: null, height: null });
    const items = await ask([processing.id, failed.id, video.id]);
    expect(items.map(({ status, mimeType, width }) => [status, mimeType, width])).toEqual([
      ['processing', 'image/jpeg', null],
      ['failed', 'image/jpeg', null],
      ['ready', 'video/mp4', null],
    ]);
  });

  it.each([
    ['image/jpeg', 1200, 628, 245_760],
    ['image/png', 1080, 1920, 31_457_280],
    ['image/webp', 640, 640, 1],
    ['video/mp4', null, null, 209_715_200],
  ])(
    'gives the type, the dimensions and the file size of %s',
    async (contentType, width, height, sizeBytes) => {
      const { id } = await addItem(mine, { contentType, width, height, sizeBytes });
      const [item] = await ask([id]);
      expect(item).toMatchObject({ mimeType: contentType, width, height, sizeBytes });
    },
  );

  it('answers an empty list without a business or a query', async () => {
    const ctx = runWithContext({ requestId: 'none', actorType: 'system', database }, getContext);
    expect(await getMediaForAds(ctx, [])).toEqual([]);
    // With an ID, a context without a business is refused.
    await expect(getMediaForAds(ctx, [randomUUID()])).rejects.toThrow(/No business/);
  });

  it('changes nothing', async () => {
    const { id } = await addItem(mine);
    const read = () =>
      inBusiness(mine, (ctx) => ctx.db.mediaAsset.findFirstOrThrow({ where: { id } }));
    const before = await read();
    await ask([id]);
    expect(await read()).toEqual(before);
  });
});
