/**
 * Sends a large file to Meta as a stream (day 22; D32): the body is read piece by piece, only as fast as Meta
 * takes it, so a 200 MB video never sits in memory. `fetch` is not used here because it does not promise the
 * exact `Content-Length` Meta's upload address needs for a streamed body.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface UploadRequest {
  headers: Readonly<Record<string, string>>;
  body: AsyncIterable<Uint8Array>;
  contentLength: number;
  /** Nothing sent or received for this long: given up. */
  idleTimeoutMs: number;
}
export interface UploadResponse {
  status: number;
  headers: Headers;
  /** Meta's JSON; undefined when it is none. */
  body: unknown;
}
export type UploadTransport = (url: string, request: UploadRequest) => Promise<UploadResponse>;

const ANSWER_MAX_BYTES = 64 * 1024;

export const streamUpload: UploadTransport = (
  url,
  { headers, body, contentLength, idleTimeoutMs },
) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
    const source = Readable.from(body);
    let answered = false;
    const call = send(target, {
      method: 'POST',
      headers: { ...headers, 'Content-Length': String(contentLength) },
    });
    const fail = (error: unknown) => {
      source.destroy();
      call.destroy();
      reject(error instanceof Error ? error : new Error('upload failed'));
    };
    call.setTimeout(idleTimeoutMs, () => {
      fail(new Error('upload timed out'));
    });
    // Also after the last byte was sent, when `pipeline` no longer listens: Meta's answer may never come.
    call.on('error', fail);
    call.on('close', () => {
      if (!answered) fail(new Error('upload cut off'));
    });
    call.on('response', (response) => {
      answered = true;
      const parts: Buffer[] = [];
      let size = 0;
      response.on('data', (part: Buffer) => {
        size += part.length;
        if (size <= ANSWER_MAX_BYTES) parts.push(part);
      });
      response.on('error', fail);
      response.on('end', () => {
        // Refused before all was sent: the rest is not read any more.
        source.destroy();
        let json: unknown;
        try {
          json = JSON.parse(Buffer.concat(parts).toString('utf8'));
        } catch {
          json = undefined;
        }
        const received = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (typeof value === 'string') received.set(name, value);
        }
        call.destroy();
        resolve({ status: response.statusCode ?? 0, headers: received, body: json });
      });
    });
    pipeline(source, call).catch((error: unknown) => {
      if (!answered) fail(error);
    });
  });
