/**
 * Sending a file to object storage with a signed upload link (contracts shared/storage.ts, D20).
 *
 * The browser never sends a file through our API: a module route returns a `SignedUpload`, the file
 * is PUT straight to `upload.url` with exactly `upload.headers` (Content-Type is signed), and the
 * module route is told it is done. The browser sets Content-Length itself from the file; it is
 * signed too, so it must equal the size declared when asking for the link.
 *
 * XMLHttpRequest, not fetch: only XHR reports upload progress. Progress is the browser's own byte
 * count, never a server estimate.
 */
import type { SignedUpload } from '@marketing-os/contracts';
import { ApiRequestError } from './errors';

export type UploadProgressOptions = {
  /** 0–1, as the browser sends bytes. */
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
};

/** A factory, so tests can pass a fake. */
export type XhrFactory = () => XMLHttpRequest;

/**
 * PUTs `file` to the signed link. Resolves when storage accepts it. Rejects with an AbortError
 * when `signal` aborts, or an ApiRequestError:
 * - FORBIDDEN (403 from storage): the link expired or the file differs from what was declared.
 *   Ask the module route for a new link.
 * - NETWORK_ERROR: the connection dropped; the same link can be tried again until it expires.
 */
export function putSignedUpload(
  upload: SignedUpload,
  file: Blob,
  { onProgress, signal }: UploadProgressOptions = {},
  createXhr: XhrFactory = () => new XMLHttpRequest(),
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The upload was cancelled.', 'AbortError'));
      return;
    }
    if (Date.parse(upload.expiresAt) <= Date.now()) {
      reject(expiredError());
      return;
    }
    const xhr = createXhr();
    const onAbort = () => {
      xhr.abort();
    };
    const cleanUp = () => signal?.removeEventListener('abort', onAbort);

    xhr.open(upload.method, upload.url);
    for (const [name, value] of Object.entries(upload.headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      cleanUp();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(1);
        resolve();
      } else if (xhr.status === 403) {
        reject(expiredError());
      } else {
        reject(
          new ApiRequestError({
            status: xhr.status,
            code: xhr.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL',
            message: 'The file could not be uploaded. Please try again.',
            requestId: null,
          }),
        );
      }
    };
    xhr.onerror = () => {
      cleanUp();
      reject(
        new ApiRequestError({
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'The upload was interrupted. Check your connection and try again.',
          requestId: null,
        }),
      );
    };
    xhr.onabort = () => {
      cleanUp();
      reject(new DOMException('The upload was cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.send(file);
  });
}

function expiredError(): ApiRequestError {
  return new ApiRequestError({
    status: 403,
    code: 'FORBIDDEN',
    message: 'The upload link has expired. Choose the file again to get a new link.',
    details: { reason: 'upload_link_expired' },
    requestId: null,
  });
}

/** True for the AbortError of a cancelled upload or request. */
export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
