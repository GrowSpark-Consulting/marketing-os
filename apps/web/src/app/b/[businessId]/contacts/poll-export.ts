import type { ContactExport } from '@marketing-os/contracts';
import { isTransient } from '@/lib/api/errors';
import { sleep } from '@/lib/api/jobs';

/** How often a running export is read (the contract: poll while queued or running). */
export const EXPORT_POLL_MS = 2_000;

/**
 * Reads the export until it is completed or failed; null when `signal` aborts. A moment without the
 * API or the network does not fail the export: the job goes on, so it is read again.
 */
export async function pollExport(
  created: ContactExport,
  read: (exportId: string) => Promise<ContactExport>,
  signal: AbortSignal,
  intervalMs = EXPORT_POLL_MS,
): Promise<ContactExport | null> {
  // A function, so it is read again after each await.
  const stopped = () => signal.aborted;
  let current = created;
  while (current.status === 'queued' || current.status === 'running') {
    await sleep(intervalMs, signal);
    if (stopped()) return null;
    try {
      current = await read(current.id);
    } catch (error) {
      if (stopped()) return null;
      if (!isTransient(error)) throw error;
    }
  }
  return current;
}
