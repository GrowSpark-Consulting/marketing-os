/**
 * Graceful shutdown, tested on the handler directly (works on every OS, including Windows where
 * Ctrl+C cannot be sent to a child process reliably). signals.e2e.test.ts sends real signals on
 * Linux and macOS.
 */
import { once } from 'node:events';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { createLogger } from '@marketing-os/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown.js';

const logger = createLogger({
  level: 'silent',
  destination: new Writable({
    write: (_chunk, _encoding, callback) => {
      callback();
    },
  }),
});

let current: Server | undefined;
afterEach(() => {
  current?.closeAllConnections();
  current?.close();
  current = undefined;
});

/** A server whose /slow route answers after `delayMs` and whose /hang route never answers. */
async function startServer(delayMs: number): Promise<{ server: Server; port: number }> {
  const started = createServer((req, res) => {
    if (req.url === '/hang') return;
    setTimeout(
      () => {
        res.end('done');
      },
      req.url === '/slow' ? delayMs : 0,
    );
  });
  current = started;
  started.listen(0, '127.0.0.1');
  await once(started, 'listening');
  return { server: started, port: (started.address() as AddressInfo).port };
}

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('createShutdown', () => {
  it('lets in-flight requests finish, closes clients, then exits 0', async () => {
    const { server, port } = await startServer(300);
    const order: string[] = [];
    const exit = vi.fn((code: number) => {
      order.push(`exit:${code}`);
    });
    const shutdown = createShutdown({
      server,
      closers: [
        () => Promise.resolve(void order.push('database')),
        () => Promise.resolve(void order.push('redis')),
      ],
      logger,
      timeoutMs: 5000,
      exit,
    });

    const inFlight = get(port, '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50)); // request reaches the server
    const done = shutdown('SIGINT', 0);

    await expect(inFlight).resolves.toEqual({ status: 200, body: 'done' });
    await done;
    expect(exit).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['database', 'redis', 'exit:0']);
  });

  it('refuses new connections once shutdown has started', async () => {
    const { server, port } = await startServer(300);
    const shutdown = createShutdown({
      server,
      closers: [],
      logger,
      timeoutMs: 5000,
      exit: () => undefined,
    });
    const inFlight = get(port, '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const done = shutdown('SIGTERM', 0);
    await expect(get(port, '/fast')).rejects.toThrow();
    await inFlight;
    await done;
  });

  it('runs only once when signalled twice', async () => {
    const { server } = await startServer(0);
    const exit = vi.fn();
    const closer = vi.fn(() => Promise.resolve());
    const shutdown = createShutdown({
      server,
      closers: [closer],
      logger,
      timeoutMs: 5000,
      exit,
    });
    await Promise.all([shutdown('SIGINT', 0), shutdown('SIGINT', 0), shutdown('SIGTERM', 0)]);
    expect(closer).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('still exits when a client fails to close', async () => {
    const { server } = await startServer(0);
    const exit = vi.fn();
    const shutdown = createShutdown({
      server,
      closers: [() => Promise.reject(new Error('redis already closed'))],
      logger,
      timeoutMs: 5000,
      exit,
    });
    await shutdown('SIGTERM', 0);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('forces exit 1 and drops connections when requests outlast the timeout', async () => {
    const { server, port } = await startServer(0);
    const exit = vi.fn();
    const closer = vi.fn(() => Promise.resolve());
    const shutdown = createShutdown({
      server,
      closers: [closer],
      logger,
      timeoutMs: 200,
      exit,
    });

    const hanging = get(port, '/hang');
    await new Promise((resolve) => setTimeout(resolve, 50));
    await shutdown('SIGTERM', 0);

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(closer).not.toHaveBeenCalled();
    await expect(hanging).rejects.toThrow();
  });
});
