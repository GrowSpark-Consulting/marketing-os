/**
 * MSW handlers for Media Library routes (modules/media/media.ts).
 */
import type { MediaAsset, MediaFolder } from '@marketing-os/contracts';
import { http, HttpResponse } from 'msw';

const BASE = '*/api/v1/businesses/:businessId/media';

const folders: MediaFolder[] = [
  {
    id: '01950000-0000-7000-8000-000000000101',
    name: 'Campaigns',
    createdAt: '2026-12-10T09:00:00Z',
  },
];

/** A drawn picture, so the mock library shows something without a network. */
function picture(width: number, height: number, colour: string, text: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}"><rect width="100%" height="100%" fill="${colour}"/><text x="50%" y="50%" fill="white" font-family="sans-serif" font-size="${String(Math.round(width / 10))}" text-anchor="middle" dominant-baseline="middle">${text}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function image(
  id: string,
  fileName: string,
  [width, height]: readonly [number, number],
  colour: string,
  part: Partial<MediaAsset> = {},
): MediaAsset {
  const url = picture(width, height, colour, fileName.replace(/\.\w+$/, ''));
  return {
    id,
    kind: 'image',
    status: 'ready',
    fileName,
    contentType: fileName.endsWith('.png') ? 'image/png' : 'image/jpeg',
    sizeBytes: 180_000,
    width,
    height,
    durationMs: null,
    url,
    thumbnailUrl: url,
    altText: '',
    tags: [],
    folderId: null,
    failureReason: null,
    createdAt: '2026-12-14T10:00:00Z',
    updatedAt: '2026-12-14T10:01:00Z',
    ...part,
  };
}

/** For the campaign wizard: images Facebook takes, and some it does not. */
export const MOCK_IMAGES = {
  banner: '01950000-0000-7000-8000-000000000201',
  clinic: '01950000-0000-7000-8000-000000000202',
  smile: '01950000-0000-7000-8000-000000000203',
  logo: '01950000-0000-7000-8000-000000000204',
  poster: '01950000-0000-7000-8000-000000000205',
} as const;

function video(id: string, fileName: string, part: Partial<MediaAsset> = {}): MediaAsset {
  return {
    ...image(id, fileName, [1280, 720], '#242424'),
    kind: 'video',
    contentType: 'video/mp4',
    sizeBytes: 24_000_000,
    ...{ width: null, height: null, thumbnailUrl: null },
    url: `https://media.example.test/businesses/demo/media/${id}/original.mp4`,
    ...part,
  };
}

/** For a video ad: two that work, one still being prepared and one that was refused. */
export const MOCK_VIDEOS = {
  tour: '01950000-0000-7000-8000-000000000301',
  welcome: '01950000-0000-7000-8000-000000000302',
  fresh: '01950000-0000-7000-8000-000000000303',
  broken: '01950000-0000-7000-8000-000000000304',
} as const;

const SEED: readonly MediaAsset[] = [
  image(MOCK_IMAGES.clinic, 'clinic.jpg', [1080, 1080], '#0f6cbd'),
  image(MOCK_IMAGES.smile, 'smile.png', [1080, 1080], '#0e700e'),
  image(MOCK_IMAGES.logo, 'logo-small.png', [300, 300], '#8a3707'),
  image(MOCK_IMAGES.poster, 'poster.webp', [1080, 1350], '#5c2e91', { contentType: 'image/webp' }),
  {
    id: '01950000-0000-7000-8000-000000000201',
    kind: 'image',
    status: 'ready',
    fileName: 'hero-banner.png',
    contentType: 'image/png',
    sizeBytes: 245760,
    width: 1200,
    height: 628,
    durationMs: null,
    url: 'https://media.example.test/businesses/demo/media/01950000-0000-7000-8000-000000000201/original.png',
    thumbnailUrl:
      'https://media.example.test/businesses/demo/media/01950000-0000-7000-8000-000000000201/thumb-320.webp',
    altText: 'Summer campaign hero banner',
    tags: ['campaign', 'hero'],
    folderId: '01950000-0000-7000-8000-000000000101',
    failureReason: null,
    createdAt: '2026-12-12T10:00:00Z',
    updatedAt: '2026-12-12T10:01:00Z',
  },
  video(MOCK_VIDEOS.tour, 'clinic-tour.mp4'),
  video(MOCK_VIDEOS.welcome, 'welcome.mp4'),
  video(MOCK_VIDEOS.fresh, 'fresh.mp4', { status: 'processing', url: null }),
  video(MOCK_VIDEOS.broken, 'broken.mp4', {
    ...{ status: 'failed', url: null },
    failureReason: 'This file is not a video we can read.',
  }),
];
let assets: MediaAsset[] = [...SEED];
/** How long the worker takes with an uploaded video. */
const VIDEO_PREPARED_MS = 2_000;
/** Uploaded videos the worker is busy with, and since when. */
const preparing = new Map<string, number>();
function settleVideos(): void {
  for (const [id, since] of preparing) {
    if (Date.now() - since < VIDEO_PREPARED_MS) continue;
    preparing.delete(id);
    const url = `https://media.example.test/businesses/demo/media/${id}/original.mp4`;
    setMockMedia(id, { status: 'ready', url, updatedAt: new Date().toISOString() });
  }
}

