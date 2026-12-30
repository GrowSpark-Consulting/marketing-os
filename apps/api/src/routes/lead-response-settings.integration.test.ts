/** GET and PATCH …/lead-response/settings (D44): who may, what is refused, and what the log keeps. */
import { activityListSchema, leadResponseSettingsSchema } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';

const h = createHarness();
afterAll(() => h.close());
const owner = h.user('lead-settings-owner');
const admin = h.user('lead-settings-admin');
const editor = h.user('lead-settings-editor');
const viewer = h.user('lead-settings-viewer');
const stranger = h.user('lead-settings-stranger');
let id: string;
beforeAll(async () => {
  id = (await h.createBusiness(owner, 'Lead Settings Co')).id;
  await h.addMember(id, owner, admin, 'admin');
  await h.addMember(id, owner, editor, 'editor');
  await h.addMember(id, owner, viewer, 'viewer');
  await h.createBusiness(stranger, 'Somebody else');
});
const url = (path: string) => `/api/v1/businesses/${id}${path}`;
const get = (user: TestUser, path = '/lead-response/settings') =>
  request(h.app).get(url(path)).set('Authorization', `Bearer ${user.token}`);
const patch = (user: TestUser, body: object) =>
  request(h.app)
    .patch(url('/lead-response/settings'))
    .set('Authorization', `Bearer ${user.token}`)
    .send(body);

describe('…/lead-response/settings', () => {
  it('starts with the defaults; an Owner and an Admin change them, and the log says what', async () => {
    const start = { replyAgainAfterHours: 24, remindAfterHours: 2, quietHours: true };
    const seen = await get(viewer);
    expect(seen.status).toBe(200);
    expect(leadResponseSettingsSchema.parse(seen.body)).toEqual(start);
    expect((await patch(owner, { remindAfterHours: 4, quietHours: false })).body).toEqual({
      ...start,
      remindAfterHours: 4,
      quietHours: false,
    });
    const now = { replyAgainAfterHours: 48, remindAfterHours: null, quietHours: false };
    const second = await patch(admin, { replyAgainAfterHours: 48, remindAfterHours: null });
    expect(second.body).toEqual(now);
    // Nothing new: nothing in the log.
    expect((await patch(admin, { quietHours: false })).body).toEqual(now);
    expect((await get(viewer)).body).toEqual(now);

    const log = await get(viewer, '/activity?module=contacts');
    const entries = activityListSchema.parse(log.body).data;
    expect(entries.map(({ action, metadata }) => ({ action, metadata }))).toEqual([
      {
        action: 'contacts.lead_response_changed',
        metadata: {
          changes: {
            replyAgainAfterHours: { from: 24, to: 48 },
            remindAfterHours: { from: 4, to: null },
          },
        },
      },
      {
        action: 'contacts.lead_response_changed',
        metadata: {
          changes: { remindAfterHours: { from: 2, to: 4 }, quietHours: { from: true, to: false } },
        },
      },
    ]);
  });

  it('refuses the wrong role, another business and nonsense, and changes nothing', async () => {
    const before = (await get(owner)).body as unknown;
    for (const user of [editor, viewer]) {
      expectError(await patch(user, { quietHours: true }), 403, 'FORBIDDEN', 'role_not_allowed');
    }
    expectError(await patch(stranger, { quietHours: true }), 404, 'NOT_FOUND');
    expectError(await get(stranger), 404, 'NOT_FOUND');
    for (const wrong of [
      {},
      { quietHours: 'yes' },
      { replyAgainAfterHours: 0 },
      { replyAgainAfterHours: null },
      { remindAfterHours: 169 },
      { remindAfterHours: 1.5 },
      { other: 1 },
    ]) {
      expectError(await patch(owner, wrong), 400, 'VALIDATION_ERROR');
    }
    expect((await get(owner)).body).toEqual(before);
  });
});
