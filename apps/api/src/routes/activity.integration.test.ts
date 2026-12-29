/**
 * The activity log through the API (Week 1 plan day 6; CLAUDE.md rules 18 and 23):
 * - every Day 3 change writes its entry with the actor from the request: business created and
 *   updated, member invited, invitation accepted, role changed, member removed, invitation revoked;
 * - GET …/activity: newest first, cursor pagination, filters, every role may read it (there is no
 *   wrong role: D2 "see everything"), invalid filters → 400, another business → 404 with no data.
 */
import { randomUUID } from 'node:crypto';
import type { ActivityEntry, ActivityList, InvitationResponse } from '@marketing-os/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError } from '../test/accounts-harness.js';

const h = createHarness();
const owner = h.user('act-owner');
const editor = h.user('act-editor');
const viewer = h.user('act-viewer');
const outsider = h.user('act-outsider');
let businessId: string;
let otherBusinessId: string;

function list(as: { token: string }, query = '', id = businessId) {
  return request(h.app)
    .get(`/api/v1/businesses/${id}/activity${query}`)
    .set('Authorization', `Bearer ${as.token}`);
}

async function all(): Promise<ActivityEntry[]> {
  const res = await list(owner, '?limit=100');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as ActivityList).data;
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Activity Co')).id;
  otherBusinessId = (await h.createBusiness(outsider, 'Other Co')).id;
  const editorMember = await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  await request(h.app)
    .patch(`/api/v1/businesses/${businessId}`)
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ name: 'Activity Co Renamed', timezone: 'Asia/Singapore' })
    .expect(200);
  await request(h.app)
    .patch(`/api/v1/businesses/${businessId}/members/${editorMember.id}`)
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ role: 'admin' })
    .expect(200);
  await request(h.app)
    .delete(`/api/v1/businesses/${businessId}/members/${editorMember.id}`)
    .set('Authorization', `Bearer ${owner.token}`)
    .expect(204);
  const invitation = await request(h.app)
    .post(`/api/v1/businesses/${businessId}/invitations`)
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ email: `later.${h.run}@example.com`, role: 'viewer' })
    .expect(201);
  await request(h.app)
    .delete(
      `/api/v1/businesses/${businessId}/invitations/${(invitation.body as InvitationResponse).id}`,
    )
    .set('Authorization', `Bearer ${owner.token}`)
    .expect(204);
});

afterAll(() => h.close());

