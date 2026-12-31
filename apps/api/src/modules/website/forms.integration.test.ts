/**
 * Website module, day 27: forms (team routes) and the public form endpoint. The live site is made by hand here (a site
 * version with the form and a live claim of its host), as the publish job would leave it; the job itself is tested in
 * apps/worker. Checks: roles, another business's form is 404, the business comes from the Origin and never from the
 * body, spam gets the same answer and is stored with its reason only, consent proof and UTM tags are kept.
 */
import { randomUUID } from 'node:crypto';
import type { Form, FormSubmission } from '@marketing-os/contracts';
import { asSystemIn, claimDomain, markDomainLive } from '@marketing-os/gateway';
import { getContext } from '@marketing-os/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, expectError, type TestUser } from '../../test/accounts-harness.js';

const h = createHarness({
  publicFormLimits: {
    perIpAndFormPerMinute: 30,
    perFormPerMinute: 60,
    minFillSeconds: 3,
    startTokenHours: 24,
  },
});
const owner = h.user('owner');
const editor = h.user('editor');
const viewer = h.user('viewer');
const stranger = h.user('stranger');
let businessId: string;
let otherBusinessId: string;
let siteId: string;
let form: Form;
let otherForm: Form;
const host = `forms-${h.run.slice(0, 8).toLowerCase()}.example.com`;
const origin = `https://${host}`;

type Method = 'get' | 'post' | 'patch' | 'delete';

function call(method: Method, user: TestUser, rest: string, body?: object, business = businessId) {
  const req = request(h.app)
    [method](`/api/v1/businesses/${business}${rest}`)
    .set('Authorization', `Bearer ${user.token}`);
  return body === undefined ? req : req.send(body);
}

