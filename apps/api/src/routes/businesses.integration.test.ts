/**
 * authenticate, GET /me, POST /businesses, GET and PATCH /businesses/{id} on the real database with
 * test tokens (Week 1 plan day 3). Each endpoint: success, invalid input, wrong role, another
 * business (404 with no data).
 */
import { randomUUID } from 'node:crypto';
import { businessSchema, meResponseSchema } from '@marketing-os/contracts';
import { createLogger, createTestSignIn } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createMemoryRateLimitStore } from '../auth/rate-limit.js';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const admin = h.user('admin');
const editor = h.user('editor');
const viewer = h.user('viewer');
const outsider = h.user('outsider');
let businessId: string;
let otherBusinessId: string;

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Acme Studio')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other Co')).id;
  await h.addMember(businessId, owner, admin, 'admin');
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
});

afterAll(() => h.close());

describe('authenticate', () => {
  it('refuses a missing, malformed, foreign or expired token with 401', async () => {
    const otherSignIn = createTestSignIn();
    for (const header of [
      undefined,
      'Bearer',
      'Basic abc',
      `Bearer ${otherSignIn.issueToken({ sub: 'x', email: 'x@example.com' })}`,
      `Bearer ${owner.issue({ expiresInSeconds: -5 })}`,
      `Bearer ${'a'.repeat(9000)}`,
    ]) {
      const req = request(h.app).get('/api/v1/me');
      const res = header === undefined ? await req : await req.set('Authorization', header);
      expectError(res, 401, 'UNAUTHENTICATED');
    }
  });

  it('answers 503 when sign-in is not configured', async () => {
    const app = createApp({
      config: { corsOrigins: ['http://localhost:3000'] },
      logger: createLogger({ level: 'silent' }),
      readiness: { database: () => Promise.resolve(), redis: () => Promise.resolve() },
      database: h.database,
      accounts: {
        signIn: undefined,
        identity: h.database.identity,
        rateLimits: createMemoryRateLimitStore(),
        email: { send: () => Promise.resolve() },
        webAppUrl: 'http://app.test',
      },
    });
    expectError(await request(app).get('/api/v1/me').set(auth(owner)), 503, 'SERVICE_UNAVAILABLE');
  });
});

describe('GET /api/v1/me', () => {
  it('returns the profile and every business with my role', async () => {
    const res = await request(h.app).get('/api/v1/me').set(auth(admin));
    expect(res.status).toBe(200);
    const body = meResponseSchema.parse(res.body);
    expect(body.user).toMatchObject({ email: admin.email, name: admin.name });
    expect(body.businesses).toEqual([
      { id: businessId, name: 'Acme Studio', slug: expect.any(String) as string, role: 'admin' },
    ]);
  });

  it('creates the users row on first sign-in, with no businesses yet', async () => {
    const fresh = h.user('fresh');
    const res = await request(h.app).get('/api/v1/me').set(auth(fresh));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { email: fresh.email }, businesses: [] });
  });
});

describe('POST /api/v1/businesses', () => {
  it('creates the business with defaults and makes me its Owner', async () => {
    const creator = h.user('creator');
    const res = await request(h.app)
      .post('/api/v1/businesses')
      .set(auth(creator))
      .send({ name: '  Café Déjà Vu  ', timezone: 'Asia/Singapore', currency: 'SGD' });
    expect(res.status).toBe(201);
    const business = businessSchema.parse(res.body);
    expect(business).toMatchObject({
      name: 'Café Déjà Vu',
      timezone: 'Asia/Singapore',
      currency: 'SGD',
      locale: 'en-IN',
      country: 'IN',
      status: 'active',
      autonomyLevel: 'assist',
      role: 'owner',
    });
    expect(business.slug).toMatch(/^cafe-deja-vu-[a-z2-9]{6}$/);
    const me = await request(h.app).get('/api/v1/me').set(auth(creator));
    expect(me.body).toMatchObject({ businesses: [{ id: business.id, role: 'owner' }] });
  });

  it.each([
    ['no name', {}],
    ['empty name', { name: '   ' }],
    ['unknown time zone', { name: 'X', timezone: 'Mars/Base' }],
    ['lower-case currency', { name: 'X', currency: 'inr' }],
    ['unknown currency', { name: 'X', currency: 'ZZZ' }],
    ['bad country', { name: 'X', country: 'India' }],
    ['unknown field', { name: 'X', businessId: randomUUID() }],
  ])('rejects invalid input: %s', async (_name, body) => {
    const res = await request(h.app).post('/api/v1/businesses').set(auth(owner)).send(body);
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('needs sign-in', async () => {
    expectError(
      await request(h.app).post('/api/v1/businesses').send({ name: 'X' }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('GET /api/v1/businesses/{id}', () => {
  it.each([
    ['owner', owner],
    ['admin', admin],
    ['editor', editor],
    ['viewer', viewer],
  ] as const)('any member can read it (%s, D2)', async (role, u) => {
    const res = await request(h.app).get(`/api/v1/businesses/${businessId}`).set(auth(u));
    expect(res.status).toBe(200);
    expect(businessSchema.parse(res.body)).toMatchObject({ id: businessId, role });
  });

  it('another business, an unknown ID or a malformed ID is 404 with no data', async () => {
    for (const id of [otherBusinessId, randomUUID(), 'not-a-uuid']) {
      const res = await request(h.app).get(`/api/v1/businesses/${id}`).set(auth(owner));
      expectError(res, 404, 'NOT_FOUND');
      expect(JSON.stringify(res.body)).not.toContain('Other Co');
    }
  });
});

describe('PATCH /api/v1/businesses/{id}', () => {
  it('Owner and Admin change name, timezone, currency and locale', async () => {
    const res = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set(auth(admin))
      .send({ name: 'Acme Studio', timezone: 'Asia/Kolkata', currency: 'INR', locale: 'hi-IN' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Acme Studio', locale: 'hi-IN', role: 'admin' });
    const byOwner = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set(auth(owner))
      .send({ locale: 'en-IN' });
    expect(byOwner.body).toMatchObject({ locale: 'en-IN', role: 'owner' });
  });

  it.each([
    ['editor', editor],
    ['viewer', viewer],
  ] as const)('%s is refused with 403', async (_role, u) => {
    const res = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set(auth(u))
      .send({ name: 'Hacked' });
    expectError(res, 403, 'FORBIDDEN', 'role_not_allowed');
  });

  it.each([
    ['empty body', {}],
    ['country is not editable here', { country: 'SG' }],
    ['status is not editable', { status: 'suspended' }],
    ['bad locale', { locale: '!!' }],
  ])('rejects invalid input: %s', async (_name, body) => {
    const res = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set(auth(owner))
      .send(body);
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it("another business's ID is 404 and changes nothing", async () => {
    const res = await request(h.app)
      .patch(`/api/v1/businesses/${otherBusinessId}`)
      .set(auth(owner))
      .send({ name: 'Taken over' });
    expectError(res, 404, 'NOT_FOUND');
    const theirs = await request(h.app)
      .get(`/api/v1/businesses/${otherBusinessId}`)
      .set(auth(outsider));
    expect(theirs.body).toMatchObject({ name: 'Other Co' });
  });
});
