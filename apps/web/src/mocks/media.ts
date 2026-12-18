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

let assets: MediaAsset[] = [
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
];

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
    const updated: MediaAsset = {
      ...existing,
      status: 'ready',
      url: `https://media.example.test/businesses/demo/media/${id}/original.png`,
      thumbnailUrl:
        existing.kind === 'image'
          ? `https://media.example.test/businesses/demo/media/${id}/thumb-320.webp`
          : null,
      updatedAt: new Date().toISOString(),
    };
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
