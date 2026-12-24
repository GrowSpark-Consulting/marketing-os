import type { MediaAsset } from '@marketing-os/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UploadModule from '@/lib/api/upload';
import { ApiRequestError } from '@/lib/api/errors';
import { MediaPage } from './media-page';

const FOLDER_ID = '01950000-0000-7000-8000-000000000101';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  listFolders: vi.fn(),
  listTags: vi.fn(),
  createUpload: vi.fn(),
  completeUpload: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  createFolder: vi.fn(),
}));
const putSignedUpload = vi.hoisted(() => vi.fn());

const mockGetToken = () => Promise.resolve('test-token');

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken }),
}));

vi.mock('@/components/business/business-context', () => ({
  useBusiness: () => ({
    business: {
      id: '01950000-0000-7000-8000-000000000001',
      name: 'Acme Studio',
      role: 'owner',
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
    },
  }),
}));

vi.mock('@/lib/api/endpoints-media', () => ({ createMediaEndpoints: () => api }));
vi.mock('@/lib/api/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof UploadModule>()),
  putSignedUpload,
}));

function asset(number: number, change: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: `01950000-0000-7000-8000-${String(number).padStart(12, '0')}`,
    kind: 'image',
    status: 'ready',
    fileName: `photo-${String(number)}.png`,
    contentType: 'image/png',
    sizeBytes: 245760,
    width: 1200,
    height: 628,
    durationMs: null,
    url: 'https://media.example.test/original.png',
    thumbnailUrl: 'https://media.example.test/thumb-320.webp',
    altText: 'Hero banner',
    tags: ['hero'],
    folderId: FOLDER_ID,
    failureReason: null,
    createdAt: '2026-12-12T10:00:00Z',
    updatedAt: '2026-12-12T10:01:00Z',
    ...change,
  };
}
const waiting = { status: 'processing', url: null, thumbnailUrl: null } as const;

beforeEach(() => {
  for (const mock of [...Object.values(api), putSignedUpload]) mock.mockReset();
  api.listFolders.mockResolvedValue({
    data: [{ id: FOLDER_ID, name: 'Campaigns', createdAt: '2026-12-10T09:00:00Z' }],
  });
  api.listTags.mockResolvedValue({ data: ['hero'] });
  api.list.mockResolvedValue({ data: [], nextCursor: null });
  putSignedUpload.mockResolvedValue(undefined);
});

describe('MediaPage', () => {
  it('loads media and folders, each once', async () => {
    api.list.mockResolvedValue({ data: [asset(1)], nextCursor: null });
    render(<MediaPage />);
    expect(await screen.findByText('photo-1.png')).toBeDefined();
    expect(await screen.findByRole('option', { name: 'Campaigns' })).toBeDefined();
    expect(screen.getByLabelText('Upload files')).toBeDefined();
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.listFolders).toHaveBeenCalledTimes(1);
  });

  it('updates a file being prepared in place: no loading state, loaded pages stay', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValueOnce({ data: [asset(2, waiting)], nextCursor: 'next' });
    render(<MediaPage />);
    expect(await screen.findByText('Preparing')).toBeDefined();
    api.list.mockResolvedValueOnce({ data: [asset(1)], nextCursor: null });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('photo-1.png')).toBeDefined();

    // One failed read, then the finished file (only the first page comes back).
    api.list
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ data: [asset(2)], nextCursor: 'next' });
    const loadingSeen = vi.fn();
    const watch = new MutationObserver(() => {
      if (screen.queryByText('Loading media…')) loadingSeen();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await waitFor(
      () => {
        expect(screen.queryByText('Preparing')).toBeNull();
      },
      { timeout: 8_000 },
    );
    watch.disconnect();
    expect(loadingSeen).not.toHaveBeenCalled();
    expect(screen.getByText('photo-1.png')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  }, 15_000);

  it('declares the type by the extension when the browser gives none, then shows the file', async () => {
    const user = userEvent.setup();
    const upload = { url: 'https://storage.example.test/put', method: 'PUT', headers: {} };
    api.createUpload.mockResolvedValue({ media: asset(3), upload });
    api.completeUpload.mockResolvedValue(asset(3, { ...waiting, fileName: 'clip.mp4' }));
    render(<MediaPage />);
    await screen.findByText('No media yet');
    const file = new File(['x'], 'clip.mp4', { type: '' });
    await user.upload(screen.getByLabelText('Upload files'), file);

    expect(await screen.findByText('Uploaded')).toBeDefined();
    expect(api.createUpload.mock.calls[0]?.[1]).toEqual({
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 1,
      folderId: null,
    });
    expect(putSignedUpload.mock.calls[0]?.slice(0, 2)).toEqual([upload, file]);
    expect(within(screen.getByRole('list', { name: 'Media' })).getByText('clip.mp4')).toBeDefined();
  });

  it('says so when file storage is unavailable, and never shows the file as uploaded', async () => {
    const user = userEvent.setup();
    api.createUpload.mockRejectedValue(
      new ApiRequestError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable',
        requestId: 'req-1',
      }),
    );
    render(<MediaPage />);
    await screen.findByText('No media yet');
    await user.upload(
      screen.getByLabelText('Upload files'),
      new File(['x'], 'photo.png', { type: 'image/png' }),
    );
    expect(await screen.findByText('Upload failed')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try photo.png again' })).toBeDefined();
    expect(screen.queryByText('Uploaded')).toBeNull();
    expect(api.completeUpload).not.toHaveBeenCalled();
    expect(screen.getByText('No media yet')).toBeDefined();
  });
});
