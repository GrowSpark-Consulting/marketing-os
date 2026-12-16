/**
 * pnpm vault:keygen — LOCAL ONLY. Adds a vault master key to the repository's own .env (D13).
 *
 *   pnpm vault:keygen                 adds v1 (and VAULT_ACTIVE_KEY_VERSION=v1) if no key is set
 *   pnpm vault:keygen --new-version   adds the next version (v2, v3, …) and makes it active;
 *                                     then run `pnpm vault:rotate` to re-wrap every data key
 *
 * It never prints a key. An existing key is never changed or removed: if the current value is
 * malformed it stops, because overwriting a master key makes every secret it protects unreadable.
 *
 * Staging, production and client instances do NOT use this: their keys are generated once and kept
 * only in the hosting platform's secret environment variables (see packages/vault/README.md).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addMasterKey } from '../src/local-env.js';

function main(): void {
  const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
  const examplePath = fileURLToPath(new URL('../../../.env.example', import.meta.url));
  const newVersion = process.argv.includes('--new-version');

  const envText = existsSync(envPath)
    ? readFileSync(envPath, 'utf8')
    : existsSync(examplePath)
      ? readFileSync(examplePath, 'utf8')
      : '';
  const result = addMasterKey(envText, { newVersion });
  if (result.text !== undefined) {
    // Write a temporary file, then rename: a crash never leaves a half-written .env.
    const tmpPath = `${envPath}.vault-keygen.tmp`;
    writeFileSync(tmpPath, result.text, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, envPath);
  }
  (result.ok ? process.stdout : process.stderr).write(`${result.message}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

main();
