import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MediaLibrary, type MediaLibraryProps } from './media-library';
import { ALL_MEDIA, type MediaAsset } from './media-model';

// Test fixtures only (UI types).
const ASSET: MediaAsset = {
  id: 'm1',
  kind: 'image',
  fileName: 'clinic-front.jpg',
  sizeBytes: 240_000,
  width: 1200,
  height: 800,
  status: 'ready',
  failureReason: null,
  thumbnailUrl: 'https://media.example/t/m1.webp',
  url: 'https://media.example/m1.jpg',
  altText: '',
  tags: ['clinic'],
  folderId: null,
  createdAt: '2026-12-17T05:00:00.000Z',
};
const VIDEO: MediaAsset = {
  ...ASSET,
  id: 'm2',
  kind: 'video',
  fileName: 'tour.mp4',
  status: 'processing',
  thumbnailUrl: null,
  url: null,
};
const BROKEN: MediaAsset = {
  ...ASSET,
  id: 'm3',
  fileName: 'fake.png',
  status: 'failed',
  failureReason: 'This file is not really an image.',
  thumbnailUrl: null,
  url: null,
};

function renderLibrary(props: Partial<MediaLibraryProps> = {}) {
  const callbacks = {
    onFiltersChange: vi.fn(),
    onLoadMore: vi.fn(() => Promise.resolve()),
    onUpload: vi.fn(() => Promise.resolve()),
    onSave: vi.fn(() => Promise.resolve()),
    onDelete: vi.fn(() => Promise.resolve()),
    onCreateFolder: vi.fn(() => Promise.resolve()),
  };
  render(
    <MediaLibrary
      state={{ status: 'ready', assets: [ASSET, VIDEO, BROKEN], hasMore: false }}
      folders={[{ id: 'f1', name: 'Diwali offer' }]}
      tags={['clinic', 'team']}
      filters={ALL_MEDIA}
      formats={[
        { label: 'JPEG', extension: '.jpg', mimeType: 'image/jpeg', kind: 'image', maxBytes: 1e7 },
      ]}
      business={{ locale: 'en-IN', timezone: 'Asia/Kolkata' }}
      canEdit
      canDelete
      {...callbacks}
      {...props}
    />,
  );
  return callbacks;
}

const grid = () => within(screen.getByRole('list', { name: 'Media' }));

describe('MediaLibrary', () => {
  it('shows each file with its state', () => {
    renderLibrary();
    const tile = grid().getByRole('button', { name: 'clinic-front.jpg' });
    expect(within(tile).getByText('No alt text')).toBeTruthy();
    expect(tile.querySelector('img')?.getAttribute('src')).toBe('https://media.example/t/m1.webp');
    expect(
      within(grid().getByRole('button', { name: 'tour.mp4, preparing' })).getByText('Video'),
    ).toBeTruthy();
    expect(grid().getByRole('button', { name: 'fake.png, not usable' })).toBeTruthy();
  });

  it('reports filter changes to the parent', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderLibrary();
    await user.click(screen.getByRole('button', { name: 'Videos' }));
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...ALL_MEDIA, kind: 'video' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Folder' }), 'f1');
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...ALL_MEDIA, folderId: 'f1' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tag' }), 'team');
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...ALL_MEDIA, tag: 'team' });
  });

  it('tells an empty library from no matches', () => {
    renderLibrary({ state: { status: 'ready', assets: [], hasMore: false } });
    expect(screen.getByText('No media yet')).toBeTruthy();
  });

  it('offers to clear filters when nothing matches', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderLibrary({
      state: { status: 'ready', assets: [], hasMore: false },
      filters: { ...ALL_MEDIA, kind: 'video' },
    });
    expect(screen.getByText('Nothing matches')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onFiltersChange).toHaveBeenCalledWith(ALL_MEDIA);
  });

  it('shows loading, and an error with retry', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderLibrary({ state: { status: 'error', message: 'Could not load your media.', onRetry } });
    expect(screen.getByRole('alert').textContent).toContain('Could not load your media.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('loads more pages', async () => {
    const user = userEvent.setup();
    const { onLoadMore } = renderLibrary({
      state: { status: 'ready', assets: [ASSET], hasMore: true },
    });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('edits alt text, tags and folder', async () => {
    const user = userEvent.setup();
    const { onSave } = renderLibrary();
    await user.click(grid().getByRole('button', { name: 'clinic-front.jpg' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);

    await user.type(screen.getByLabelText('Alt text'), 'Front desk of Smile Dental');
    const tags = screen.getByLabelText('Tags');
    await user.clear(tags);
    await user.type(tags, 'clinic, reception, Clinic');
    // The filter bar has a Folder select too; use the one in the dialog.
    await user.selectOptions(
      within(screen.getByRole('dialog')).getByRole('combobox', { name: 'Folder' }),
      'f1',
    );
    await user.click(save);
    expect(onSave).toHaveBeenCalledWith('m1', {
      altText: 'Front desk of Smile Dental',
      tags: ['clinic', 'reception'],
      folderId: 'f1',
    });
    expect((await screen.findByRole('status')).textContent).toBe('Saved.');
  });

  it('asks before deleting, and can keep the file', async () => {
    const user = userEvent.setup();
    const { onDelete } = renderLibrary();
    await user.click(grid().getByRole('button', { name: 'clinic-front.jpg' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('group', { name: 'Confirm delete' }).textContent).toContain(
      'cannot be brought back',
    );
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete file' }));
    expect(onDelete).toHaveBeenCalledWith('m1');
  });

  it('shows why a file was refused', async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(grid().getByRole('button', { name: 'fake.png, not usable' }));
    expect(screen.getByRole('alert').textContent).toBe('This file is not really an image.');
  });

  it('creates a folder and refuses a duplicate name', async () => {
    const user = userEvent.setup();
    const { onCreateFolder } = renderLibrary();
    await user.click(screen.getByRole('button', { name: 'New folder' }));
    await user.type(screen.getByLabelText('Folder name'), 'diwali offer');
    await user.click(screen.getByRole('button', { name: 'Create folder' }));
    expect(screen.getByText('A folder with this name already exists.')).toBeTruthy();
    expect(onCreateFolder).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Folder name'));
    await user.type(screen.getByLabelText('Folder name'), 'Team photos');
    await user.click(screen.getByRole('button', { name: 'Create folder' }));
    expect(onCreateFolder).toHaveBeenCalledWith('Team photos');
  });

  it('is read-only for a Viewer', async () => {
    const user = userEvent.setup();
    renderLibrary({ canEdit: false, canDelete: false });
    expect(screen.queryByLabelText('Upload files')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
    await user.click(grid().getByRole('button', { name: 'clinic-front.jpg' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Alt text').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
