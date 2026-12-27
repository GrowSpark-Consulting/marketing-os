/**
 * The ad account's image library (Week 3 plan day 18; D28): POST `act_{id}/adimages` with the file as
 * base64 in `bytes`, sent as multipart form data (Meta's "Ad Image" reference, Marketing API v27.0, read
 * 27 Dec 2026). The answer is `{ images: { <name>: { hash, url, … } } }`; an ad refers to the `hash`.
 *
 * One call, never retried here (the job that sends an image tries again itself). Meta documents neither
 * whether the same file twice gives the same hash nor whether another ad account may use it, so callers
 * keep the hash per file and ad account and send each file once.
 */
import { z } from 'zod';
import type { MetaClient } from './client.js';
import { MetaApiError } from './errors.js';

export const imageHashSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const answerSchema = z.object({
  images: z.record(z.string(), z.object({ hash: imageHashSchema })),
});

/** Sends one image; returns Meta's hash for it. */
export async function uploadAdImage(
  client: Pick<MetaClient, 'postForm'>,
  token: string,
  adAccountId: string,
  bytes: Uint8Array,
): Promise<string> {
  const body = await client.postForm(token, `act_${adAccountId}/adimages`, {
    bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  });
  const parsed = answerSchema.safeParse(body);
  const [image] = parsed.success ? Object.values(parsed.data.images) : [];
  if (image === undefined) {
    // 200 without a hash: not something we know. Tried again later, as an outage would be.
    throw new MetaApiError({
      kind: 'unavailable',
      httpStatus: 200,
      code: null,
      subcode: null,
      fbtraceId: null,
      tokenProblem: null,
      retryAfterSeconds: null,
    });
  }
  return image.hash;
}
