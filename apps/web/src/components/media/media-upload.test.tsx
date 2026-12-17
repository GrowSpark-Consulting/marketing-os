import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { UploadProgress } from '@/components/brain/brochure-upload';
import type { MediaFormat } from './media-model';
import { MediaUpload } from './media-upload';

const FORMATS: MediaFormat[] = [
  { label: 'PNG', extension: '.png', mimeType: 'image/png', kind: 'image', maxBytes: 10_000 },
  { label: 'MP4', extension: '.mp4', mimeType: 'video/mp4', kind: 'video', maxBytes: 100_000 },
];

const png = (name: string) => new File(['x'], name, { type: 'image/png' });

/** onUpload whose calls the test settles one by one. */
function controlledUpload() {
  const calls: {
    file: File;
    progress: UploadProgress;
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  const onUpload = vi.fn(
    (file: File, progress: UploadProgress) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ file, progress, resolve, reject });
      }),
  );
  const settle = async (index: number, outcome: 'resolve' | Error) => {
    await act(async () => {
      const call = calls[index];
      if (!call) throw new Error(`No upload call ${String(index)}`);
      if (outcome === 'resolve') call.resolve();
      else call.reject(outcome);
      await Promise.resolve();
    });
  };
  return { onUpload, calls, settle };
}

const row = (name: string) => {
  const item = screen.getByText(name).closest('li');
  if (!item) throw new Error(`No row for ${name}`);
  return within(item);
};

describe('MediaUpload', () => {
  it('lists the accepted types with their limits', () => {
    render(<MediaUpload formats={FORMATS} locale="en-IN" onUpload={vi.fn()} />);
    expect(screen.getByText(/PNG up to .*; MP4 up to/)).toBeTruthy();
  });

  it('uploads one file at a time, with real progress', async () => {
    const user = userEvent.setup();
    const { onUpload, calls, settle } = controlledUpload();
    render(<MediaUpload formats={FORMATS} locale="en-IN" onUpload={onUpload} />);
    await user.upload(screen.getByLabelText('Upload files'), [png('a.png'), png('b.png')]);

    expect(onUpload).toHaveBeenCalledTimes(1);
    expect(row('b.png').getByText('Waiting')).toBeTruthy();
    expect(row('a.png').queryByRole('progressbar')).toBeNull();

    act(() => {
      calls[0]?.progress.onProgress(0.4);
    });
    expect(row('a.png').getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');

    await settle(0, 'resolve');
    expect(row('a.png').getByText(/Uploaded/)).toBeTruthy();
    expect(onUpload).toHaveBeenCalledTimes(2);
    expect(calls[1]?.file.name).toBe('b.png');
  });

  it('refuses an unsupported file without uploading it', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onUpload = vi.fn();
    render(<MediaUpload formats={FORMATS} locale="en-IN" onUpload={onUpload} />);
    await user.upload(
      screen.getByLabelText('Upload files'),
      new File(['x'], 'notes.pdf', { type: 'application/pdf' }),
    );
    expect(onUpload).not.toHaveBeenCalled();
    expect(row('notes.pdf').getByText(/not a supported file/)).toBeTruthy();
  });

  it('cancels the running upload through its signal', async () => {
    const user = userEvent.setup();
    const { onUpload, calls, settle } = controlledUpload();
    render(<MediaUpload formats={FORMATS} locale="en-IN" onUpload={onUpload} />);
    await user.upload(screen.getByLabelText('Upload files'), png('a.png'));
    await user.click(screen.getByRole('button', { name: 'Cancel a.png' }));
    expect(calls[0]?.progress.signal.aborted).toBe(true);
    await settle(0, new DOMException('Aborted', 'AbortError'));
    expect(row('a.png').getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a failure and tries the same file again', async () => {
    const user = userEvent.setup();
    const { onUpload, settle } = controlledUpload();
    render(<MediaUpload formats={FORMATS} locale="en-IN" onUpload={onUpload} />);
    await user.upload(screen.getByLabelText('Upload files'), png('a.png'));
    await settle(0, new Error('network'));
    expect(row('a.png').getByRole('alert').textContent).toBe('Upload failed');

    await user.click(screen.getByRole('button', { name: 'Try a.png again' }));
    expect(onUpload).toHaveBeenCalledTimes(2);
    await settle(1, 'resolve');
    expect(row('a.png').getByText(/Uploaded/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Clear finished' }));
    expect(screen.queryByText('a.png')).toBeNull();
  });
});
