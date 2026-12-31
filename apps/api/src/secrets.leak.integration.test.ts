/**
 * Leak tests (Week 1 plan day 4; CLAUDE.md rule 9; D13). Real-looking tokens go through the vault
 * (put / get against the real PostgreSQL), through the API's own middleware (request logger, request
 * context, error handler, Sentry reporter with a recording transport) and through deliberate
 * mistakes (a provider error quoting the token, a token in a log message, a log object, a query
 * string, invalid input). The tokens must appear in no response, no log line and no Sentry event.
 */
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  createLogger,
  getContext,
  parseVaultKeys,
  runWithContext,
  type VaultKeyring,
} from '@marketing-os/core';
import { createDatabase, type Database } from '@marketing-os/db';
import { createVault, type PutSecretInput, type Vault } from '@marketing-os/vault';
import { createTransport } from '@sentry/node';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initSentry, type ErrorReporter } from '@marketing-os/core';
import { requestContext } from './middleware/context.js';
import { createErrorHandler } from './middleware/errors.js';
import { requestLogger } from './middleware/request-logger.js';

type SecretKind = PutSecretInput['kind'];

/** Real-looking, not real: same shape and length as production tokens. */
const META_TOKEN =
  'EAAJZC8n2ZBkQ4BO0ZCpXyZA7LmZCq1ZBvTt9ZAGwZB3ZCkZBnRsZD6ZBhZCXyZBpQjZB5ZCmZAa2ZBcZB9ZCkZAlZAeZBuZD';
const OPENAI_KEY = 'sk-proj-Qm3kZ8vT1xN4bR7yW2cF5hJ9pL0sD6gA_Xe-Uo8iVt2MnBq4CzY7RwKa1Ej3H';
const GOOGLE_TOKEN = 'ya29.a0AfB_byC7xQ2mN9pL4kR8sT1vW6yZ3bD5fH0jK2gE7nM4qP9rS1uV3wX5zA8cE0gI';
const PAGE_TOKEN = // gitleaks:allow
  'EAAGm0PX4ZCpsBO3kZAw7ZBn2QeL5ZCyT8ZArV1ZBhM6ZCjK9ZDxS4ZAuP7ZBfW2ZCgN5ZDqR8ZAtY3ZBvC6ZCbJ1ZD'; // gitleaks:allow
const LINKEDIN_TOKEN = // gitleaks:allow
  'AQXdSP_W41_UPs5ioT_t8HESyODB4FqbkJ8LrV_5mff4gPODzOYR3n2CkT7wQzE9xLb0aHvUjN6mKpRsGiYtDcFo1WqZ'; // gitleaks:allow
const WHATSAPP_TOKEN = // gitleaks:allow
  'EAAWx7Kp2ZBtR9ZCsV4ZAnQ6ZDyL1ZBuM8ZCeH3ZAoJ5ZDwF0ZBiT7ZCrG2ZAkX9ZDaB4ZBlN6ZCzP1ZAqS8ZDvE3'; // gitleaks:allow
/** One of every kind the vault stores (Week 10): a new kind does not compile without its token here. */
const TOKEN_OF: Record<SecretKind, string> = {
  meta: META_TOKEN,
  meta_page: PAGE_TOKEN,
  google: GOOGLE_TOKEN,
  linkedin: LINKEDIN_TOKEN,
  whatsapp: WHATSAPP_TOKEN,
};
const KINDS = Object.keys(TOKEN_OF) as SecretKind[];
const SECRETS = [...Object.values(TOKEN_OF), OPENAI_KEY];

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '')
    throw new Error(`${name} is not set (see .env.example).`);
  return value;
}

function keyring(): VaultKeyring {
  const masterKey = randomBytes(32).toString('base64');
  const parsed = parseVaultKeys(`v1:${masterKey}`, 'v1');
  if (!parsed.ok) throw new Error('bad test keyring');
  return parsed.keyring;
}

const logLines: string[] = [];
const sentryPayloads: string[] = [];
const responses: string[] = [];
const database: Database = createDatabase({ connectionString: requireEnv('DATABASE_URL') });
const vault: Vault = createVault({ keyring: keyring(), database });
let reporter: ErrorReporter;
let app: Express;
let businessId = '';
let userId = '';

/** Every request, as an Owner who just signed in again (the API's connect routes in week 2). */
function asOwner(): express.RequestHandler {
  return (_req, _res, next) => {
    const ctx = getContext();
    ctx.setUser(userId);
    ctx.setBusiness({ businessId, role: 'owner' });
    ctx.markRecentLogin();
    next();
  };
}

