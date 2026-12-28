/**
 * The ONE place the Ads code asks Developer B's media library (D22, D28), through her `getMediaForAds`: this
 * business only, read-only. media-read.test.ts fails if a file of this package reads her tables itself.
 *
 * What stays with Ads: whether Meta takes the image (JPG or PNG, size, shape, ready) is decided in
 * ad-rules.ts. `storageKey` is for the worker that sends the file; it never leaves the server.
 */
import { getContext } from '@marketing-os/core';
import { getMediaForAds } from '@marketing-os/media';
import type { AdMedia } from './ad-rules.js';

/** What the media library says about these items of the current business; deleted ones are left out. */
export async function readAdMedia(
  ids: readonly string[],
): Promise<Map<string, AdMedia & { storageKey: string }>> {
  if (ids.length === 0) return new Map();
  const media = await getMediaForAds(getContext(), ids);
  return new Map(
    media.map(({ id, mimeType, ...item }) => [
      id,
      { ...item, contentType: mimeType, kind: mimeType.startsWith('video/') ? 'video' : 'image' },
    ]),
  );
}
