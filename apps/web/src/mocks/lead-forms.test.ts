import { setupServer } from 'msw/node';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { createLeadFormsEndpoints, type CreateLeadFormBody } from '@/lib/api/endpoints-lead-forms';
import { signInAs } from '@/test/mock-business';
import { connectionHandlers, resetMockConnections } from './connections';
import { resetMockDb, type MockDb } from './db';
import { leadFormHandlers } from './lead-forms';

const server = setupServer(...connectionHandlers, ...leadFormHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
let id: string;
let other: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  id = db.businesses[0]?.id ?? '';
  other = db.businesses.find((b) => b.name === 'Lotus Yoga Studio')?.id ?? '';
});

const token = () => Promise.resolve('mock-token');
const api = createLeadFormsEndpoints(token);
const connections = createConnectionsEndpoints(token);
const PAGE = '01950000-0000-7000-8000-000000002001';
const BODY: CreateLeadFormBody = {
  pageId: PAGE,
  name: 'Implants',
  questions: [{ type: 'phone' }],
  privacyPolicy: { url: 'https://example.com/privacy' },
  thankYou: { title: 'Thank you' },
};

describe('mock lead forms API', () => {
  it('creates a form once for a repeated Idempotency-Key', async () => {
    const first = await api.createLeadForm(id, BODY, 'key-lead-form-1');
    const again = await api.createLeadForm(id, BODY, 'key-lead-form-1');
    expect(again.id).toBe(first.id);
    const { data } = await api.listLeadForms(id);
    expect(data.map((form) => form.name)).toEqual(['Implants', 'Free dental check-up']);
  });

  it('refuses a Viewer, another business and an unknown contact field', async () => {
    await expect(api.listLeads(other)).rejects.toMatchObject({ status: 404 });
    await expect(api.createLeadForm(other, BODY, 'key-other-1')).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      api.createLeadForm(
        id,
        {
          ...BODY,
          questions: [
            { type: 'phone' },
            {
              type: 'custom',
              label: 'When?',
              customFieldId: '01950000-0000-7000-8000-00000000ffff',
            },
          ],
        },
        'key-field-1',
      ),
    ).rejects.toMatchObject({
      status: 400,
      details: { issues: [{ path: 'questions.1.customFieldId', code: 'unknown_custom_field' }] },
    });
    signInAs(db, 'meera@example.com');
    expect((await api.listLeadForms(id)).data).toHaveLength(1);
    await expect(api.createLeadForm(id, BODY, 'key-viewer-1')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('gets the forms of a Page from Facebook once', async () => {
    await api.refreshLeadForms(id, PAGE);
    const { data } = await api.refreshLeadForms(id, PAGE);
    expect(data.filter((form) => form.origin === 'meta')).toHaveLength(1);
  });

  it('turns a Page’s leads on and off for Owner and Admin only', async () => {
    expect((await connections.setLeadWebhook(id, PAGE, true)).leadWebhookStatus).toBe('subscribed');
    const { assets } = await connections.getMetaAssets(id);
    expect(assets.find((asset) => asset.id === PAGE)).toMatchObject({
      leadWebhookStatus: 'subscribed',
    });
    expect((await connections.setLeadWebhook(id, PAGE, false)).leadWebhookStatus).toBe(
      'not_subscribed',
    );
    signInAs(db, 'arjun@example.com');
    await expect(connections.setLeadWebhook(id, PAGE, true)).rejects.toMatchObject({ status: 403 });
  });
});
