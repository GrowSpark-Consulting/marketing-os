/**
 * Video ads (Week 4 plan day 22; D32): choosing a video, sending it once per ad account, waiting for Facebook,
 * the thumbnail, and a campaign that waits for its video. The real app and jobs on the real database; Meta's
 * answers are recorded and the file goes nowhere. The stream itself: packages/connectors/meta videos.test.ts.
 */
import {
  adVideoThumbnailListSchema,
  campaignSchema,
  type Campaign,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { fixture, TEST_TOKEN, testMp4, type Recorded } from '@marketing-os/connector-meta/testing';
import type { UploadTransport } from '@marketing-os/connector-meta';
import { AD_VIDEO_CLAIM_MS, AD_VIDEO_GIVE_UP_MS, META_PUBLISH_FLAG } from '@marketing-os/gateway';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectError } from '../test/accounts-harness.js';
import {
  ACCOUNT,
  CAMPAIGN,
  CHENNAI,
  codes,
  createCampaignHarness,
  down,
  inr,
  refusedCodes,
  TARGETING,
  type Business,
  type Routes,
} from '../test/campaign-harness.js';

const downloads: string[] = [];
const harness = createCampaignHarness({
  files: {
    fetch: (url) => {
      downloads.push(String(url));
      return Promise.resolve({
        url: new URL(url),
        status: 200,
        contentType: 'image/jpeg',
        body: Buffer.from('still picture'),
      });
    },
  },
});
const { h, meta, connected, newBusiness, newDraft, save, read, setCap, activity, image, video } =
  harness;
afterAll(() => h.close());
vi.setConfig({ testTimeout: 60_000 });

const SECOND = 1000;
const VIDEO_AT_META = '5001001001';
const SUGGESTED = '6001001002';
const HASH = '02bee5277ec507b6fd0f9b9ff2f22d9c';
/** One answer for both the start and the end of an upload. */
const uploads: Recorded = {
  status: 200,
  body: {
    ...(fixture('video-upload-started').body as object),
    ...(fixture('video-upload-finished').body as object),
  },
};
const metaSays = (state: Recorded | Recorded[], more: Routes = {}) => {
  meta.setRoutes({
    ...TARGETING,
    [`POST act_${ACCOUNT}/video_ads`]: uploads,
    [`POST act_${ACCOUNT}/adimages`]: fixture('ad-image-uploaded'),
    [VIDEO_AT_META]: state,
    [`${VIDEO_AT_META}/thumbnails`]: fixture('video-thumbnails'),
    ...more,
  });
};
const PROCESSING = fixture('video-processing');
const READY = fixture('video-ready');

/** What arrived at the upload address, and what it does. */
const received: { offset: number; bytes: number }[] = [];
const taking =
  (most = Infinity): UploadTransport =>
  async (_url, { headers, body, contentLength }) => {
    const got = { offset: Number(headers.offset), bytes: 0 };
    received.push(got);
    for await (const piece of body) {
      got.bytes += piece.byteLength;
      if (got.bytes >= most) throw new Error('the line was cut');
    }
    expect(got.bytes).toBe(contentLength);
    return { status: 200, headers: new Headers(), body: { success: true } };
  };

let b: Awaited<ReturnType<typeof connected>>;
let other: Business;
let formId: string;
beforeAll(async () => {
  b = await connected();
  other = await newBusiness();
  await setCap(b, 1_000_000_000);
  formId = await harness.leadForm(b);
  await h.database.forBusiness(b.id).featureFlag.create({
    data: { businessId: b.id, key: META_PUBLISH_FLAG, enabled: true },
  });
}, 60_000);
beforeEach(async () => {
  await h.database.forBusiness(b.id).outboxEvent.updateMany({
    where: { sentAt: null },
    data: { sentAt: new Date() },
  });
  meta.publishing.platformEnabled = true;
  meta.video.upload = taking();
  received.length = 0;
  downloads.length = 0;
  metaSays(PROCESSING);
});

