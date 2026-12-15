/**
 * Starts the real API process (src/server.ts) and sends SIGINT and SIGTERM to it.
 * Skipped on Windows: there, process.kill(pid, 'SIGINT') terminates the child without running
 * its handlers, so Ctrl+C cannot be simulated. shutdown.test.ts covers the handler on every OS,
 * and CI (Linux) runs this test.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const apiDir = fileURLToPath(new URL('..', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

interface RunResult {
  exitCode: number | null;
  messages: string[];
}

async function runAndSignal(signal: NodeJS.Signals): Promise<RunResult> {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--conditions=@marketing-os/source', '--import', 'tsx', 'src/server.ts'],
    {
      cwd: apiDir,
      env: { ...process.env, API_PORT: String(port), LOG_LEVEL: 'info', SENTRY_DSN: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const messages: string[] = [];
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));

  return new Promise<RunResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`API did not start and stop in time. stderr:\n${stderr}`));
    }, 20_000);

    let buffered = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        const message = (JSON.parse(line) as { msg?: string }).msg ?? '';
        messages.push(message);
        if (message.startsWith('API listening')) child.kill(signal);
      }
    });
    child.on('exit', (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, messages });
    });
  });
}

describe.skipIf(process.platform === 'win32')('API process signals (e2e)', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)(
    'shuts down gracefully on %s and exits 0',
    async (signal) => {
      const result = await runAndSignal(signal);
      expect(result.messages).toContain('shutting down');
      expect(result.messages).toContain('shutdown complete');
      expect(result.exitCode).toBe(0);
    },
    30_000,
  );
});
