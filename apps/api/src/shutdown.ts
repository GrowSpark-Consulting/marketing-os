/**
 * Graceful shutdown: stop accepting connections, let in-flight requests finish, close the database,
 * Redis and Sentry clients, then exit. If requests are still open after `timeoutMs`, their
 * connections are destroyed and the process exits with code 1.
 *
 * Extracted from server.ts so it can be tested directly: Ctrl+C cannot be sent to a child
 * process reliably on Windows (process.kill(pid, 'SIGINT') terminates it at once).
 */
import type { Server } from 'node:http';
import type { Logger } from '@marketing-os/core';

export interface ShutdownOptions {
  server: Server;
  /** Closed in parallel after the server stops; a failing closer does not block exit. */
  closers: readonly (() => Promise<void>)[];
  logger: Logger;
  timeoutMs: number;
  exit: (code: number) => void;
}

export type Shutdown = (reason: string, exitCode: number) => Promise<void>;

export function createShutdown(options: ShutdownOptions): Shutdown {
  let running: Promise<void> | undefined;

  async function run(reason: string, exitCode: number): Promise<void> {
    const { server, logger } = options;
    logger.info({ reason }, 'shutting down');

    // An object, not a let: the timer callback mutates it, which control-flow narrowing cannot see.
    const state = { timedOut: false };
    const forceExit = setTimeout(() => {
      state.timedOut = true;
      logger.error({ timeoutMs: options.timeoutMs }, 'graceful shutdown timed out');
      server.closeAllConnections();
      options.exit(1);
    }, options.timeoutMs);
    forceExit.unref();

    // Stop accepting connections and wait for in-flight requests to finish.
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeIdleConnections();
    });
    if (state.timedOut) return;
    clearTimeout(forceExit);

    const results = await Promise.allSettled(options.closers.map((close) => close()));
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn({ err: result.reason }, 'error while closing a client');
      }
    }
    logger.info('shutdown complete');
    options.exit(exitCode);
  }

  return (reason, exitCode) => {
    running ??= run(reason, exitCode);
    return running;
  };
}