/** Time passes and the due jobs run. */
async function later(ms = 15 * SECOND): Promise<void> {
  h.clock.now = new Date(h.clock.now.getTime() + ms);
  await h.deliverEmails();
}
const TEXTS = {
  primaryText: 'See our new clinic.',
  headline: 'Free check-up',
  callToAction: 'sign_up',
};
const withVideo = (mediaId: string, thumbnail?: object) => ({
  format: 'single_video',
  video: { mediaId, ...(thumbnail === undefined ? {} : { thumbnail }) },
  ...TEXTS,
});
const adOf = (draft: CampaignDraft) => {
  const { ad } = draft.steps;
  const chosen = ad?.data.video;
  if (ad === undefined || !chosen) throw new Error('video missing');
  return { ...ad, video: chosen };
};
const rowOf = (mediaAssetId: string) =>
  h.database.forBusiness(b.id).metaAdVideo.findFirst({ where: { mediaAssetId } });
const patchAd = (draft: { id: string }, body: object) =>
  b.call('patch', `/campaign-drafts/${draft.id}/steps/ad`, body);
const thumbnails = (draft: { id: string }, ...as: Parameters<Business['call']>[3][]) =>
  b.call('get', `/campaign-drafts/${draft.id}/video-thumbnails`, undefined, ...as);
/** A video at Facebook, prepared. */
async function readyVideo(): Promise<{ draft: CampaignDraft; mediaId: string }> {
  const mediaId = await video(b);
  const draft = await newDraft(b);
  await save(b, draft, 'ad', withVideo(mediaId));
  await h.deliverEmails();
  metaSays(READY);
  await later();
  return { draft: await read(b, draft), mediaId };
}

