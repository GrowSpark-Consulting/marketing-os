/**
 * The forwarder for the shared Meta app (day 22; D23 "Forwarder"): platform configuration, and the signature
 * on every call between the hub and a spoke. Off by default.
 *
 *   FORWARDER_MODE=off | hub | spoke
 *   FORWARDER_NAME=acme                          this deployment's name, on a hub and on a spoke
 *   hub:   FORWARDER_SPOKES=acme|https://api.acme.example|FORWARDER_SECRET_ACME,…
 *          FORWARDER_SECRET_ACME=<base64 of 32 random bytes>          one per spoke
 *   spoke: FORWARDER_HUB_URL=https://api.growspark.example
 *          FORWARDER_SECRET=<the same secret as the hub has for this spoke>
 *
 * The secrets live in the environment only: never in the database, a log or an error message (problems name
 * the variable). They are held as Node KeyObjects, which print and serialise without their material.
 *
 * A signature covers the version, the spoke, the route, the time, a nonce and the hash of the exact body. It is
 * good for SIGNATURE_WINDOW_MS; within it the receiver takes each nonce once (packages/db, meta-forwarder.ts).
 */
import {
  createHash,
  createHmac,
  createSecretKey,
  randomUUID,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';

export interface ForwarderSpoke {
  name: string;
  /** The API address of the deployment, without a slash at the end. */
  url: string;
  key: KeyObject;
}
export type ForwarderConfig =
  | { mode: 'off' }
  | { mode: 'hub'; name: string; spokes: readonly ForwarderSpoke[] }
  | { mode: 'spoke'; name: string; hubUrl: string; key: KeyObject };

type Problem = { variable: string; message: string };
export type ForwarderParseResult =
  { ok: true; forwarder: ForwarderConfig } | { ok: false; problems: Problem[] };

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const SECRET_NAME = /^FORWARDER_SECRET_[A-Z0-9_]{1,60}$/;
/** Canonical standard base64 of exactly 32 bytes. */
const SECRET = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

export function parseForwarder(env: Record<string, string | undefined>): ForwarderParseResult {
  const text = (name: string) => env[name]?.trim() ?? '';
  const mode = text('FORWARDER_MODE').toLowerCase();
  if (mode === '' || mode === 'off') return { ok: true, forwarder: { mode: 'off' } };

  const problems: Problem[] = [];
  const problem = (variable: string, message: string) => problems.push({ variable, message });
  if (mode !== 'hub' && mode !== 'spoke') {
    problem('FORWARDER_MODE', 'Must be "off", "hub" or "spoke"');
    return { ok: false, problems };
  }
  const name = text('FORWARDER_NAME');
  if (!NAME.test(name)) {
    problem('FORWARDER_NAME', 'Required: 2 to 40 small letters, digits or "-"');
  }
  const local = text('APP_ENV') === '' || text('APP_ENV') === 'local';
  const urlOf = (variable: string, value: string): string => {
    const url = URL.canParse(value) ? new URL(value) : null;
    const plain = url?.pathname === '/' && url.search === '' && url.hash === '' && !url.username;
    if (
      url === null ||
      !plain ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
    )
      problem(variable, 'Must be an https:// address without a path');
    return url?.origin ?? '';
  };
  const seen = new Set<string>();
  const keyOf = (variable: string): KeyObject => {
    const value = text(variable);
    if (!SECRET.test(value)) problem(variable, 'Required: base64 of 32 random bytes');
    else if (seen.has(value))
      problem(variable, 'Must be another secret than every other spoke has');
    seen.add(value);
    return createSecretKey(Buffer.from(value === '' ? 'unset' : value, 'base64'));
  };

  let forwarder: ForwarderConfig;
  if (mode === 'spoke') {
    const hubUrl = urlOf('FORWARDER_HUB_URL', text('FORWARDER_HUB_URL'));
    forwarder = { mode, name, hubUrl, key: keyOf('FORWARDER_SECRET') };
  } else {
    const names = new Set([name]);
    const spokes = text('FORWARDER_SPOKES')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
      .flatMap((entry, i): ForwarderSpoke[] => {
        const [spoke = '', url = '', secret = '', ...rest] = entry.split('|').map((p) => p.trim());
        const at = `entry ${String(i + 1)}`;
        if (!NAME.test(spoke) || !SECRET_NAME.test(secret) || rest.length > 0) {
          problem(
            'FORWARDER_SPOKES',
            `${at} must look like name|https://address|FORWARDER_SECRET_NAME`,
          );
          return [];
        }
        if (names.has(spoke)) problem('FORWARDER_SPOKES', `${at} repeats a name`);
        names.add(spoke);
        return [{ name: spoke, url: urlOf('FORWARDER_SPOKES', url), key: keyOf(secret) }];
      });
    forwarder = { mode, name, spokes: Object.freeze(spokes) };
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, forwarder: Object.freeze(forwarder) };
}

// ---- Signing ---------------------------------------------------------------------------------------------

export const FORWARDER_HEADERS = {
  spoke: 'x-forwarder-spoke',
  time: 'x-forwarder-time',
  nonce: 'x-forwarder-nonce',
  signature: 'x-forwarder-signature',
} as const;
/** How far the two clocks may be apart, and how long a signature is good for. */
export const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

export interface ForwarderCall {
  /** The spoke whose secret signs: the caller on a call to the hub, the receiver on a call to a spoke. */
  spoke: string;
  /** Below /api/v1/forwarder, for example `/events`. */
  route: string;
  body: Uint8Array;
}

function signatureOf(key: KeyObject, call: ForwarderCall, time: string, nonce: string): Buffer {
  const body = createHash('sha256').update(call.body).digest('hex');
  return createHmac('sha256', key)
    .update(['v1', call.spoke, call.route, time, nonce, body].join('\n'))
    .digest();
}

export function signForwarderCall(
  key: KeyObject,
  call: ForwarderCall,
  now: Date,
): Record<string, string> {
  const time = String(now.getTime());
  const nonce = randomUUID();
  return {
    [FORWARDER_HEADERS.spoke]: call.spoke,
    [FORWARDER_HEADERS.time]: time,
    [FORWARDER_HEADERS.nonce]: nonce,
    [FORWARDER_HEADERS.signature]: `v1=${signatureOf(key, call, time, nonce).toString('hex')}`,
  };
}

export type ForwarderCheck =
  /** The nonce must still be taken, once, and remembered until `expiresAt`. */
  { ok: true; nonce: string; expiresAt: Date } | { ok: false; reason: 'signature' | 'time' };

export function checkForwarderCall(
  key: KeyObject,
  call: ForwarderCall,
  header: (name: string) => string | undefined,
  now: Date,
): ForwarderCheck {
  const time = header(FORWARDER_HEADERS.time) ?? '';
  const nonce = header(FORWARDER_HEADERS.nonce) ?? '';
  const given = /^v1=([0-9a-f]{64})$/.exec(header(FORWARDER_HEADERS.signature) ?? '')?.[1];
  if (!/^\d{13}$/.test(time) || !/^[0-9a-f-]{36}$/.test(nonce) || given === undefined) {
    return { ok: false, reason: 'signature' };
  }
  if (!timingSafeEqual(Buffer.from(given, 'hex'), signatureOf(key, call, time, nonce))) {
    return { ok: false, reason: 'signature' };
  }
  const at = Number(time);
  return Math.abs(now.getTime() - at) > SIGNATURE_WINDOW_MS
    ? { ok: false, reason: 'time' }
    : { ok: true, nonce, expiresAt: new Date(at + SIGNATURE_WINDOW_MS) };
}
