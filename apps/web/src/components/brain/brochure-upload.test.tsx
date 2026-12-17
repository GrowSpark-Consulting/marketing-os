import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { BrochureUpload, type BrochureUploadProps, type UploadProgress } from './brochure-upload';

// Sample limits for the tests only. The real list comes from Dev A's contract (item 10).
const FORMATS = [
  { label: 'PDF', extension: '.pdf', mimeType: 'application/pdf' },
  { label: 'TXT', extension: '.txt', mimeType: 'text/plain' },
] as const;

const pdf = (name = 'brochure.pdf', size = 2048) =>
  new File([new Uint8Array(size)], name, { type: 'application/pdf' });

type Call = {
  file: File;
  progress: UploadProgress;
  resolve: () => void;
  reject: (error: Error) => void;
};

function controlledUpload() {
  const calls: Call[] = [];
  const onUpload = vi.fn(
    (file: File, progress: UploadProgress) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ file, progress, resolve, reject });
      }),
  );
  const call = (index: number): Call => {
    const found = calls[index];
    if (!found) throw new Error(`No upload call ${String(index)}`);
    return found;
  };
  const settle = async (index: number, outcome: 'resolve' | Error) => {
    await act(async () => {
      if (outcome === 'resolve') call(index).resolve();
      else call(index).reject(outcome);
      await Promise.resolve();
    });
  };
  return { onUpload, call, settle };
}

function renderUpload(props: Partial<BrochureUploadProps> = {}) {
  return render(
    <BrochureUpload
      formats={FORMATS}
      maxBytes={10 * 1024 * 1024}
      locale="en-IN"
      onUpload={vi.fn(() => Promise.resolve())}
      {...props}
    />,
  );
}

const input = () => screen.getByLabelText<HTMLInputElement>('Choose a brochure');

describe('BrochureUpload', () => {
  it('lists the accepted formats and size limit it was given', () => {
    renderUpload();
    expect(screen.getByText('PDF or TXT, up to 10 MB.')).toBeTruthy();
    expect(input().accept).toBe('.pdf,application/pdf,.txt,text/plain');
  });

  it('shows the file name, size and progress while uploading, then success', async () => {
    const user = userEvent.setup();
    const { onUpload, call, settle } = controlledUpload();
    renderUpload({ onUpload });

    await user.upload(input(), pdf('menu.pdf', 1536));
    expect(onUpload).toHaveBeenCalledTimes(1);
    const status = screen.getByRole('status', { name: 'Uploading menu.pdf' });
    expect(within(status).getByText('1.5 kB')).toBeTruthy();
    // No progress event yet: no number is invented.
    expect(within(status).queryByRole('progressbar')).toBeNull();

    act(() => {
      call(0).progress.onProgress(0.42);
    });
    const bar = within(status).getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(within(status).getByText('42%')).toBeTruthy();

    await settle(0, 'resolve');
    expect(screen.getByText('menu.pdf uploaded.')).toBeTruthy();
  });

  it('refuses a file of another type or over the limit, without uploading it', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onUpload = vi.fn();
    renderUpload({ onUpload, maxBytes: 1024 });

    await user.upload(input(), new File(['x'], 'photo.png', { type: 'image/png' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'photo.png is not a supported file. Choose a PDF or TXT file.',
    );
    await user.upload(input(), pdf('big.pdf', 4096));
    expect(screen.getByRole('alert').textContent).toBe('big.pdf is 4 kB. The limit is 1 kB.');
    expect(onUpload).not.toHaveBeenCalled();
  });

  it('shows a failure and retries the same file', async () => {
    const user = userEvent.setup();
    const { onUpload, settle } = controlledUpload();
    renderUpload({ onUpload });

    await user.upload(input(), pdf('menu.pdf'));
    await settle(
      0,
      new ApiRequestError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'offline',
        requestId: null,
      }),
    );
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/Cannot reach Marketing OS/)).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(onUpload).toHaveBeenCalledTimes(2);
    expect(onUpload.mock.calls[1]?.[0].name).toBe('menu.pdf');
    await settle(1, 'resolve');
    expect(screen.getByText('menu.pdf uploaded.')).toBeTruthy();
  });

  it('starts one upload at a time: the picker is disabled while uploading', async () => {
    const user = userEvent.setup();
    const { onUpload, settle } = controlledUpload();
    renderUpload({ onUpload });

    await user.upload(input(), pdf('one.pdf'));
    expect(input().disabled).toBe(true);
    await user.upload(input(), pdf('two.pdf'));
    expect(onUpload).toHaveBeenCalledTimes(1);
    await settle(0, 'resolve');
  });

  it('cancels an upload through the abort signal', async () => {
    const user = userEvent.setup();
    const { onUpload, call, settle } = controlledUpload();
    renderUpload({ onUpload });

    await user.upload(input(), pdf('menu.pdf'));
    await user.click(screen.getByRole('button', { name: 'Cancel upload' }));
    expect(call(0).progress.signal.aborted).toBe(true);
    await settle(0, new DOMException('Aborted', 'AbortError'));
    expect(screen.getByText('Upload cancelled.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input().disabled).toBe(false);
  });

  it('is unavailable when disabled (for example a member without edit rights)', () => {
    renderUpload({ disabled: true });
    expect(input().disabled).toBe(true);
  });
});
