/**
 * Route-wide isolation for business routes (CLAUDE.md rule 4; D5). Walks BUSINESS_ROUTES, the
 * registry the router is built from, so a new business route is covered without editing this file.
 *
 * CI fails if a new business route has no cross-business test (day 7):
 * - every route mounted in the real app under /businesses/{businessId} must be in the registry (a
 *   route added beside it, in any router, is caught by walking the app's router stack);
 * - every ID in a route path (`:campaignId`, …) must have a row of Business B in `rowsOfB` below,
 *   so the "another business's row" test uses a real row, not a random ID.
 *
 * For every route:
 * - no sign-in → 401;
 * - a signed-in user who is not a member of {businessId} → 404 with no data, for every role the
 *   user has elsewhere, also with a valid body;
 * - an unknown and a malformed business ID → 404;
 * - for routes with an ID below the business (member, invitation, job, approval, notification, Brain
 *   service, offer, audience, brochure, contact, segment, tag, custom field, duplicate flag, scheduled task,
 *   Facebook Page, ad account, lead form, lead, campaign draft, campaign): the ID of another business's row → 404, and that
 *   row is unchanged. (`:task` names an AI task, `:fieldKey` a Brain field, `:questionId` an
 *   onboarding question and `:step` a step of the campaign wizard, not rows.)
 */
import { randomUUID } from 'node:crypto';
import type {
  ActionResult,
  Approval,
  InvitationResponse,
  Member,
  NotificationList,
} from '@marketing-os/contracts';
import { monthlySpendLimitSetting } from '@marketing-os/gateway';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../test/accounts-harness.js';
import { mountedRoutes } from '../test/mounted-routes.js';
import { BUSINESS_ROUTES, type BusinessRouteSpec } from './business-routes.js';

const h = createHarness();
const ownerA = h.user('owner-a');
const ownerB = h.user('owner-b');
const adminB = h.user('admin-b');
const editorB = h.user('editor-b');
let businessA: string;
let businessB: string;
/** IDs of rows in Business B, used against Business A's URL. */
const rowsOfB: Record<string, string> = {};

function url(route: BusinessRouteSpec, businessId: string, ids: Record<string, string> = {}) {
  const path = route.path.replace(/:(\w+)/g, (_m, name: string) => ids[name] ?? randomUUID());
  return `/api/v1/businesses/${businessId}${path}`;
}

function send(route: BusinessRouteSpec, path: string, user?: TestUser) {
  const agent = request(h.app);
  let req;
  switch (route.method) {
    case 'GET':
      req = agent.get(path);
      break;
    case 'POST':
      req = agent.post(path);
      break;
    case 'PUT':
      req = agent.put(path);
      break;
    case 'PATCH':
      req = agent.patch(path);
      break;
    case 'DELETE':
      req = agent.delete(path);
      break;
  }
  if (user !== undefined) req = req.set('Authorization', `Bearer ${user.token}`);
  return route.sampleBody === undefined ? req : req.send(route.sampleBody);
}

