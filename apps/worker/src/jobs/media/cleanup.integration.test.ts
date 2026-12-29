/**
 * The media library in the worker against real PostgreSQL and MinIO (Week 2 plan day 12; D22): an
 * uploaded photo becomes public without its metadata, and the clean-up removes unfinished uploads
 * and the files of deleted items, never those of another business.
 */
import { randomUUIDv7 } from 'node:crypto';
import { MEDIA_FILE_TYPES } from '@marketing-os/contracts';
import { getContext } from '@marketing-os/core';
import { MEDIA_DELETED_FILES_KEPT_MS } from '@marketing-os/queue';
import {
  createS3Storage,
  storageConfigFromEnv,
  WRITE_PIECE_BYTES,
  type RangeStorage,
  type Storage,
  type StorageKey,
} from '@marketing-os/storage';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import { mediaCleanupHandler } from './cleanup.js';
import { MEDIA_FAILURES, mediaProcessHandler } from './process.js';

const { database, createBusiness, as, run, base } = createBrainHarness('media');
const config = storageConfigFromEnv(process.env);
if (config === undefined) throw new Error('STORAGE_ENDPOINT is not set (pnpm infra:up).');
const storage: Storage & RangeStorage = createS3Storage({ config });

afterAll(async () => {
  await database.close();
});

/** Creates the row and sends the file with the signed link, as the browser would. */
async function upload(
  business: TestBusiness,
  body: Uint8Array,
  contentType: 'image/jpeg' | 'video/mp4',
  status: 'uploading' | 'processing' = 'processing',
) {
  const id = randomUUIDv7();
  const key = await as(business, async () => {
    const signed = await storage.createUpload({
      area: 'media-incoming',
      objectId: id,
      name: 'incoming',
      contentType,
      sizeBytes: body.byteLength,
      allowed: MEDIA_FILE_TYPES,
    });
    const put = await fetch(signed.upload.url, {
      method: 'PUT',
      headers: signed.upload.headers,
      body: new Uint8Array(body),
    });
    expect(put.status).toBe(200);
    await getContext().db.mediaAsset.create({
      data: {
        id,
        businessId: business.businessId,
        kind: contentType === 'video/mp4' ? 'video' : 'image',
        status,
        fileName: 'photo',
        contentType,
        sizeBytes: body.byteLength,
        storageKey: signed.key,
        createdByUserId: business.userId,
      },
    });
    return signed.key;
  });
  return { id, incoming: key };
}

const find = (business: TestBusiness, id: string) =>
  as(business, () => getContext().db.mediaAsset.findFirstOrThrow({ where: { id } }));
const exists = async (business: TestBusiness, key: string) =>
  (await as(business, () => storage.head(key as StorageKey))) !== null;

/** Read as anyone would: the public address, no credentials. */
const openPublic = async (business: TestBusiness, key: string) =>
  fetch(
    await as(business, () => Promise.resolve().then(() => storage.publicUrl(key as StorageKey))),
  );

async function phonePhoto() {
  return sharp({ create: { width: 600, height: 400, channels: 3, background: '#2080c0' } })
    .withExif({
      IFD0: { Make: 'PhoneMaker' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 58/1 17/1' },
    })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
}

/** Two pieces and a bit; the place is at the end, as phones write it. */
function phoneVideo() {
  const box = (type: string, body: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(body.length + 8, 0);
    header.write(type, 4, 'latin1');
    return Buffer.concat([header, body]);
  };
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box('mdat', Buffer.alloc(2 * WRITE_PIECE_BYTES, 'film')),
    box('moov', box('udta', Buffer.from('+12.9716+077.5946/'))),
  ]);
}

/** The real storage, noting the private copies made in it. */
function watchCopies() {
  const copies: string[] = [];
  const watched: Storage & RangeStorage = {
    ...storage,
    copy: async (from, to) => {
      const key = await storage.copy(from, to);
      copies.push(key);
      return key;
    },
  };
  return { copies, watched };
}

describe('media.process with object storage', () => {
  it('publishes an upright photo without EXIF or GPS and removes the private upload', async () => {
    const business = await createBusiness('photo');
    const { id, incoming } = await upload(business, await phonePhoto(), 'image/jpeg');

    expect(await run(mediaProcessHandler({ storage }), { ...base(business), mediaId: id })).toEqual(
      { status: 'ready' },
    );

    const asset = await find(business, id);
    expect(asset).toMatchObject({ status: 'ready', width: 400, height: 600, failureReason: null });
    expect(await exists(business, incoming)).toBe(false);
    const response = await openPublic(business, asset.storageKey);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    const published = Buffer.from(await response.arrayBuffer());
    expect(published.toString('latin1')).not.toContain('PhoneMaker');
    expect((await sharp(published).metadata()).exif).toBeUndefined();
    const thumb = await openPublic(business, asset.thumbnailKey ?? '');
    expect(await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()).toMatchObject({
      format: 'webp',
      width: 320,
    });
  });

  it('publishes a video without the place it was taken, otherwise unchanged', async () => {
    const business = await createBusiness('video');
    const video = phoneVideo();
    const { id, incoming } = await upload(business, video, 'video/mp4');
    const { copies, watched } = watchCopies();

    expect(
      await run(mediaProcessHandler({ storage: watched }), { ...base(business), mediaId: id }),
    ).toEqual({ status: 'ready' });

    const asset = await find(business, id);
    expect(asset).toMatchObject({ status: 'ready', thumbnailKey: null, failureReason: null });
    expect(await exists(business, incoming)).toBe(false);
    expect(copies).toHaveLength(1);
    expect(await exists(business, copies[0] ?? '')).toBe(false);
    const response = await openPublic(business, asset.storageKey);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    const published = Buffer.from(await response.arrayBuffer());
    expect(published.length).toBe(video.length);
    expect(published.includes('+12.9716')).toBe(false);
    const filmEnds = video.indexOf('moov');
    expect(published.subarray(0, filmEnds).equals(video.subarray(0, filmEnds))).toBe(true);
  });

  it('removes the upload and its private copy when a video is damaged', async () => {
    const business = await createBusiness('damaged');
    const video = phoneVideo();
    const { id, incoming } = await upload(business, video.subarray(0, -5), 'video/mp4');
    const { copies, watched } = watchCopies();
    expect(
      await run(mediaProcessHandler({ storage: watched }), { ...base(business), mediaId: id }),
    ).toEqual({ status: 'failed' });
    expect(await find(business, id)).toMatchObject({ status: 'failed' });
    expect(copies).toHaveLength(1);
    for (const key of [incoming, ...copies]) expect(await exists(business, key)).toBe(false);
  });

  it('never publishes a file whose real type differs', async () => {
    const business = await createBusiness('wrong');
    const { id, incoming } = await upload(
      business,
      new TextEncoder().encode('%PDF-1.4 not a photo at all'),
      'image/jpeg',
    );
    await run(mediaProcessHandler({ storage }), { ...base(business), mediaId: id });
    expect(await find(business, id)).toMatchObject({ status: 'failed', thumbnailKey: null });
    expect(await exists(business, incoming)).toBe(false);
    expect(
      await exists(business, `businesses/${business.businessId}/media/${id}/original.jpg`),
    ).toBe(false);
  });
});

