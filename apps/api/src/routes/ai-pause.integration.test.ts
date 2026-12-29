/** GET, PUT …/ai/pause and GET, PATCH …/notifications/preferences over HTTP (D41). */
import {
  aiPausedByOwnerDetailsSchema,
  aiPauseSchema,
  notificationPreferencesSchema,
} from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
afterAll(() => h.close());
const owner = h.user('pause-owner');
const admin = h.user('pause-admin');
const viewer = h.user('pause-viewer');
const stranger = h.user('pause-stranger');
let id: string;
beforeAll(async () => {
  id = (await h.createBusiness(owner, 'Pause Co')).id;
  await h.addMember(id, owner, admin, 'admin');
  await h.addMember(id, owner, viewer, 'viewer');
  await h.createBusiness(stranger, 'Somebody else');
});
const call = (
  method: 'get' | 'put' | 'patch' | 'post',
  path: string,
  user: TestUser,
  body?: object,
) =>
  request(h.app)
    [method](`/api/v1/businesses/${id}${path}`)
    .set('Authorization', `Bearer ${user.token}`)
    .send(body);

it('an Owner stops all AI without signing in again; everyone sees it', async () => {
  const res = await call('put', '/ai/pause', owner, { paused: true });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(aiPauseSchema.parse(res.body).pausedByOwner).not.toBeNull();
  expect((await call('get', '/ai/pause', viewer)).body).toEqual(res.body);
  expect((await call('get', '/ai/usage', viewer)).body).toMatchObject({ aiPausedByOwner: true });
  const write = await call('post', '/ai/test', admin, {});
  expectError(write, 409, 'CONFLICT', 'ai_paused_by_owner');
  const { details } = (write.body as { error: { details: unknown } }).error;
  expect(aiPausedByOwnerDetailsSchema.parse(details)).toBeTruthy();
  await call('put', '/ai/pause', owner, { paused: false });
  expect((await call('get', '/ai/pause', viewer)).body).toMatchObject({ pausedByOwner: null });
});

it('refuses other roles, another business and nonsense', async () => {
  for (const user of [admin, viewer]) {
    expectError(
      await call('put', '/ai/pause', user, { paused: true }),
      403,
      'FORBIDDEN',
      'role_not_allowed',
    );
  }
  expectError(await call('put', '/ai/pause', stranger, { paused: true }), 404, 'NOT_FOUND');
  expectError(await call('get', '/ai/pause', stranger), 404, 'NOT_FOUND');
  for (const body of [{}, { paused: 'yes' }, { paused: true, until: 'later' }]) {
    expectError(await call('put', '/ai/pause', owner, body), 400, 'VALIDATION_ERROR');
  }
});

it('each member chooses their own emails', async () => {
  const path = '/notifications/preferences';
  const changed = await call('patch', path, viewer, { email: { failures: true } });
  expect(notificationPreferencesSchema.parse(changed.body)).toEqual({
    email: { approvalsPending: true, failures: true },
  });
  expect((await call('get', path, owner)).body).toMatchObject({ email: { failures: false } });
  for (const body of [{}, { email: {} }, { email: { vaultChanged: false } }]) {
    expectError(await call('patch', path, owner, body), 400, 'VALIDATION_ERROR');
  }
  expectError(await call('get', path, stranger), 404, 'NOT_FOUND');
  expectError(await call('patch', path, stranger, { email: { failures: true } }), 404, 'NOT_FOUND');
});