describe('step 3 with a video', () => {
  it('waiting, processing, ready: with its length, its shape and a thumbnail', async () => {
    const mediaId = await video(b);
    const draft = await newDraft(b);
    const saved = adOf(await save(b, draft, 'ad', withVideo(mediaId)));
    expect(saved.video).toEqual({
      mediaId,
      thumbnail: null,
      videoStatus: 'waiting',
      reason: null,
      durationMs: null,
      width: null,
      height: null,
    });
    expect(codes(saved)).toEqual(['video.thumbnail:required']);
    const early = await thumbnails(draft);
    expectError(early, 409, 'CONFLICT');
    expect(early.body).toMatchObject({ error: { details: { reason: 'video_not_ready' } } });

    await h.deliverEmails();
    expect(received).toEqual([{ offset: 0, bytes: testMp4().byteLength }]);
    expect(adOf(await read(b, draft)).video).toMatchObject({
      videoStatus: 'processing',
      durationMs: 15_000,
      width: 1080,
      height: 1920,
    });
    // Still being prepared, then ready; the file is not sent again.
    await later();
    expect(adOf(await read(b, draft)).video.videoStatus).toBe('processing');
    metaSays(READY);
    await later();
    expect(adOf(await read(b, draft)).video.videoStatus).toBe('ready');
    expect(received).toHaveLength(1);
    const [entry] = (await activity(b, 'ads.video_uploaded')).filter(
      (a) => a.entity?.id === mediaId,
    );
    expect(entry).toMatchObject({ metadata: { adAccountExternalId: ACCOUNT } });

    const list = adVideoThumbnailListSchema.parse((await thumbnails(draft)).body);
    expect(list.data.map(({ id, preferred }) => [id, preferred])).toEqual([
      [SUGGESTED, true],
      ['6001001001', false],
    ]);
    const chosen = adOf(
      await save(b, draft, 'ad', {
        video: { mediaId, thumbnail: { source: 'suggested', id: SUGGESTED } },
      }),
    );
    expect(chosen.status).toBe('valid');
    // The same video saved without a thumbnail keeps it.
    const kept = adOf(await save(b, draft, 'ad', { video: { mediaId } }));
    expect(kept.video.thumbnail).toEqual({ source: 'suggested', id: SUGGESTED });
    const { checklist } = await save(b, draft, 'campaign', CAMPAIGN);
    expect(checklist?.items.find((i) => i.key === 'video')).toMatchObject({ status: 'pass' });
    expect(checklist?.items.some((i) => i.key === 'images')).toBe(false);
    // Another video needs its own.
    const changed = adOf(await save(b, draft, 'ad', { video: { mediaId: await video(b) } }));
    expect(changed.video.thumbnail).toBeNull();
    // Neither the token nor Meta's upload address is logged.
    expect(h.logs.join('\n')).not.toContain(TEST_TOKEN);
    expect(h.logs.join('\n')).not.toContain('rupload');
  });

  it('refuses a video or a thumbnail that is not there, and saves nothing', async () => {
    const { draft, mediaId } = await readyVideo();
    const foreign = await video(other);
    for (const [body, code] of [
      [{ video: { mediaId: foreign } }, 'video.mediaId:unknown_media'],
      [
        { video: { mediaId, thumbnail: { source: 'media', mediaId: await image(other) } } },
        'video.thumbnail.mediaId:unknown_media',
      ],
      [
        { video: { mediaId, thumbnail: { source: 'suggested', id: '1' } } },
        'video.thumbnail.id:unknown_thumbnail',
      ],
    ] as const) {
      const res = await patchAd(draft, body);
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(refusedCodes(res)).toEqual([code]);
    }
    expectError(await patchAd(draft, { video: { mediaId: 'x' } }), 400, 'VALIDATION_ERROR');
    expect(adOf(await read(b, draft)).video).toMatchObject({ mediaId, thumbnail: null });
    expect(await h.database.forBusiness(other.id).metaAdVideo.count()).toBe(0);
  });

  it('thumbnails: not for a Viewer or another business; Meta down is a clear 503', async () => {
    const { draft } = await readyVideo();
    expectError(await thumbnails(draft, b.viewer), 403, 'FORBIDDEN');
    const path = `/campaign-drafts/${draft.id}/video-thumbnails`;
    expectError(await other.call('get', path), 404, 'NOT_FOUND');
    expectError(await b.call('get', '/campaign-drafts/x/video-thumbnails'), 404, 'NOT_FOUND');
    // Another video than any list kept from before.
    const row = await h.database.forBusiness(b.id).metaAdVideo.findFirst({
      where: { mediaAssetId: adOf(draft).video.mediaId },
    });
    await h.database.forBusiness(b.id).metaAdVideo.updateMany({
      where: { id: row?.id ?? '' },
      data: { metaVideoId: '5009' },
    });
    metaSays(READY, { '5009/thumbnails': down });
    expectError(await thumbnails(draft), 503, 'SERVICE_UNAVAILABLE');
    const none = await newDraft(b);
    expectError(await thumbnails(none), 409, 'CONFLICT');
  });
});