describe('media.cleanup', () => {
  it('removes an upload that was never completed', async () => {
    const business = await createBusiness('unfinished');
    const { id, incoming } = await upload(business, await phonePhoto(), 'image/jpeg', 'uploading');
    const job = { ...base(business), mediaId: id, stage: 'upload' };
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'expired' });
    expect((await find(business, id)).deletedAt).not.toBeNull();
    expect(await exists(business, incoming)).toBe(false);
    // Again after a crash: the same answer, no second activity entry.
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'expired' });
    const entries = await as(business, () =>
      getContext().db.activityLog.findMany({ where: { entityId: id } }),
    );
    expect(entries.map((entry) => entry.action)).toEqual(['media.upload_expired']);
  });

  it('leaves an upload that is being processed', async () => {
    const business = await createBusiness('busy');
    const { id, incoming } = await upload(business, await phonePhoto(), 'image/jpeg');
    expect(
      await run(mediaCleanupHandler({ storage }), {
        ...base(business),
        mediaId: id,
        stage: 'upload',
      }),
    ).toEqual({ outcome: 'kept' });
    expect(await exists(business, incoming)).toBe(true);
  });

  it('a day after the upload, fails an item that is still processing and removes both copies', async () => {
    const business = await createBusiness('stuck');
    const { id, incoming } = await upload(business, phoneVideo(), 'video/mp4');
    // As a worker that crashed twice leaves it.
    const copy = await as(business, () =>
      storage.copy(incoming, { area: 'media-incoming', objectId: id, name: 'checked-1' }),
    );
    const job = { ...base(business), mediaId: id, stage: 'stuck' };
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'failed' });
    expect(await find(business, id)).toMatchObject({
      status: 'failed',
      failureReason: MEDIA_FAILURES.not_processed,
    });
    for (const key of [incoming, copy]) expect(await exists(business, key)).toBe(false);

    // Again after a crash: nothing more to do, no second activity entry.
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'kept' });
    const entries = await as(business, () =>
      getContext().db.activityLog.findMany({ where: { entityId: id } }),
    );
    expect(entries.map((entry) => entry.action)).toEqual(['media.failed']);
  });

  it('a day after the upload, leaves an item that became ready as it is', async () => {
    const business = await createBusiness('ready');
    const { id } = await upload(business, await phonePhoto(), 'image/jpeg');
    await run(mediaProcessHandler({ storage }), { ...base(business), mediaId: id });
    const before = await find(business, id);
    expect(
      await run(mediaCleanupHandler({ storage }), {
        ...base(business),
        mediaId: id,
        stage: 'stuck',
      }),
    ).toEqual({ outcome: 'kept' });
    expect(await find(business, id)).toEqual(before);
    expect((await openPublic(business, before.storageKey)).status).toBe(200);
  });

  it('removes the public files 30 days after a delete, not before, and only for this business', async () => {
    const business = await createBusiness('deleted');
    const other = await createBusiness('other');
    const { id } = await upload(business, await phonePhoto(), 'image/jpeg');
    await run(mediaProcessHandler({ storage }), { ...base(business), mediaId: id });
    const { storageKey, thumbnailKey } = await find(business, id);
    const job = { ...base(business), mediaId: id, stage: 'files' };

    // Not deleted (or put back): the files stay.
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'kept' });
    const deletedAt = new Date();
    await as(business, () =>
      getContext().db.mediaAsset.update({ where: { id }, data: { deletedAt } }),
    );
    expect(await run(mediaCleanupHandler({ storage }), job)).toEqual({ outcome: 'kept' });

    const later = mediaCleanupHandler({
      storage,
      now: () => new Date(deletedAt.getTime() + MEDIA_DELETED_FILES_KEPT_MS),
    });
    expect(await run(later, { ...job, ...base(other) })).toEqual({ outcome: 'gone' });
    expect(await exists(business, storageKey)).toBe(true);
    expect(await run(later, job)).toEqual({ outcome: 'deleted' });
    expect(await exists(business, storageKey)).toBe(false);
    expect(await exists(business, thumbnailKey ?? '')).toBe(false);
  });
});
