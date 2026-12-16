/**
 * The pure part of `pnpm vault:keygen` (scripts/keygen.ts): computes the new local .env text.
 * Never puts a key into a message.
 */
import { randomBytes } from 'node:crypto';
import { compareKeyVersions, MASTER_KEY_BYTES, parseVaultKeys } from '@marketing-os/core';

const KEYS_VAR = 'VAULT_MASTER_KEYS';
const ACTIVE_VAR = 'VAULT_ACTIVE_KEY_VERSION';

export interface KeygenResult {
  /** The new .env text, or undefined when nothing changes. */
  text: string | undefined;
  message: string;
  ok: boolean;
}

const assignment = (name: string) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`);

function readVar(lines: string[], name: string): string | undefined {
  const pattern = assignment(name);
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match) return (match[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return undefined;
}

function writeVar(lines: string[], name: string, value: string): void {
  const pattern = assignment(name);
  const index = lines.findIndex((line) => pattern.test(line));
  if (index === -1) lines.push(`${name}=${value}`);
  else lines[index] = `${name}=${value}`;
}

const newKey = () => randomBytes(MASTER_KEY_BYTES).toString('base64');

/** Pure part of the script (tested): computes the new .env text. Never includes a key in `message`. */
export function addMasterKey(envText: string, options: { newVersion: boolean }): KeygenResult {
  const eol = envText.includes('\r\n') ? '\r\n' : '\n';
  const lines = envText === '' ? [] : envText.replace(/\r?\n$/, '').split(/\r?\n/);

  const appEnv = readVar(lines, 'APP_ENV');
  if (appEnv !== undefined && appEnv !== '' && appEnv !== 'local') {
    return {
      ok: false,
      text: undefined,
      message: `.env has APP_ENV=${appEnv}. vault:keygen only manages local keys; staging and production keys live in the hosting platform's secret environment variables.`,
    };
  }

  const current = readVar(lines, KEYS_VAR) ?? '';
  const finish = (message: string): KeygenResult => ({
    ok: true,
    text: `${lines.join(eol)}${eol}`,
    message,
  });

  if (current === '') {
    if (options.newVersion) {
      return {
        ok: false,
        text: undefined,
        message: `${KEYS_VAR} is not set yet: run pnpm vault:keygen first.`,
      };
    }
    writeVar(lines, KEYS_VAR, `v1:${newKey()}`);
    writeVar(lines, ACTIVE_VAR, 'v1');
    return finish(`Added master key v1 to .env (${ACTIVE_VAR}=v1). The key was not printed.`);
  }

  const parsed = parseVaultKeys(current, readVar(lines, ACTIVE_VAR));
  if (!parsed.ok) {
    return {
      ok: false,
      text: undefined,
      message: [
        `The vault keys in .env are not valid, so nothing was changed (overwriting a master key would make its secrets unreadable):`,
        ...parsed.problems.map((p) => `  - ${p.variable}: ${p.message}`),
      ].join('\n'),
    };
  }

  const { versions, activeVersion } = parsed.keyring;
  if (!options.newVersion) {
    return {
      ok: true,
      text: undefined,
      message: `${KEYS_VAR} is already set (versions ${versions.join(', ')}; active ${activeVersion}). Nothing changed.`,
    };
  }

  const latest = [...versions].sort(compareKeyVersions).at(-1) ?? 'v0';
  const next = `v${Number(latest.slice(1)) + 1}`;
  writeVar(lines, KEYS_VAR, `${current},${next}:${newKey()}`);
  writeVar(lines, ACTIVE_VAR, next);
  return finish(
    `Added master key ${next} to .env and made it active. Run pnpm vault:rotate to re-wrap every data key; keep ${versions.join(', ')} until it reports none left. The key was not printed.`,
  );
}