describe('sending the video', () => {
  it('once per ad account, however many drafts use it', async () => {
    const { mediaId, draft } = await readyVideo();
    await save(b, draft, 'ad', { video: { mediaId } });
    const second = await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    expect(adOf(second).video.videoStatus).toBe('ready');
    await later();
    expect(received).toHaveLength(1);
  });

  it('goes on where a cut line stopped', async () => {
    const mediaId = await video(b);
    const size = testMp4().byteLength;
    meta.video.upload = taking(1);
    const draft = await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    await h.deliverEmails();
    expect(adOf(await read(b, draft)).video.videoStatus).toBe('waiting');
    meta.video.upload = taking();
    // Meta has the first 100 bytes.
    metaSays(fixture('video-uploading'));
    await later(60 * SECOND);
    expect(received.at(-1)).toEqual({ offset: 100, bytes: size - 100 });
    expect(adOf(await read(b, draft)).video.videoStatus).toBe('processing');
  });

  it('two jobs never send the same file; one left by a crash is taken over', async () => {
    const mediaId = await video(b);
    await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    await h.database.forBusiness(b.id).metaAdVideo.updateMany({
      where: { mediaAssetId: mediaId },
      data: { status: 'uploading', claimedBy: 'another', claimedAt: h.clock.now },
    });
    await h.deliverEmails();
    expect(received).toEqual([]);
    await later(AD_VIDEO_CLAIM_MS + SECOND);
    expect(received).toHaveLength(1);
  });

  it('an outage is tried again for a day, then given up with a reason', async () => {
    const mediaId = await video(b);
    const draft = await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    metaSays(PROCESSING, { [`POST act_${ACCOUNT}/video_ads`]: down });
    await h.deliverEmails();
    expect(await rowOf(mediaId)).toMatchObject({ status: 'waiting', troubles: 1, claimedBy: null });
    await later(60 * SECOND);
    expect(await rowOf(mediaId)).toMatchObject({ status: 'waiting', troubles: 2 });
    const before = h.clock.now;
    await later(AD_VIDEO_GIVE_UP_MS);
    h.clock.now = before;
    const { video: failed } = adOf(await read(b, draft));
    expect(failed.videoStatus).toBe('failed');
    expect(failed.reason).toContain('within a day');
  });

  it('too short: said at once, and nothing is sent', async () => {
    const mediaId = await video(b, {}, testMp4({ durationMs: 400 }));
    const draft = await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    meta.setRoutes({});
    await h.deliverEmails();
    expect(adOf(await read(b, draft)).video).toMatchObject({
      videoStatus: 'failed',
      reason: 'This video is shorter than 1 second. Choose a longer one.',
    });
    expect(received).toEqual([]);
    expect(meta.requests()).toEqual([]);
  });

  it('Facebook cannot use it: our words, logged, and picking it again tries once more', async () => {
    const mediaId = await video(b);
    const draft = await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    await h.deliverEmails();
    metaSays(fixture('video-failed'));
    await later();
    const failed = adOf(await read(b, draft));
    expect(failed.video.videoStatus).toBe('failed');
    expect(codes(failed)).toContain('video.mediaId:video_failed');
    expect(failed.video.reason).toContain('Export it again as MP4');
    expect(JSON.stringify(failed)).not.toContain('Unsupported Video Format');
    expect((await activity(b, 'ads.video_failed')).some((a) => a.entity?.id === mediaId)).toBe(
      true,
    );
    // Another text does not send it again; picking it does.
    await save(b, draft, 'ad', { headline: 'New' });
    await later();
    expect(received).toHaveLength(1);
    metaSays(PROCESSING);
    await save(b, draft, 'ad', { video: { mediaId } });
    await h.deliverEmails();
    expect(received).toHaveLength(2);
    expect(adOf(await read(b, draft)).video.videoStatus).toBe('processing');
  });

  it('an upload that expired starts again by itself', async () => {
    const mediaId = await video(b);
    await save(b, await newDraft(b), 'ad', withVideo(mediaId));
    await h.deliverEmails();
    metaSays(fixture('video-expired'));
    await later();
    expect(await rowOf(mediaId)).toMatchObject({ status: 'waiting', metaVideoId: null });
    metaSays(PROCESSING);
    await later(60 * SECOND);
    expect(received.map(({ offset }) => offset)).toEqual([0, 0]);
    expect(await rowOf(mediaId)).toMatchObject({ status: 'processing' });
  });
});