export const getMockMedia = (id: string): MediaAsset | undefined =>
  assets.find((asset) => asset.id === id);
export function setMockMedia(id: string, part: Partial<MediaAsset>): void {
  assets = assets.map((asset) => (asset.id === id ? { ...asset, ...part } : asset));
}
export function resetMockMedia(): void {
  assets = [...SEED];
  preparing.clear();
}

export const mediaHandlers = [
  http.get(`${BASE}/tags`, () => {
    const tags = [...new Set(assets.flatMap((a) => a.tags))].sort((a, b) => a.localeCompare(b));
    return HttpResponse.json({ data: tags });
  }),

  http.get(`${BASE}/folders`, () => HttpResponse.json({ data: folders })),

  http.post(`${BASE}/folders`, async ({ request }) => {
    const body = (await request.json()) as { name: string };
    const exists = folders.some((f) => f.name.toLowerCase() === body.name.trim().toLowerCase());
    if (exists) {
      return HttpResponse.json(
        {
          error: {
            code: 'CONFLICT',
            message: 'A folder with this name already exists.',
            details: { reason: 'folder_exists' },
            requestId: 'req-mock-folder',
          },
        },
        { status: 409 },
      );
    }
    const created: MediaFolder = {
      id: `01950000-0000-7000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`,
      name: body.name.trim(),
      createdAt: new Date().toISOString(),
    };
    folders.push(created);
    return HttpResponse.json(created, { status: 201 });
  }),

  http.get(BASE, ({ request }) => {
    settleVideos();
    const url = new URL(request.url);
    const folderId = url.searchParams.get('folderId');
    const kind = url.searchParams.get('kind');
    const tag = url.searchParams.get('tag');
    const filtered = assets.filter((item) => {
      if (folderId && item.folderId !== folderId) return false;
      if (kind && item.kind !== kind) return false;
      if (tag && !item.tags.includes(tag)) return false;
      return true;
    });
    return HttpResponse.json({ data: filtered, nextCursor: null });
  }),

  http.get(`${BASE}/:mediaId`, ({ params }) => {
    settleVideos();
    const found = getMockMedia(String(params.mediaId));
    return found === undefined
      ? HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'req-mock-media' } },
          { status: 404 },
        )
      : HttpResponse.json(found);
  }),

  http.post(`${BASE}/uploads`, async ({ request }) => {
    const body = (await request.json()) as {
      fileName: string;
      contentType: string;
      sizeBytes: number;
      folderId?: string | null;
    };
    const id = `01950000-0000-7000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`;
    const now = new Date().toISOString();
    const media: MediaAsset = {
      id,
      kind: body.contentType.startsWith('video/') ? 'video' : 'image',
      status: 'uploading',
      fileName: body.fileName,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      width: null,
      height: null,
      durationMs: null,
      url: null,
      thumbnailUrl: null,
      altText: '',
      tags: [],
      folderId: body.folderId ?? null,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    assets = [media, ...assets];
    return HttpResponse.json(
      {
        media,
        upload: {
          url: `https://storage.example.test/upload/${id}`,
          method: 'PUT',
          headers: { 'Content-Type': body.contentType },
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        },
      },
      { status: 201 },
    );
  }),

  http.post(`${BASE}/:mediaId/complete`, ({ params }) => {
    const id = String(params.mediaId);
    const existing = assets.find((a) => a.id === id);
    if (!existing) {
      return HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'req-mock-media' } },
        { status: 404 },
      );
    }
    const updatedAt = new Date().toISOString();
    const updated: MediaAsset =
      existing.kind === 'video'
        ? { ...existing, status: 'processing', updatedAt }
        : {
            ...existing,
            status: 'ready',
            url: `https://media.example.test/businesses/demo/media/${id}/original.png`,
            thumbnailUrl: `https://media.example.test/businesses/demo/media/${id}/thumb-320.webp`,
            updatedAt,
          };
    if (updated.kind === 'video') preparing.set(id, Date.now());
    assets = assets.map((a) => (a.id === id ? updated : a));
    return HttpResponse.json(updated);
  }),

  http.patch(`${BASE}/:mediaId`, async ({ params, request }) => {
    const id = String(params.mediaId);
    const body = (await request.json()) as {
      altText?: string;
      tags?: string[];
      folderId?: string | null;
    };
    const existing = assets.find((a) => a.id === id);
    if (!existing) {
      return HttpResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'req-mock-media' } },
        { status: 404 },
      );
    }
    const updated: MediaAsset = {
      ...existing,
      ...(body.altText !== undefined ? { altText: body.altText } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      ...(body.folderId !== undefined ? { folderId: body.folderId } : {}),
      updatedAt: new Date().toISOString(),
    };
    assets = assets.map((a) => (a.id === id ? updated : a));
    return HttpResponse.json(updated);
  }),

  http.delete(`${BASE}/:mediaId`, ({ params }) => {
    const id = String(params.mediaId);
    assets = assets.filter((a) => a.id !== id);
    return new HttpResponse(null, { status: 204 });
  }),
];
