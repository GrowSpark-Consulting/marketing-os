/**
 * Website module, day 24: publish, version history and rollback through the action gateway (`site.publish`, D33). An
 * Owner confirms the summary first, an Editor's request waits in the Approvals inbox, a viewer can read the history,
 * another business's site is 404. The worker's job is tested in apps/worker (jobs/website/publish).
 */
import type { ActionResult, Site, SiteVersionList } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('owner');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Website publish')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other website publish')).id;
});

afterAll(() => h.close());

function call(
  method: 'get' | 'post',
  user: TestUser,
  rest: string,
  body?: object,
  business = businessId,
) {
  const req = request(h.app)
    [method](`/api/v1/businesses/${business}${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

async function newSite(name: string): Promise<Site> {
  const res = await call('post', owner, '/sites', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Site;
}

describe('publish', () => {
  it('asks an Owner to confirm the summary, then queues the publish', async () => {
    const site = await newSite('Owner site');
    const first = await call('post', owner, `/sites/${site.id}/publish`, { draftVersion: 1 });
    expectError(first, 409, 'CONFLICT', 'confirmation_required');
    const summary = (
      first.body as {
        error: {
          details: {
            summary: {
              version: string;
              siteName: string;
              firstPublish: boolean;
              pageCount: number;
            };
          };
        };
      }
    ).error.details.summary;
    expect(summary).toMatchObject({ siteName: 'Owner site', firstPublish: true, pageCount: 1 });

    const confirmed = await call('post', owner, `/sites/${site.id}/publish`, {
      draftVersion: 1,
      confirm: true,
      summaryVersion: summary.version,
    });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(202);
    expect(confirmed.body as ActionResult).toMatchObject({ outcome: 'queued', selfApproved: true });
    const after = (await call('get', owner, `/sites/${site.id}`)).body as Site;
    expect(after.publishing.state).toBe('queued');
  });

  it('puts an Editor’s publish in the Approvals inbox', async () => {
    const site = await newSite('Editor site');
    const res = await call('post', editor, `/sites/${site.id}/publish`, { draftVersion: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const result = res.body as ActionResult;
    expect(result.outcome).toBe('pending_approval');
    const after = (await call('get', owner, `/sites/${site.id}`)).body as Site;
    expect(after.publishing).toMatchObject({ state: 'waiting_approval' });
  });

  it('refuses a stale draft, invalid input, a viewer and another business', async () => {
    const site = await newSite('Refused site');
    expectError(
      await call('post', editor, `/sites/${site.id}/publish`, { draftVersion: 9 }),
      409,
      'CONFLICT',
      'draft_changed',
    );
    expectError(
      await call('post', editor, `/sites/${site.id}/publish`, {}),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call('post', viewer, `/sites/${site.id}/publish`, { draftVersion: 1 }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(
        'post',
        stranger,
        `/sites/${site.id}/publish`,
        { draftVersion: 1 },
        otherBusinessId,
      ),
      404,
      'NOT_FOUND',
    );
  });
});

describe('versions and rollback', () => {
  it('lists no versions before the first publish, also for a viewer', async () => {
    const site = await newSite('History site');
    const res = await call('get', viewer, `/sites/${site.id}/versions`);
    expect(res.status).toBe(200);
    expect(res.body as SiteVersionList).toEqual({ data: [], nextCursor: null });
    expectError(
      await call('get', stranger, `/sites/${site.id}/versions`, undefined, otherBusinessId),
      404,
      'NOT_FOUND',
    );
  });

  it('answers 404 for a version that is not this site’s', async () => {
    const site = await newSite('Rollback site');
    const missing = '019b7400-0000-7000-8000-0000000000aa';
    expectError(
      await call('post', owner, `/sites/${site.id}/versions/${missing}/rollback`, {}),
      404,
      'NOT_FOUND',
    );
    expectError(
      await call('post', viewer, `/sites/${site.id}/versions/${missing}/rollback`, {}),
      403,
      'FORBIDDEN',
    );
  });
});
