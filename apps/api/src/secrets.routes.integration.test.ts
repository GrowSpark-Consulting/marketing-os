/**
 * Week 10: no route gives a stored token away. An Owner's business gets one secret of every kind the vault stores;
 * then every GET route of the registry is read as that Owner, so a new route is covered without editing this file.
 * The Owner's emails, the log at its lowest level and what goes to Sentry are searched as well.
 */
import { randomUUID } from 'node:crypto';
import { getContext, runWithContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUSINESS_ROUTES, type BusinessRouteSpec } from './routes/business-routes.js';
import { createHarness } from './test/accounts-harness.js';

const h = createHarness({ meta: true, capture: true });
const owner = h.user('secret-routes');
/** No provider's shape on purpose: nothing can take them out by their pattern, so they must not be there at all. */
const secrets = (['meta', 'meta_page', 'google', 'linkedin', 'whatsapp'] as const).map((kind) => ({
  kind,
  value: `hidden${kind.replace('_', '')}${randomUUID().replaceAll('-', '')}`,
}));
let businessId = '';

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Secret routes')).id;
  await runWithContext(
    {
      requestId: `test-${randomUUID()}`,
      actorType: 'system',
      database: h.database,
      businessId,
    },
    async () => {
      for (const { kind, value } of secrets) {
        const info = await h.meta?.vault.put({
          kind,
          provider: kind === 'meta_page' ? 'meta' : kind,
          externalRef: '1000000000000001',
          value,
        });
        // It is really there, and can be read by the code that needs it.
        expect(await h.meta?.vault.get(info?.id ?? '')).toBe(value);
      }
      expect(getContext().businessId).toBe(businessId);
    },
  );
  await h.deliverEmails();
});
afterAll(() => h.close());

function expectNone(where: string, text: string): void {
  for (const { kind, value } of secrets) {
    expect(text.includes(value), `${where} has the ${kind} token`).toBe(false);
    // Not a long piece of it either (the vault keeps the last four characters in the open).
    expect(text.includes(value.slice(-16)), `${where} has a part of the ${kind} token`).toBe(false);
  }
}

describe('a stored token', () => {
  it.each(
    (BUSINESS_ROUTES as readonly BusinessRouteSpec[])
      .filter((route) => route.method === 'GET')
      .map((route) => [route.operation, route.path] as const),
  )('is not in the answer of %s', async (operation, path) => {
    const res = await request(h.app)
      .get(`/api/v1/businesses/${businessId}${path.replace(/:\w+/g, randomUUID())}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(res.status, `${operation}: ${res.text}`).toBeLessThan(500);
    expectNone(operation, `${res.text}${JSON.stringify(res.headers)}`);
  });

  it('is not in the emails, the logs or the error reports', () => {
    expect(h.logs.length).toBeGreaterThan(0);
    expectNone('an email', JSON.stringify(h.emails));
    expectNone('the log', h.logs.join(''));
    expectNone('an error report', JSON.stringify(h.reported));
  });
});