beforeAll(async () => {
  const run = randomBytes(4).toString('hex');
  const user = await database.identity.syncUser({
    provider: 'test',
    providerUserId: `leak-${run}`,
    email: `leak-${run}@example.com`,
    name: 'Leak test',
  });
  userId = user.id;
  businessId = (
    await database.identity.createBusinessWithOwner(user.id, { name: 'Leak', slug: `leak-${run}` })
  ).id;

  const logger = createLogger({
    level: 'trace',
    destination: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        logLines.push(chunk.toString('utf8'));
        callback();
      },
    }),
  });
  reporter = initSentry({
    dsn: 'https://public@o0.ingest.sentry.io/0',
    environment: 'local',
    transport: (options) =>
      createTransport(options, (req) => {
        sentryPayloads.push(
          typeof req.body === 'string' ? req.body : Buffer.from(req.body).toString('utf8'),
        );
        return Promise.resolve({ statusCode: 200 });
      }),
  });

  app = express();
  app.use(requestLogger(logger));
  app.use(requestContext(database));
  app.use(express.json());
  app.use(asOwner());

  // Connect flow: store the token. Careless code logs it under several keys and in the message.
  app.post('/connect', async (req, res) => {
    const body = req.body as { token: string; ref: string; kind?: SecretKind };
    req.log.info(
      { token: body.token, payload: { accessToken: body.token, note: body.token } },
      'connecting',
    );
    req.log.info(`connecting with ${body.token}`);
    req.log.info('connecting with %s', body.token);
    const info = await vault.put({
      kind: body.kind ?? 'meta',
      provider: body.kind ?? 'meta',
      externalRef: body.ref,
      value: body.token,
    });
    res.status(201).json(info);
  });

  // Use flow: decrypt, then the provider "fails" with an error that quotes the token.
  app.get('/use/:id', async (req, res) => {
    const token = await vault.get(req.params.id);
    req.log.debug(
      { err: new Error(`Meta rejected ${token}`), openai: OPENAI_KEY },
      'provider call failed',
    );
    if (req.query.fail === '1') {
      throw Object.assign(
        new Error(`Meta API error 190: invalid token ${token} (key ${OPENAI_KEY})`),
        {
          accessToken: token,
          response: { body: `{"error":"bad token ${token}"}` },
        },
      );
    }
    res.json({ ok: true });
  });

  // Invalid input that carries a token.
  app.post('/bad', async (req, res) => {
    const body = req.body as { token: string };
    await vault.put({
      kind: 'facebook' as 'meta',
      provider: 'Meta',
      externalRef: '',
      value: body.token,
    });
    res.json({ unreachable: true });
  });

  app.use(createErrorHandler(reporter));
});

afterAll(async () => {
  await reporter.close(2000);
  await database.close();
});

async function call(test: request.Test): Promise<request.Response> {
  const response = await test;
  responses.push(
    JSON.stringify({ status: response.status, headers: response.headers, body: response.text }),
  );
  return response;
}

describe('leak tests: no token in responses, logs or Sentry events', () => {
  let secretId = '';

  it('connect: stored through the vault; the response is metadata only', async () => {
    const response = await call(
      request(app).post('/connect').send({ token: META_TOKEN, ref: 'page-1' }),
    );
    expect(response.status).toBe(201);
    secretId = (response.body as { id: string }).id;
    expect(response.text).not.toContain(META_TOKEN);
  });

  it('use: the decrypted token works, also with a token in the query string', async () => {
    const response = await call(
      request(app).get(`/use/${secretId}?access_token=${META_TOKEN}&code=${GOOGLE_TOKEN}`),
    );
    expect(response.status).toBe(200);
    // It really was decrypted (and is the value the vault holds).
    expect(await runAsSystem(() => vault.get(secretId))).toBe(META_TOKEN);
  });

  it.each(KINDS)('%s: stored, used, and a provider error that quotes it', async (kind) => {
    const token = TOKEN_OF[kind];
    const stored = await call(
      request(app)
        .post('/connect')
        .send({ token, ref: `every-${kind}`, kind }),
    );
    expect(stored.status, stored.text).toBe(201);
    const { id } = stored.body as { id: string };
    expect(await runAsSystem(() => vault.get(id))).toBe(token);
    expect((await call(request(app).get(`/use/${id}?access_token=${token}&fail=1`))).status).toBe(
      500,
    );
  });

  it('a provider error quoting the token: 500 INTERNAL with no detail; logged and reported scrubbed', async () => {
    const response = await call(
      request(app).get(`/use/${secretId}?fail=1`).set('Authorization', `Bearer ${GOOGLE_TOKEN}`),
    );
    expect(response.status).toBe(500);
    expect((response.body as { error: { code: string } }).error.code).toBe('INTERNAL');
    await reporter.close(2000);
    // This one, and one of every kind above.
    expect(sentryPayloads.length).toBeGreaterThan(KINDS.length);
    expect(sentryPayloads.join('\n')).toContain('Meta API error 190');
  });

  it('invalid input carrying a token: 400 without echoing it', async () => {
    const response = await call(request(app).post('/bad').send({ token: OPENAI_KEY }));
    expect(response.status).toBe(400);
  });

  it('nothing above leaked any of the tokens', () => {
    const everything = {
      logs: logLines.join(''),
      sentry: sentryPayloads.join('\n'),
      responses: responses.join('\n'),
    };
    expect(everything.logs).toContain('connecting');
    expect(everything.logs).toContain('[Redacted]');
    for (const [where, text] of Object.entries(everything)) {
      for (const secret of SECRETS) {
        expect(text.includes(secret), `${where} contains a token`).toBe(false);
        // Not even a long piece of it.
        expect(text.includes(secret.slice(4, 30)), `${where} contains part of a token`).toBe(false);
      }
    }
  });
});

function runAsSystem<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext({ requestId: 'leak-check', actorType: 'system', database, businessId }, fn);
}
