/**
 * pnpm vault:rotate — re-wraps every data key with the active master key version (D13).
 *
 * Reads DATABASE_URL, VAULT_MASTER_KEYS and VAULT_ACTIVE_KEY_VERSION from the environment (locally
 * from the root .env; on Render, run it in the API service's shell so it uses that environment).
 * Safe to stop and run again. Prints counts, versions and the IDs of rows that failed, never a key
 * or a value. Exits 1 if any row could not be re-wrapped.
 *
 * Steps: see packages/vault/src/rotation.ts.
 */
import { ConfigError, loadConfig } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { vaultStoreFor } from '@marketing-os/db/vault-store';
import { rotateMasterKey } from '../src/rotation.js';

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function main(): Promise<number> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      return 1;
    }
    throw error;
  }

  const keyring = config.vaultKeyring;
  out(
    `Active master key version: ${keyring.activeVersion} (configured: ${keyring.versions.join(', ')})`,
  );
  const database = createDatabase({ connectionString: config.databaseUrl, poolMax: 2 });
  try {
    const report = await rotateMasterKey(keyring, vaultStoreFor(database));
    out(`Re-wrapped: ${report.rewrapped}`);
    out(`Skipped (changed during rotation): ${report.skipped}`);
    out(`Secrets per key version now: ${JSON.stringify(report.byVersion)}`);
    out(`Remaining on older versions: ${report.remaining}`);
    for (const failure of report.failed) {
      out(`FAILED secret ${failure.id} (business ${failure.businessId}): ${failure.reason}`);
    }
    if (report.failed.length > 0) return 1;
    if (report.remaining === 0) {
      const old = keyring.versions.filter((v) => v !== keyring.activeVersion);
      if (old.length > 0) {
        out(
          `Every secret uses ${keyring.activeVersion}. ${old.join(', ')} may now be removed from VAULT_MASTER_KEYS.`,
        );
      }
    }
    return 0;
  } finally {
    await database.close();
  }
}

process.exitCode = await main();
