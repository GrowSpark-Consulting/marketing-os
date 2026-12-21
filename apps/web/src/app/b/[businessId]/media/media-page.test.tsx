import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MediaPage } from './media-page';

const { mockList, mockListFolders, mockListTags } = vi.hoisted(() => ({
  mockList: vi.fn(),
  mockListFolders: vi.fn(),
  mockListTags: vi.fn(),
}));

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

vi.mock('@/lib/api/endpoints-media', () => ({
  createMediaEndpoints: () => ({
    list: mockList,
    listFolders: mockListFolders,
    listTags: mockListTags,
    createUpload: vi.fn(),
    completeUpload: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    createFolder: vi.fn(),
  }),
}));

describe('MediaPage', () => {
  it('loads and renders media assets and folders from the API', async () => {
    mockListFolders.mockResolvedValue({
      data: [
        {
          id: '01950000-0000-7000-8000-000000000101',
          name: 'Campaigns',
          createdAt: '2026-12-10T09:00:00Z',
        },
      ],
    });
    mockListTags.mockResolvedValue({ data: ['hero'] });
    mockList.mockResolvedValue({
      data: [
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
          url: 'https://media.example.test/original.png',
          thumbnailUrl: 'https://media.example.test/thumb-320.webp',
          altText: 'Hero banner',
          tags: ['hero'],
          folderId: '01950000-0000-7000-8000-000000000101',
          failureReason: null,
          createdAt: '2026-12-12T10:00:00Z',
          updatedAt: '2026-12-12T10:01:00Z',
        },
      ],
      nextCursor: null,
    });

    render(<MediaPage />);

    await waitFor(() => {
      expect(screen.getByText('hero-banner.png')).toBeDefined();
    });
    expect(screen.getByLabelText('Upload files')).toBeDefined();
  });
});