const formBody = {
  name: 'Book a check-up',
  fields: [
    { id: 'name', label: 'Your name', type: 'text', required: true, contactField: 'name' },
    { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
    {
      id: 'when',
      label: 'When?',
      type: 'choice',
      required: false,
      options: ['Morning', 'Evening'],
      contactField: null,
    },
  ],
  consentChannels: ['whatsapp'],
  successMessage: 'Thank you. We will call you soon.',
};

/** What the publish job leaves: a version with the form, the site live on it, its host claimed and live. */
async function makeLive(business: string, site: string, published: Form, claimHost: string | null) {
  await asSystemIn(h.database, business, `test-${randomUUID()}`, async () => {
    const ctx = getContext();
    const version = await ctx.db.siteVersion.create({
      data: {
        businessId: business,
        siteId: site,
        number: 1,
        contentHash: '0'.repeat(64),
        snapshotKey: `sites/${site}/versions/1.json`,
        pageCount: 1,
        forms: [
          {
            id: published.id,
            name: published.name,
            fields: published.fields,
            consents: published.consents,
            submitLabel: published.submitLabel,
            successMessage: published.successMessage,
            continueOnWhatsapp: published.continueOnWhatsapp,
          },
        ],
        publishedByKind: 'user',
        jobId: `test-${randomUUID()}`,
      },
    });
    await ctx.db.site.updateMany({ where: { id: site }, data: { liveVersionId: version.id } });
    if (claimHost !== null) {
      await claimDomain(ctx, claimHost, site);
      await markDomainLive(ctx, claimHost);
    }
  });
}

function publicCall(path: string, from: string | null = origin) {
  const req = request(h.app).post(`/api/v1/public/forms/${path}`);
  return from === null ? req : req.set('Origin', from);
}

async function startToken(formId = form.id): Promise<string> {
  const res = await publicCall(`${formId}/start`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { token: string }).token;
}

function later(seconds: number) {
  h.clock.now = new Date(h.clock.now.getTime() + seconds * 1000);
}

function submission(token: string, extra: Record<string, unknown> = {}) {
  return {
    submissionId: randomUUID(),
    startToken: token,
    pageUrl: `${origin}/offers/check-up?utm_source=facebook&utm_campaign=winter&fbclid=abc`,
    answers: { name: 'Asha Rao', phone: '098400 12345', when: 'Morning' },
    consents: ['whatsapp'],
    honeypot: '',
    ...extra,
  };
}

async function submissions(formId = form.id): Promise<{ data: FormSubmission[] }> {
  const res = await call('get', owner, `/forms/${formId}/submissions`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { data: FormSubmission[] };
}

beforeAll(async () => {
  businessId = (await h.createBusiness(owner, 'Website forms')).id;
  await h.addMember(businessId, owner, editor, 'editor');
  await h.addMember(businessId, owner, viewer, 'viewer');
  otherBusinessId = (await h.createBusiness(stranger, 'Other website forms')).id;
  const site = await call('post', owner, '/sites', { name: 'Forms site' });
  expect(site.status, JSON.stringify(site.body)).toBe(201);
  siteId = (site.body as { id: string }).id;
  const created = await call('post', owner, '/forms', formBody);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  form = created.body as Form;
  await makeLive(businessId, siteId, form, host);

  const otherSite = await call('post', stranger, '/sites', { name: 'Other' }, otherBusinessId);
  const other = await call('post', stranger, '/forms', formBody, otherBusinessId);
  otherForm = other.body as Form;
  await makeLive(otherBusinessId, (otherSite.body as { id: string }).id, otherForm, null);
});

afterAll(() => h.close());

describe('forms (team)', () => {
  it('creates a form with our consent wording (Editor)', async () => {
    const res = await call('post', editor, '/forms', { ...formBody, name: 'Editor form' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const made = res.body as Form;
    expect(made).toMatchObject({
      name: 'Editor form',
      submitLabel: 'Send',
      version: 1,
      usedOn: [],
    });
    expect(made.consents).toEqual([
      { channel: 'whatsapp', wording: expect.stringContaining('Website forms') as string },
    ]);
  });

  it('refuses a viewer, a form without phone or email, and an unknown field', async () => {
    expectError(await call('post', viewer, '/forms', formBody), 403, 'FORBIDDEN');
    const noContact = await call('post', owner, '/forms', {
      ...formBody,
      fields: [formBody.fields[0]],
    });
    expectError(noContact, 400, 'VALIDATION_ERROR');
    expectError(
      await call('post', owner, '/forms', { ...formBody, businessId }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('refuses a custom field of another business', async () => {
    const res = await call('post', owner, '/forms', {
      ...formBody,
      fields: [
        ...formBody.fields,
        {
          id: 'budget',
          label: 'Budget',
          type: 'text',
          required: false,
          contactField: 'custom_field',
          customFieldId: randomUUID(),
        },
      ],
    });
    expectError(res, 400, 'VALIDATION_ERROR');
  });

  it('lists, reads and changes a form; an old version is 409', async () => {
    const list = await call('get', viewer, '/forms');
    expect(list.status).toBe(200);
    expect((list.body as { data: Form[] }).data.map((f) => f.id)).toContain(form.id);
    const made = (await call('post', owner, '/forms', { ...formBody, name: 'To change' }))
      .body as Form;
    const changed = await call('patch', editor, `/forms/${made.id}`, {
      version: 1,
      name: 'Changed',
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ name: 'Changed', version: 2 });
    expectError(
      await call('patch', editor, `/forms/${made.id}`, { version: 1, name: 'Again' }),
      409,
      'CONFLICT',
      'draft_changed',
    );
    expectError(
      await call('patch', viewer, `/forms/${made.id}`, { version: 2, name: 'No' }),
      403,
      'FORBIDDEN',
    );
  });

  it('deletes a form that no page shows; a live form is 409 form_in_use', async () => {
    const made = (await call('post', owner, '/forms', { ...formBody, name: 'To delete' }))
      .body as Form;
    expect((await call('delete', editor, `/forms/${made.id}?version=1`)).status).toBe(204);
    expectError(await call('get', owner, `/forms/${made.id}`), 404, 'NOT_FOUND');
    expectError(
      await call('delete', owner, `/forms/${form.id}?version=${form.version}`),
      409,
      'CONFLICT',
      'form_in_use',
    );
  });

  it("another business's form is 404 on every route", async () => {
    for (const [method, rest, body] of [
      ['get', `/forms/${otherForm.id}`, undefined],
      ['patch', `/forms/${otherForm.id}`, { version: 1, name: 'Mine' }],
      ['delete', `/forms/${otherForm.id}?version=1`, undefined],
      ['get', `/forms/${otherForm.id}/submissions`, undefined],
    ] as const) {
      expectError(await call(method, owner, rest, body), 404, 'NOT_FOUND');
    }
  });
});

describe('public form endpoint', () => {
  it('answers CORS only for the live host of the site', async () => {
    const preflight = await request(h.app)
      .options(`/api/v1/public/forms/${form.id}/submissions`)
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(origin);
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();

    for (const from of [null, 'https://unknown.example.com', `http://${host}`, 'null']) {
      const res = await publicCall(`${form.id}/start`, from);
      expectError(res, 404, 'NOT_FOUND');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it("a form of another business through this site's host is 404", async () => {
    expectError(await publicCall(`${otherForm.id}/start`), 404, 'NOT_FOUND');
    const token = await startToken();
    later(5);
    expectError(
      await publicCall(`${otherForm.id}/submissions`).send(submission(token)),
      404,
      'NOT_FOUND',
    );
  });

  it('stores a good submission as a contact with consent proof and UTM tags', async () => {
    const token = await startToken();
    later(10);
    const body = submission(token);
    const res = await publicCall(`${form.id}/submissions`).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body).toEqual({ status: 'received' });
    expect(res.headers['access-control-allow-origin']).toBe(origin);

    // A repeat: the same answer, nothing more.
    const again = await publicCall(`${form.id}/submissions`).send(body);
    expect(again.status).toBe(202);

    const stored = (await submissions()).data.filter((s) => s.outcome !== 'spam');
    expect(stored).toHaveLength(1);
    const [first] = stored;
    expect(first).toMatchObject({
      siteId,
      pagePath: '/offers/check-up',
      consents: ['whatsapp'],
      outcome: 'created',
      spamReason: null,
      utm: { source: 'facebook', medium: null, campaign: 'winter', content: null, term: null },
    });
    expect(first?.answers.map((a) => a.fieldId)).toEqual(['name', 'phone', 'when']);
    const contact = await call('get', owner, `/contacts/${first?.contactId ?? ''}`);
    expect(contact.status, JSON.stringify(contact.body)).toBe(200);
    expect(JSON.stringify(contact.body)).toContain('Asha Rao');
  });

  it('a body that names a business is refused; the business is the host’s', async () => {
    const token = await startToken();
    later(10);
    expectError(
      await publicCall(`${form.id}/submissions`).send(
        submission(token, { businessId: otherBusinessId }),
      ),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('keeps spam with its reason only and the same answer', async () => {
    const quick = await startToken();
    const tooFast = await publicCall(`${form.id}/submissions`).send(submission(quick));
    expect(tooFast.status).toBe(202);
    expect(tooFast.body).toEqual({ status: 'received' });
    later(10);
    const honeypot = await publicCall(`${form.id}/submissions`).send(
      submission(await startToken(), { honeypot: 'http://spam.example' }),
    );
    expect(honeypot.status).toBe(202);
    later(10);
    const forged = await publicCall(`${form.id}/submissions`).send(
      submission(`v1.${Date.now() - 60_000}.forged`),
    );
    expect(forged.status).toBe(202);

    const spam = (await submissions()).data.filter((s) => s.outcome === 'spam');
    expect(spam.map((s) => s.spamReason).sort()).toEqual(['bad_token', 'honeypot', 'too_fast']);
    for (const row of spam) {
      expect(row).toMatchObject({ answers: [], consents: [], contactId: null });
    }
  });

  it('checks the answers against the live form', async () => {
    const token = await startToken();
    later(10);
    const res = await publicCall(`${form.id}/submissions`).send(
      submission(token, { answers: { name: 'Asha', phone: 'call me', when: 'Night', extra: 'x' } }),
    );
    expectError(res, 400, 'VALIDATION_ERROR');
    const fields = (res.body as { error: { details: { fields: Record<string, string> } } }).error
      .details.fields;
    expect(Object.keys(fields).sort()).toEqual(['extra', 'phone', 'when']);
  });

  it('limits submissions per IP and form', async () => {
    const limited = createHarness({
      publicFormLimits: {
        perIpAndFormPerMinute: 1,
        perFormPerMinute: 60,
        minFillSeconds: 3,
        startTokenHours: 24,
      },
    });
    try {
      const first = await request(limited.app)
        .post(`/api/v1/public/forms/${form.id}/submissions`)
        .set('Origin', origin)
        .send(submission('v1.1.x'));
      expect(first.status).toBe(202);
      const second = await request(limited.app)
        .post(`/api/v1/public/forms/${form.id}/submissions`)
        .set('Origin', origin)
        .send(submission('v1.1.x'));
      expectError(second, 429, 'RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});
