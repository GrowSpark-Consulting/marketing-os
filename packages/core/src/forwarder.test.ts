/** Day 22: the forwarder's configuration, and the signature between hub and spoke (D23). */
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  checkForwarderCall,
  FORWARDER_HEADERS,
  parseForwarder,
  signForwarderCall,
  SIGNATURE_WINDOW_MS,
} from './forwarder.js';

const secret = () => randomBytes(32).toString('base64');
const ONE = secret();
const TWO = secret();
const HUB = {
  FORWARDER_MODE: 'hub',
  FORWARDER_NAME: 'growspark',
  FORWARDER_SPOKES:
    'acme|https://api.acme.example|FORWARDER_SECRET_ACME, zen|https://api.zen.example/|FORWARDER_SECRET_ZEN',
  FORWARDER_SECRET_ACME: ONE,
  FORWARDER_SECRET_ZEN: TWO,
  APP_ENV: 'production',
};
const SPOKE = {
  FORWARDER_MODE: 'spoke',
  FORWARDER_NAME: 'acme',
  FORWARDER_HUB_URL: 'https://api.growspark.example',
  FORWARDER_SECRET: ONE,
};
const problemsOf = (env: Record<string, string | undefined>) => {
  const parsed = parseForwarder(env);
  return parsed.ok ? [] : parsed.problems.map((p) => p.variable);
};
const keyOf = (env: Record<string, string | undefined>) => {
  const parsed = parseForwarder(env);
  if (!parsed.ok || parsed.forwarder.mode !== 'spoke') throw new Error('no spoke');
  return parsed.forwarder.key;
};

describe('configuration', () => {
  it('is off unless it is switched on, whatever else is set', () => {
    for (const mode of [undefined, '', ' ', 'off', 'OFF']) {
      expect(parseForwarder({ ...HUB, FORWARDER_MODE: mode })).toEqual({
        ok: true,
        forwarder: { mode: 'off' },
      });
    }
    expect(problemsOf({ FORWARDER_MODE: 'on' })).toEqual(['FORWARDER_MODE']);
  });

  it('reads a hub and a spoke; a secret never prints', () => {
    const hub = parseForwarder(HUB);
    expect(hub).toMatchObject({
      ok: true,
      forwarder: {
        mode: 'hub',
        name: 'growspark',
        spokes: [
          { name: 'acme', url: 'https://api.acme.example' },
          { name: 'zen', url: 'https://api.zen.example' },
        ],
      },
    });
    const spoke = parseForwarder(SPOKE);
    expect(spoke).toMatchObject({ ok: true, forwarder: { mode: 'spoke', name: 'acme' } });
    for (const text of [JSON.stringify([hub, spoke]), inspect([hub, spoke], { depth: 9 })]) {
      expect(text).not.toContain(ONE.slice(0, 12));
    }
    expect(problemsOf({ ...HUB, FORWARDER_SPOKES: '' })).toEqual([]);
  });

  it.each([
    ['no name', { ...HUB, FORWARDER_NAME: '' }, 'FORWARDER_NAME'],
    ['a missing secret', { ...HUB, FORWARDER_SECRET_ZEN: '' }, 'FORWARDER_SECRET_ZEN'],
    ['a short secret', { ...HUB, FORWARDER_SECRET_ZEN: 'abc' }, 'FORWARDER_SECRET_ZEN'],
    ['one secret for two', { ...HUB, FORWARDER_SECRET_ZEN: ONE }, 'FORWARDER_SECRET_ZEN'],
    ['half an entry', { ...HUB, FORWARDER_SPOKES: 'acme|https://a.example' }, 'FORWARDER_SPOKES'],
    ['itself as a spoke', { ...HUB, FORWARDER_NAME: 'acme' }, 'FORWARDER_SPOKES'],
    [
      'the secret itself in the list',
      { ...HUB, FORWARDER_SPOKES: `acme|https://a.example|${ONE}` },
      'FORWARDER_SPOKES',
    ],
    [
      'http outside a local machine',
      { ...SPOKE, APP_ENV: 'staging', FORWARDER_HUB_URL: 'http://hub.example' },
      'FORWARDER_HUB_URL',
    ],
    ['a path', { ...SPOKE, FORWARDER_HUB_URL: 'https://hub.example/api' }, 'FORWARDER_HUB_URL'],
    ['no hub', { ...SPOKE, FORWARDER_HUB_URL: undefined }, 'FORWARDER_HUB_URL'],
    ['no secret', { ...SPOKE, FORWARDER_SECRET: undefined }, 'FORWARDER_SECRET'],
  ])('%s stops the start, naming the variable only', (_name, env, variable) => {
    expect(problemsOf(env)).toEqual([variable]);
    expect(JSON.stringify(parseForwarder(env))).not.toContain(ONE);
  });
});

describe('the signature', () => {
  const NOW = new Date('2026-12-28T06:00:00.000Z');
  const call = { spoke: 'acme', route: '/events', body: Buffer.from('{"a":1}') };
  const key = keyOf(SPOKE);
  const headers = signForwarderCall(key, call, NOW);
  const check = (more: Partial<typeof call> = {}, sent = headers, at = NOW, by = key) =>
    checkForwarderCall(by, { ...call, ...more }, (name) => sent[name], at);

  it('is good for this call, and each has its own nonce', () => {
    expect(check()).toMatchObject({ ok: true, nonce: headers[FORWARDER_HEADERS.nonce] });
    const next = signForwarderCall(key, call, NOW);
    expect(next[FORWARDER_HEADERS.nonce]).not.toBe(headers[FORWARDER_HEADERS.nonce]);
  });

  it('is bad for another body, route, spoke, secret, time or nonce', () => {
    const bad = { ok: false, reason: 'signature' };
    expect(check({ body: Buffer.from('{"a":2}') })).toEqual(bad);
    expect(check({ route: '/pages/claim' })).toEqual(bad);
    expect(check({ spoke: 'zen' })).toEqual(bad);
    expect(check({}, headers, NOW, keyOf({ ...SPOKE, FORWARDER_SECRET: TWO }))).toEqual(bad);
    for (const name of Object.values(FORWARDER_HEADERS).filter((n) => !n.endsWith('spoke'))) {
      const { [name]: value = '', ...rest } = headers;
      expect(check({}, rest)).toEqual(bad);
      expect(
        check({}, { ...rest, [name]: value.replace(/\d/, (d) => String(9 - Number(d))) }),
      ).toEqual(bad);
    }
  });

  it('is good for five minutes, either way', () => {
    const at = (ms: number) => check({}, headers, new Date(NOW.getTime() + ms));
    expect(at(SIGNATURE_WINDOW_MS).ok).toBe(true);
    expect(at(SIGNATURE_WINDOW_MS + 1)).toEqual({ ok: false, reason: 'time' });
    expect(at(-SIGNATURE_WINDOW_MS - 1)).toEqual({ ok: false, reason: 'time' });
  });
});