beforeAll(async () => {
  businessA = (await h.createBusiness(ownerA, 'Isolation A')).id;
  businessB = (await h.createBusiness(ownerB, 'Isolation B')).id;
  const memberB = await h.addMember(businessB, ownerB, adminB, 'admin');
  rowsOfB.memberId = memberB.id;
  const invitationB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/invitations`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({ email: `pending.${h.run}@example.com`, role: 'viewer' });
  rowsOfB.invitationId = (invitationB.body as InvitationResponse).id;
  const jobB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/ai/test`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({});
  expect(jobB.status, JSON.stringify(jobB.body)).toBe(202);
  rowsOfB.jobId = (jobB.body as { jobId: string }).jobId;
  rowsOfB.task = 'content.website';
  // Day 9: `:fieldKey` names a Brain field (Write with AI), not a row.
  rowsOfB.fieldKey = 'profile.tagline';
  // Day 10: `:questionId` names an onboarding question, not a row.
  rowsOfB.questionId = 'description';
  // Day 6: an Editor's request waiting for approval, and the Owner's notification about it.
  await h.addMember(businessB, ownerB, editorB, 'editor');
  const actionB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/actions`)
    .set('Authorization', `Bearer ${editorB.token}`)
    .send({ type: 'test.broadcast', input: { recipients: 3 } });
  expect(actionB.status, JSON.stringify(actionB.body)).toBe(202);
  const result = actionB.body as ActionResult;
  if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
  rowsOfB.approvalId = result.approval.id;
  const notificationsB = await request(h.app)
    .get(`/api/v1/businesses/${businessB}/notifications`)
    .set('Authorization', `Bearer ${ownerB.token}`);
  const notificationB = (notificationsB.body as NotificationList).data[0];
  if (notificationB === undefined) throw new Error('expected a notification');
  rowsOfB.notificationId = notificationB.id;
  // Day 8: one service, offer and audience in Business B's Brain.
  for (const [path, param, body] of [
    ['services', 'serviceId', { name: 'B service' }],
    ['offers', 'offerId', { title: 'B offer' }],
    ['audiences', 'audienceId', { name: 'B audience' }],
  ] as const) {
    const item = await request(h.app)
      .post(`/api/v1/businesses/${businessB}/brain/${path}`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send(body);
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    rowsOfB[param] = (item.body as { id: string }).id;
  }
  // Day 9: a brochure upload started in Business B.
  const brochure = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/brain/brochures`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({ fileName: 'B brochure.pdf', contentType: 'application/pdf', sizeBytes: 1024 });
  expect(brochure.status, JSON.stringify(brochure.body)).toBe(201);
  rowsOfB.brochureId = (brochure.body as { brochure: { id: string } }).brochure.id;
  // Day 15: the brochure upload's clean-up task, in Business B's scheduled-task registry.
  const tasksB = await request(h.app)
    .get(`/api/v1/businesses/${businessB}/scheduled-tasks?module=brain`)
    .set('Authorization', `Bearer ${ownerB.token}`);
  expect(tasksB.status, JSON.stringify(tasksB.body)).toBe(200);
  rowsOfB.taskId = (tasksB.body as { data: { id: string }[] }).data[0]?.id ?? '';
  // Day 12: one media asset in Business B.
  const mediaB = await h.database.forBusiness(businessB).mediaAsset.create({
    data: {
      businessId: businessB,
      kind: 'image',
      status: 'ready',
      fileName: 'b-hero.png',
      contentType: 'image/png',
      sizeBytes: 1024,
      storageKey: `businesses/${businessB}/media/01950000-0000-7000-8000-000000000099/original.png`,
    },
  });
  rowsOfB.mediaId = mediaB.id;
  // Week 4 day 23: a site in Business B, its home page, one section and a saved section template.
  const siteB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/sites`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({ name: 'B site' });
  expect(siteB.status, JSON.stringify(siteB.body)).toBe(201);
  const siteOfB = siteB.body as { id: string; draftVersion: number };
  rowsOfB.siteId = siteOfB.id;
  const pagesB = await request(h.app)
    .get(`/api/v1/businesses/${businessB}/sites/${siteOfB.id}/pages`)
    .set('Authorization', `Bearer ${ownerB.token}`);
  rowsOfB.pageId = (pagesB.body as { data: { id: string }[] }).data[0]?.id ?? '';
  const sectionB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/sites/${siteOfB.id}/pages/${rowsOfB.pageId}/sections`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({
      draftVersion: siteOfB.draftVersion,
      content: { type: 'hero', version: 1, heading: 'B hero' },
    });
  expect(sectionB.status, JSON.stringify(sectionB.body)).toBe(201);
  rowsOfB.sectionId = (sectionB.body as { sections: { id: string }[] }).sections[0]?.id ?? '';
  const templateB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/section-templates`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({
      name: 'B template',
      content: { type: 'cta', version: 1, heading: 'B', button: { label: 'Go', href: '/' } },
    });
  expect(templateB.status, JSON.stringify(templateB.body)).toBe(201);
  rowsOfB.templateId = (templateB.body as { id: string }).id;
  // Week 4 day 24: a published version of B's site (the row only; the snapshot is the worker's).
  const versionB = await h.database.forBusiness(businessB).siteVersion.create({
    data: {
      businessId: businessB,
      siteId: siteOfB.id,
      number: 1,
      contentHash: '0'.repeat(64),
      snapshotKey: `sites/${siteOfB.id}/versions/1.json`,
      pageCount: 1,
      publishedByKind: 'member',
      jobId: `isolation-${siteOfB.id}`,
    },
  });
  rowsOfB.versionId = versionB.id;
  // Week 4 day 26: a domain of B's site (the row only; Vercel is not called here).
  const domainB = await h.database.forBusiness(businessB).siteDomain.create({
    data: {
      businessId: businessB,
      siteId: siteOfB.id,
      domain: `isolation-${siteOfB.id.slice(-12)}.example.com`,
      mode: 'subdomain',
    },
  });
  rowsOfB.domainId = domainB.id;
  // Week 4 day 27: a website form of B (contact form sections).
  const websiteFormB = await h.database.forBusiness(businessB).form.create({
    data: {
      businessId: businessB,
      name: 'B website form',
      fields: [
        { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
      ],
      submitLabel: 'Send',
      successMessage: 'Thanks',
    },
  });
  rowsOfB.websiteFormId = websiteFormB.id;
  // Day 11: two contacts with the same phone (a duplicate flag), a tag and a custom field in B.
  const contactB = async (name: string) => {
    const res = await request(h.app)
      .post(`/api/v1/businesses/${businessB}/contacts`)
      .set('Authorization', `Bearer ${ownerB.token}`)
      .send({ name, phone: '98400 12345', tags: ['B tag'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { id: string }).id;
  };
  rowsOfB.contactId = await contactB('B contact');
  await contactB('B contact twin');
  const tagsB = await request(h.app)
    .get(`/api/v1/businesses/${businessB}/contacts/tags`)
    .set('Authorization', `Bearer ${ownerB.token}`);
  rowsOfB.tagId = (tagsB.body as { data: { id: string }[] }).data[0]?.id ?? '';
  // Week 5: a segment in B.
  const segmentB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/contacts/segments`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({
      name: 'B segment',
      rules: { match: 'all', items: [{ field: 'lead_status', op: 'is', values: ['new'] }] },
    });
  expect(segmentB.status, JSON.stringify(segmentB.body)).toBe(201);
  rowsOfB.segmentId = (segmentB.body as { id: string }).id;
  const fieldB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/contacts/fields`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({ label: 'B field', type: 'text' });
  expect(fieldB.status, JSON.stringify(fieldB.body)).toBe(201);
  rowsOfB.fieldId = (fieldB.body as { id: string }).id;
  const duplicatesB = await request(h.app)
    .get(`/api/v1/businesses/${businessB}/contacts/duplicates`)
    .set('Authorization', `Bearer ${ownerB.token}`);
  rowsOfB.duplicateId = (duplicatesB.body as { data: { id: string }[] }).data[0]?.id ?? '';
  // Day 12: a contact import and a contact export in Business B.
  const importB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/contacts/imports`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({ fileName: 'B leads.csv', contentType: 'text/csv', sizeBytes: 1024 });
  expect(importB.status, JSON.stringify(importB.body)).toBe(201);
  rowsOfB.importId = (importB.body as { import: { id: string } }).import.id;
  const exportB = await request(h.app)
    .post(`/api/v1/businesses/${businessB}/contacts/exports`)
    .set('Authorization', `Bearer ${ownerB.token}`)
    .send({});
  expect(exportB.status, JSON.stringify(exportB.body)).toBe(202);
  rowsOfB.exportId = (exportB.body as { id: string }).id;
  // Day 16: a Facebook Page that sends its leads to B, a lead form on it and one lead.
  const dbB = h.database.forBusiness(businessB);
  const connectionB = await dbB.connectedAccount.create({
    data: { businessId: businessB, provider: 'meta', status: 'active' },
  });
  const pageB = await dbB.connectedAsset.create({
    data: {
      businessId: businessB,
      connectedAccountId: connectionB.id,
      kind: 'page',
      externalId: '880001',
      name: 'B Page',
      selected: true,
      leadWebhookStatus: 'subscribed',
      checkedAt: new Date(),
    },
  });
  rowsOfB.assetId = pageB.id;
  // Day 18: an ad account of B, with its monthly spend limit.
  const adAccountB = await dbB.connectedAsset.create({
    data: {
      businessId: businessB,
      connectedAccountId: connectionB.id,
      kind: 'ad_account',
      externalId: '660001',
      name: 'B ads',
      currency: 'INR',
      selected: true,
      checkedAt: new Date(),
    },
  });
  rowsOfB.adAccountId = adAccountB.id;
  await dbB.businessSetting.create({
    data: {
      businessId: businessB,
      key: monthlySpendLimitSetting('660001'),
      value: { amountMinor: 1_000_000, currency: 'INR' },
    },
  });
  const formB = await dbB.leadForm.create({
    data: {
      businessId: businessB,
      metaFormId: '990001',
      pageExternalId: '880001',
      name: 'B form',
      origin: 'marketing_os',
      createdByType: 'system',
    },
  });
  rowsOfB.formId = formB.id;
  const leadB = await dbB.metaLead.create({
    data: {
      businessId: businessB,
      metaLeadId: '770001',
      metaFormId: '990001',
      metaPageId: '880001',
      leadFormId: formB.id,
      contactOutcome: 'no_contact',
      via: 'webhook',
      submittedAt: new Date(),
    },
  });
  rowsOfB.leadId = leadB.id;
  // Day 17: a campaign draft in B. `:step` names a step of the wizard, not a row.
  const draftB = await dbB.campaignDraft.create({
    data: {
      businessId: businessB,
      adAccountExternalId: '660001',
      adAccountName: 'B ads',
      adAccountCurrency: 'INR',
      adAccountTimezone: 'Asia/Kolkata',
      schemaVersion: 1,
      createdByType: 'system',
    },
  });
  rowsOfB.draftId = draftB.id;
  // Day 19: a campaign in B, with its ad set, creative and ad.
  const campaignB = await dbB.campaign.create({
    data: {
      businessId: businessB,
      draftId: draftB.id,
      status: 'failed',
      name: 'B campaign',
      goal: 'leads',
      leadMethod: 'instant_form',
      adAccountExternalId: '660001',
      adAccountName: 'B ads',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      budgetMinor: 50_000n,
      budgetType: 'daily',
      budgetLevel: 'campaign',
      requestedByType: 'system',
    },
  });
  const part = { businessId: businessB, campaignId: campaignB.id, name: 'B campaign' };
  const adSetB = await dbB.adSet.create({ data: part });
  const creativeB = await dbB.adCreative.create({ data: part });
  await dbB.ad.create({
    data: {
      businessId: businessB,
      adSetId: adSetB.id,
      creativeId: creativeB.id,
      name: 'B campaign',
    },
  });
  rowsOfB.campaignId = campaignB.id;
  rowsOfB.step = 'campaign';
});

