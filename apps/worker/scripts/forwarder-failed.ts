/**
 * `pnpm forwarder:failed`, on the hub of a shared Meta app (day 22, D23): lists the events that could not be
 * passed on to another deployment and were given up. With `--retry` they go back in line for the worker.
 */
import { loadConfig } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { createMetaForwarderStore } from '@marketing-os/db/meta-forwarder';

const database = createDatabase({ connectionString: loadConfig().databaseUrl });
try {
  const store = createMetaForwarderStore(database);
  const failed = await store.listFailed(100);
  for (const { id, spoke, kind, attempts, lastError, createdAt } of failed) {
    const why = lastError ?? 'no answer';
    process.stdout.write(
      `${createdAt.toISOString()}  ${spoke}  ${kind}  ${String(attempts)} tries  ${why}  ${id}\n`,
    );
  }
  process.stdout.write(
    `${String(failed.length)} given up${failed.length === 100 ? ' or more' : ''}.\n`,
  );
  if (process.argv.includes('--retry')) {
    process.stdout.write(`${String(await store.retryFailed(new Date()))} back in line.\n`);
  }
} finally {
  await database.close();
}