describe('entries written by the Day 3 routes', () => {
  it('logs every change, newest first, with the actor from the request', async () => {
    const entries = await all();
    expect(entries.map((e) => e.action).reverse()).toEqual([
      'business.created',
      'member.invited',
      'invitation.accepted',
      'member.invited',
      'invitation.accepted',
      'business.updated',
      'member.role_changed',
      'member.removed',
      'member.invited',
      'invitation.revoked',
    ]);
    const byAction = (action: string) => entries.filter((e) => e.action === action);
    expect(byAction('business.created')[0]).toMatchObject({
      actor: { type: 'user', name: owner.name },
      entity: { type: 'business', id: businessId },
      metadata: { name: 'Activity Co' },
      reason: null,
    });
    expect(byAction('business.updated')[0]?.metadata).toEqual({
      changes: {
        name: { from: 'Activity Co', to: 'Activity Co Renamed' },
        timezone: { from: 'Asia/Kolkata', to: 'Asia/Singapore' },
      },
    });
    // The invitation is accepted by the invited person, not the Owner.
    const accepted = byAction('invitation.accepted').at(-1);
    expect(accepted?.actor).toMatchObject({ type: 'user', name: editor.name });
    expect(accepted?.metadata).toMatchObject({ role: 'editor', rejoined: false });
    expect(byAction('member.role_changed')[0]?.metadata).toMatchObject({
      from: 'editor',
      to: 'admin',
    });
    expect(byAction('member.removed')[0]?.metadata).toMatchObject({ role: 'admin' });
    expect(byAction('invitation.revoked')[0]?.metadata).toMatchObject({ role: 'viewer' });
    for (const entry of entries) {
      expect(entry.requestId).not.toBe('');
      expect(JSON.stringify(entry)).not.toMatch(/token|secret/i);
    }
  });

  it('writes nothing when a change is refused', async () => {
    const before = (await all()).length;
    const res = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set('Authorization', `Bearer ${viewer.token}`)
      .send({ name: 'Nope' });
    expectError(res, 403, 'FORBIDDEN');
    const same = await request(h.app)
      .patch(`/api/v1/businesses/${businessId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Activity Co Renamed' });
    expect(same.status).toBe(200);
    expect((await all()).length).toBe(before);
  });
});

describe('GET …/activity', () => {
  it('pages with a cursor (newest first, no overlap)', async () => {
    const entries = await all();
    const first = await list(owner, '?limit=4');
    const page1 = first.body as ActivityList;
    expect(page1.data.map((e) => e.id)).toEqual(entries.slice(0, 4).map((e) => e.id));
    expect(page1.nextCursor).toBe(page1.data[3]?.id);
    const second = (await list(owner, `?limit=4&cursor=${page1.nextCursor ?? ''}`))
      .body as ActivityList;
    expect(second.data.map((e) => e.id)).toEqual(entries.slice(4, 8).map((e) => e.id));
    const last = (await list(owner, `?limit=100&cursor=${second.nextCursor ?? ''}`))
      .body as ActivityList;
    expect(last.nextCursor).toBeNull();
    expect(last.data).toHaveLength(entries.length - 8);
  });

  it('filters by action, actor type, entity and time', async () => {
    const invited = (await list(owner, '?action=member.invited')).body as ActivityList;
    expect(invited.data).toHaveLength(3);
    const removed = (await all()).find((e) => e.action === 'member.removed');
    const byEntity = (
      await list(owner, `?entityType=membership&entityId=${removed?.entity?.id ?? ''}`)
    ).body as ActivityList;
    expect(byEntity.data.map((e) => e.action).sort()).toEqual([
      'member.removed',
      'member.role_changed',
    ]);
    expect(((await list(owner, '?actorType=ai')).body as ActivityList).data).toEqual([]);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(((await list(owner, `?from=${future}`)).body as ActivityList).data).toEqual([]);
    const past = new Date(Date.now() - 3_600_000).toISOString();
    expect(
      ((await list(owner, `?from=${past}&to=${future}&limit=100`)).body as ActivityList).data,
    ).toHaveLength((await all()).length);
  });

  it('filters by part of the app, with its approvals, together with the other filters and page by page', async () => {
    const id = (await h.createBusiness(owner, 'Modules Co')).id;
    const entry = (action: string, actorType: 'system' | 'user', actionType?: string) =>
      h.database.forBusiness(id).activityLog.create({
        data: {
          businessId: id,
          action,
          actorType,
          actorUserId: actorType === 'user' ? randomUUID() : null,
          metadata: actionType === undefined ? {} : { actionType },
          requestId: 'req-modules',
          correlationId: 'corr-modules',
        },
      });
    await entry('campaign.activated', 'system');
    await entry('meta.lead_received', 'system');
    await entry('meta.connected', 'user');
    await entry('approval.requested', 'user', 'meta.campaign.publish');
    await entry('action.refused', 'user', 'whatsapp.broadcast');
    await entry('ads.spend_limit_changed', 'user');
    const actions = async (query: string) => {
      const res = await list(owner, `?${query}`, id);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body as ActivityList).data.map(({ action }) => action);
    };
    const ads = ['ads.spend_limit_changed', 'approval.requested', 'campaign.activated'];
    expect(await actions('module=meta_ads')).toEqual(ads);
    expect(await actions('module=meta_ads&actorType=system')).toEqual(['campaign.activated']);
    expect(await actions('module=contacts')).toEqual(['meta.lead_received']);
    expect(await actions('module=connections')).toEqual(['meta.connected']);
    expect(await actions('module=messaging')).toEqual(['action.refused']);
    expect(await actions('module=approvals')).toEqual(['action.refused', 'approval.requested']);
    expect(await actions('module=blog')).toEqual([]);
    const paged: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page = (
        await list(owner, `?module=meta_ads&limit=1${cursor === '' ? '' : `&cursor=${cursor}`}`, id)
      ).body as ActivityList;
      paged.push(...page.data.map(({ action }) => action));
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(ads);
  });

  it('every role can read it (D2: see everything); a Viewer sees the same entries', async () => {
    const asViewer = await list(viewer, '?limit=100');
    expect(asViewer.status).toBe(200);
    expect((asViewer.body as ActivityList).data).toEqual(await all());
  });

  it('refuses invalid filters and cursors with 400', async () => {
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?cursor=not-a-uuid',
      '?actorType=robot',
      '?module=everything',
      '?action=Member%20Invited',
      '?entityId=abc',
      '?from=yesterday',
      `?from=${new Date().toISOString()}&to=${new Date(Date.now() - 1000).toISOString()}`,
    ]) {
      expectError(await list(owner, query), 400, 'VALIDATION_ERROR');
    }
  });

  it("another business's log is 404 with no data, and its entries never leak", async () => {
    const res = await list(owner, '', otherBusinessId);
    expectError(res, 404, 'NOT_FOUND');
    const outsiderView = (await list(outsider, '?limit=100', otherBusinessId)).body as ActivityList;
    expect(outsiderView.data.map((e) => e.action)).toEqual(['business.created']);
    const mine = await all();
    expect(mine.some((e) => outsiderView.data.some((o) => o.id === e.id))).toBe(false);
    expectError(await list({ token: 'not-a-token' }), 401, 'UNAUTHENTICATED');
  });
});