afterAll(() => h.close());

const routes = BUSINESS_ROUTES as readonly BusinessRouteSpec[];
const label = (r: BusinessRouteSpec) => `${r.method} /businesses/{businessId}${r.path}`;

describe('business route registry', () => {
  it('lists every business route once, each with a permission', () => {
    const keys = routes.map(label);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThanOrEqual(8);
    for (const route of routes) expect(route.permission).toMatch(/^[a-z]+\.[a-z]+$/);
  });

  it('covers every business route mounted in the app (none is added outside the registry)', () => {
    const prefix = '/api/v1/businesses/:businessId';
    const mounted = mountedRoutes(h.app)
      .filter((r) => r.path === prefix || r.path.startsWith(`${prefix}/`))
      .map((r) => `${r.method} /businesses/{businessId}${r.path.slice(prefix.length)}`);
    expect(mounted.length).toBeGreaterThanOrEqual(routes.length);
    expect([...new Set(mounted)].sort()).toEqual(routes.map(label).sort());
    // Everything else the app serves is a known non-business route.
    const others = mountedRoutes(h.app)
      .filter((r) => !r.path.startsWith(prefix))
      .map((r) => `${r.method} ${r.path}`)
      .sort();
    expect(others).toEqual(
      [
        'GET /api/v1/health',
        'GET /api/v1/ready',
        'GET /api/v1/openapi.json',
        'GET /api/v1/docs',
        'GET /api/v1/me',
        'POST /api/v1/businesses',
        'POST /api/v1/invitations/accept',
        // Meta's callbacks and the public deletion status (day 13): signed by Meta, no sign-in.
        'POST /api/v1/connections/meta/deauthorize',
        'POST /api/v1/connections/meta/data-deletion',
        'GET /api/v1/connections/meta/data-deletion/:code',
        // Meta's lead webhook (day 16): the handshake and the signed notification, no sign-in.
        'GET /api/v1/webhooks/meta',
        'POST /api/v1/webhooks/meta',
        // The forwarder of a shared Meta app (day 22): signed by our other deployment; 404 while it is off.
        'POST /api/v1/forwarder/pages/claim',
        'POST /api/v1/forwarder/pages/release',
        'POST /api/v1/forwarder/pages/sync',
        'POST /api/v1/forwarder/events',
        // Forms on customers' websites (day 27): no sign-in, the business from the page's Origin; tested in
        // modules/website/forms.integration.test.ts.
        'OPTIONS /api/v1/public/forms/:formId/start',
        'OPTIONS /api/v1/public/forms/:formId/submissions',
        'POST /api/v1/public/forms/:formId/start',
        'POST /api/v1/public/forms/:formId/submissions',
      ].sort(),
    );
  });

  it('has a row of Business B for every ID in a route path', () => {
    const params = new Set(routes.flatMap((r) => [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1])));
    for (const param of params) {
      expect(
        rowsOfB[param ?? ''],
        `add a Business B row for :${param ?? ''} in beforeAll`,
      ).toBeTypeOf('string');
    }
  });
});

