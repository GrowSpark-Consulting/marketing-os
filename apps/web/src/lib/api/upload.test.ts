import type { SignedUpload } from '@marketing-os/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, describeError, isUploadLinkExpired } from './errors';
import { isAbortError, putSignedUpload } from './upload';

/** A stand-in XHR that records the request and lets the test answer it. */
class FakeXhr {
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = undefined;
  status = 0;
  aborted = false;
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }
  answer(status: number) {
    this.status = status;
    this.onload?.();
  }
}

const upload = (overrides: Partial<SignedUpload> = {}): SignedUpload => ({
  url: 'https://storage.example.test/upload?signature=abc',
  method: 'PUT',
  headers: { 'Content-Type': 'application/pdf' },
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  ...overrides,
});

const file = new Blob(['%PDF-1.7'], { type: 'application/pdf' });

function start(signed = upload(), options: Parameters<typeof putSignedUpload>[2] = {}) {
  const xhr = new FakeXhr();
  const done = putSignedUpload(signed, file, options, () => xhr as unknown as XMLHttpRequest);
  return { xhr, done };
}

describe('putSignedUpload', () => {
  it('PUTs the file with exactly the signed headers and reports byte progress', async () => {
    const onProgress = vi.fn();
    const { xhr, done } = start(upload(), { onProgress });
    expect(xhr.method).toBe('PUT');
    expect(xhr.url).toBe('https://storage.example.test/upload?signature=abc');
    expect(xhr.headers).toEqual({ 'Content-Type': 'application/pdf' });
    expect(xhr.body).toBe(file);
    xhr.progress(4, 8);
    xhr.answer(200);
    await done;
    expect(onProgress.mock.calls).toEqual([[0.5], [1]]);
  });

  it('turns a 403 from storage into "the link expired" (ask for a new link)', async () => {
    const { xhr, done } = start();
    xhr.answer(403);
    const error = await done.catch((e: unknown) => e);
    expect(isUploadLinkExpired(error)).toBe(true);
    expect(describeError(error)).toMatch(/upload link has expired/);
  });

  it('refuses a link that has already expired without sending anything', async () => {
    const xhr = new FakeXhr();
    const error = await putSignedUpload(
      upload({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      file,
      {},
      () => xhr as unknown as XMLHttpRequest,
    ).catch((e: unknown) => e);
    expect(isUploadLinkExpired(error)).toBe(true);
    expect(xhr.method).toBe('');
  });

  it('reports a dropped connection and a storage outage', async () => {
    const dropped = start();
    dropped.xhr.onerror?.();
    const network = await dropped.done.catch((e: unknown) => e);
    expect(network).toBeInstanceOf(ApiRequestError);
    expect((network as ApiRequestError).code).toBe('NETWORK_ERROR');

    const outage = start();
    outage.xhr.answer(503);
    const unavailable = await outage.done.catch((e: unknown) => e);
    expect((unavailable as ApiRequestError).code).toBe('SERVICE_UNAVAILABLE');
  });

  it('cancels with the signal', async () => {
    const controller = new AbortController();
    const { xhr, done } = start(upload(), { signal: controller.signal });
    controller.abort();
    const error = await done.catch((e: unknown) => e);
    expect(xhr.aborted).toBe(true);
    expect(isAbortError(error)).toBe(true);
  });
});