describe('a campaign with a video', () => {
  let made = 0;
  /** Meta makes whatever it is asked for. */
  function publishing(state: Recorded): void {
    made += 1;
    const id = (n: number) => `12030${String(made).padStart(6, '0')}${String(n)}`;
    const edges = ['campaigns', 'adsets', 'adcreatives', 'ads'];
    const names = ['campaign-created', 'ad-set-created', 'ad-creative-created', 'ad-created'];
    metaSays(state, {
      [`act_${ACCOUNT}`]: fixture('ad-account-active'),
      [`act_${ACCOUNT}/insights`]: fixture('list-empty'),
      ...Object.fromEntries(
        edges.map((edge, i) => {
          const answer = fixture(names[i] ?? '');
          return [
            `POST act_${ACCOUNT}/${edge}`,
            { ...answer, body: { ...(answer.body as object), id: id(i) } },
          ];
        }),
      ),
      ...Object.fromEntries(edges.map((_, i) => [`POST ${id(i)}`, fixture('object-changed')])),
      [id(3)]: fixture('ad-in-review'),
    });
  }
  const creatives = () =>
    meta
      .requests()
      .filter((r) => r.method === 'POST' && r.url.pathname.endsWith('/adcreatives'))
      .map((r) => JSON.parse(r.form?.get('object_story_spec') ?? '{}') as { video_data?: object });
  /** Everything filled in; the thumbnail comes from the media library, so no video is needed at Meta yet. */
  async function filled(mediaId: string, thumbnail?: object): Promise<CampaignDraft> {
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    await save(b, draft, 'ad_set', { locations: [CHENNAI], budget: inr(50_000) });
    await save(b, draft, 'lead_collection', { method: 'instant_form', leadFormId: formId });
    const own = { source: 'media', mediaId: await image(b, { width: 1080, height: 1920 }) };
    const done = await save(b, draft, 'ad', withVideo(mediaId, thumbnail ?? own));
    expect(done.checklist?.items.filter((i) => i.status === 'fail')).toEqual([]);
    return done;
  }
  async function submit(draft: CampaignDraft): Promise<Campaign> {
    const { version } = draft;
    const res = await b.call('post', `/campaign-drafts/${draft.id}/submit`, { version }, b.owner);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    return campaignSchema.parse(res.body);
  }
  const get = async (c: { id: string }) =>
    campaignSchema.parse((await b.call('get', `/campaigns/${c.id}`)).body);

  it('submit waits until the video is ready, then goes on by itself', async () => {
    const mediaId = await video(b);
    const draft = await filled(mediaId);
    expect(draft.checklist?.items.find((i) => i.key === 'video')?.status).toBe('warning');
    publishing(PROCESSING);
    const campaign = await submit(draft);
    await h.deliverEmails();
    const waiting = await get(campaign);
    expect(waiting).toMatchObject({ status: 'waiting_for_images', inProgress: true });
    expect(waiting.statusText).toContain('prepared the video');
    await later();
    expect((await get(campaign)).status).toBe('waiting_for_images');
    expect(creatives()).toEqual([]);

    publishing(READY);
    await later(60 * SECOND);
    await h.deliverEmails();
    expect((await get(campaign)).status).toBe('active');
    expect(creatives()).toEqual([
      expect.objectContaining({
        video_data: expect.objectContaining({
          video_id: VIDEO_AT_META,
          image_hash: HASH,
          title: 'Free check-up',
        }) as unknown,
      }),
    ]);
    expect(received).toHaveLength(1);
  });

  it('with one of Facebook’s thumbnails: downloaded once, and sent to the image library', async () => {
    const { mediaId } = await readyVideo();
    const suggested = { source: 'suggested', id: SUGGESTED };
    for (let i = 0; i < 2; i += 1) {
      const draft = await filled(mediaId, suggested);
      publishing(READY);
      const campaign = await submit(draft);
      await h.deliverEmails();
      expect((await get(campaign)).status).toBe('active');
      expect(creatives()[0]?.video_data).toMatchObject({ image_hash: HASH });
    }
    expect(downloads).toEqual(['https://scontent.xx.fbcdn.net/v/t15.5256-10/second.jpg']);
  });

  it('Facebook cannot use the video: the campaign stops with the reason, nothing is made', async () => {
    const draft = await filled(await video(b));
    publishing(PROCESSING);
    const campaign = await submit(draft);
    await h.deliverEmails();
    publishing(fixture('video-failed'));
    await later();
    await h.deliverEmails();
    const stopped = await get(campaign);
    expect(stopped).toMatchObject({ status: 'failed', problem: { code: 'video_failed' } });
    expect(stopped.problem?.message).toContain('Export it again as MP4');
    const makes = meta.requests().filter((r) => /\/(?:campaigns|ads)$/.test(r.url.pathname));
    expect(makes.filter((r) => r.method === 'POST')).toEqual([]);
  });
});