describe.each(routes.map((r) => [label(r), r] as const))('%s', (_label, route) => {
  it('needs sign-in (401)', async () => {
    expectError(await send(route, url(route, businessB)), 401, 'UNAUTHENTICATED');
  });

  it('a non-member gets 404 with no data, even as Owner of another business', async () => {
    const res = await send(route, url(route, businessB, rowsOfB), ownerA);
    expectError(res, 404, 'NOT_FOUND');
    expect(Object.keys(res.body as object)).toEqual(['error']);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('Isolation B');
    expect(text).not.toContain(adminB.email);
  });

  it('an unknown or malformed business ID is 404', async () => {
    expectError(await send(route, url(route, randomUUID()), ownerA), 404, 'NOT_FOUND');
    expectError(await send(route, url(route, 'nope'), ownerA), 404, 'NOT_FOUND');
  });

  // `:questionId` names an onboarding question (data in the contract), not a row of the business.
  if (/:(?!questionId\b)\w+Id\b/.test(route.path)) {
    it("another business's row ID under my business is 404 and changes nothing", async () => {
      const res = await send(route, url(route, businessA, rowsOfB), ownerA);
      expectError(res, 404, 'NOT_FOUND');
      expect(Object.keys(res.body as object)).toEqual(['error']);
      const members = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/members?limit=100`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((members.body as { data: Member[] }).data).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: rowsOfB.memberId, role: 'admin' })]),
      );
      const invitations = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/invitations?status=pending`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((invitations.body as { data: InvitationResponse[] }).data.map((i) => i.id)).toContain(
        rowsOfB.invitationId,
      );
      const approval = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/approvals/${rowsOfB.approvalId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((approval.body as Approval).status).toBe('pending');
      const unread = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/notifications?unread=true`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((unread.body as NotificationList).data.map((n) => n.id)).toContain(
        rowsOfB.notificationId,
      );
      const brochure = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/brain/brochures/${rowsOfB.brochureId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(brochure.body).toMatchObject({ status: 'uploading', fileName: 'B brochure.pdf' });
      // Day 15: B's scheduled task is not paused, cancelled, moved or run.
      const task = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/scheduled-tasks/${rowsOfB.taskId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(task.body).toMatchObject({
        status: 'scheduled',
        title: 'Remove an unfinished brochure upload',
        lastRunAt: null,
      });
      for (const [path, param, label] of [
        ['services', 'serviceId', 'name'],
        ['offers', 'offerId', 'title'],
        ['audiences', 'audienceId', 'name'],
      ] as const) {
        const items = await request(h.app)
          .get(`/api/v1/businesses/${businessB}/brain/${path}`)
          .set('Authorization', `Bearer ${ownerB.token}`);
        expect((items.body as { data: Record<string, unknown>[] }).data).toEqual([
          expect.objectContaining({
            id: rowsOfB[param],
            [label]: expect.stringMatching(/^B /) as unknown,
          }),
        ]);
      }
      // Day 11: B's contact, tag, field and duplicate flag are untouched.
      const contact = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/contacts/${rowsOfB.contactId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(contact.body).toMatchObject({ name: 'B contact', leadStatus: 'new', tags: ['B tag'] });
      const tags = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/contacts/tags`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((tags.body as { data: { id: string; name: string }[] }).data).toEqual([
        expect.objectContaining({ id: rowsOfB.tagId, name: 'B tag' }),
      ]);
      const fields = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/contacts/fields`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect((fields.body as { data: { id: string; label: string }[] }).data).toEqual([
        expect.objectContaining({ id: rowsOfB.fieldId, label: 'B field' }),
      ]);
      const open = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/contacts/duplicates/count`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(open.body).toEqual({ open: 1 });
      // Day 16: B's Page still sends its leads to B; B's form and lead are unchanged.
      const pages = await h.database
        .forBusiness(businessB)
        .connectedAsset.findMany({ where: { id: rowsOfB.assetId ?? '' } });
      expect(pages).toEqual([
        expect.objectContaining({ leadWebhookStatus: 'subscribed', selected: true }),
      ]);
      const formB = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/lead-forms/${rowsOfB.formId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(formB.body).toMatchObject({ name: 'B form', leadsCount: 0 });
      const leadB = await request(h.app)
        .get(`/api/v1/businesses/${businessB}/leads/${rowsOfB.leadId ?? ''}`)
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(leadB.body).toMatchObject({ metaLeadId: '770001', contactOutcome: 'no_contact' });
      // Day 18: B's monthly spend limit is what B set.
      const limitB = await request(h.app)
        .get(
          `/api/v1/businesses/${businessB}/connections/meta/ad-accounts/${rowsOfB.adAccountId ?? ''}/spend-limit`,
        )
        .set('Authorization', `Bearer ${ownerB.token}`);
      expect(limitB.body).toMatchObject({ limit: { amountMinor: 1_000_000, currency: 'INR' } });
    });
  }
});
