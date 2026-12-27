/**
 * Day 16 connector parts, against recorded responses (never live calls): the webhook signature and
 * payload, POST and app-token DELETE, instant forms, the Page subscription and lead reads.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createLeadForm,
  createMetaClient,
  isTicked,
  leadCreatedAt,
  MetaApiError,
  MetaConfigError,
  parseLeadgenWebhook,
  readFormLeads,
  readLead,
  readMetaWebhookVerifyToken,
  readPageLeadForms,
  signWebhookForTest,
  subscribePageToLeads,
  unsubscribePageFromApp,
  verifyWebhookSignature,
} from './index.js';
import {
  blockRealFetch,
  fixture,
  fixtureFetch,
  TEST_APP_SECRET,
  TEST_CONFIG,
  TEST_PAGE_TOKEN,
  type Recorded,
} from './test-support.js';

beforeAll(() => {
  blockRealFetch();
});

function clientWith(routes: Record<string, Recorded | Recorded[]>) {
  const recorded = fixtureFetch(routes);
  const client = createMetaClient({
    config: TEST_CONFIG,
    fetch: recorded.fetch,
    sleep: () => Promise.resolve(),
  });
  return { client, recorded };
}

describe('webhook signature (X-Hub-Signature-256)', () => {
  const raw = Buffer.from(JSON.stringify(fixture('webhook-leadgen').body));

  it('accepts Meta’s signature of the exact raw body', () => {
    expect(
      verifyWebhookSignature(raw, signWebhookForTest(raw, TEST_APP_SECRET), TEST_APP_SECRET),
    ).toBe(true);
  });

  it('refuses a missing, malformed, wrong-key or other-body signature', () => {
    const good = signWebhookForTest(raw, TEST_APP_SECRET);
    expect(verifyWebhookSignature(raw, undefined, TEST_APP_SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, '', TEST_APP_SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, good.replace('sha256=', 'sha1='), TEST_APP_SECRET)).toBe(
      false,
    );
    expect(verifyWebhookSignature(raw, `${good}00`, TEST_APP_SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, good, 'another-secret-0123456789abcdef')).toBe(false);
    // The same JSON re-serialised with other spacing is another body.
    const spaced = Buffer.from(JSON.stringify(fixture('webhook-leadgen').body, null, 2));
    expect(verifyWebhookSignature(spaced, good, TEST_APP_SECRET)).toBe(false);
  });
});

describe('parseLeadgenWebhook', () => {
  it('reads the leadgen changes of a Page webhook (IDs only)', () => {
    expect(parseLeadgenWebhook(fixture('webhook-leadgen').body)).toEqual([
      {
        leadId: '5001001001',
        pageId: '2001001001',
        formId: '4001001001',
        adId: '6001001001',
        createdTime: 1798279200,
      },
    ]);
  });

  it('skips other fields and malformed changes; null for anything but a Page webhook', () => {
    expect(
      parseLeadgenWebhook({
        object: 'page',
        entry: [
          {
            changes: [
              { field: 'feed', value: { item: 'post' } },
              { field: 'leadgen', value: { leadgen_id: 'not-digits', page_id: '1' } },
              { field: 'leadgen', value: { leadgen_id: 77, page_id: 88 } },
            ],
          },
        ],
      }),
    ).toEqual([{ leadId: '77', pageId: '88', formId: null, adId: null, createdTime: null }]);
    expect(parseLeadgenWebhook({ object: 'user', entry: [] })).toBeNull();
    expect(parseLeadgenWebhook('nope')).toBeNull();
  });
});

describe('instant forms and the Page subscription', () => {
  it('creates a form with a form-encoded POST and the Page token, never retried', async () => {
    const { client, recorded } = clientWith({
      'POST 2001001001/leadgen_forms': fixture('leadgen-form-created'),
    });
    const created = await createLeadForm(client, TEST_PAGE_TOKEN, '2001001001', {
      name: 'Free check-up',
      locale: 'EN_US',
      questions: [{ type: 'PHONE', key: 'phone' }],
      privacyPolicy: { url: 'https://example.com/privacy', linkText: 'Privacy policy' },
      thankYou: { title: 'Thanks', buttonType: 'NONE' },
      consent: {
        body: 'We would like to stay in touch.',
        checkboxes: [{ key: 'consent_whatsapp', text: 'WhatsApp is fine' }],
      },
    });
    expect(created).toEqual({ id: '4001001001' });
    const [request] = recorded.requests;
    expect(request?.method).toBe('POST');
    expect(request?.url.searchParams.get('access_token')).toBe(TEST_PAGE_TOKEN);
    expect(request?.url.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
    expect(request?.form?.get('block_display_for_non_targeted_viewer')).toBe('true');
    expect(JSON.parse(request?.form?.get('custom_disclaimer') ?? '{}')).toEqual({
      body: { text: 'We would like to stay in touch.' },
      checkboxes: [
        {
          key: 'consent_whatsapp',
          text: 'WhatsApp is fine',
          is_required: false,
          is_checked_by_default: false,
        },
      ],
    });

    // An outage while creating is not retried (a retry could make a second form).
    const down = clientWith({ 'POST 2001001001/leadgen_forms': fixture('error-server') });
    await expect(
      createLeadForm(down.client, TEST_PAGE_TOKEN, '2001001001', {
        name: 'x',
        locale: 'EN_US',
        questions: [{ type: 'PHONE', key: 'phone' }],
        privacyPolicy: { url: 'https://example.com/privacy', linkText: 'Privacy policy' },
        thankYou: { title: 'Thanks', buttonType: 'NONE' },
      }),
    ).rejects.toBeInstanceOf(MetaApiError);
    expect(down.recorded.requests).toHaveLength(1);
  });

  it('reads the forms on a Page, skipping malformed rows', async () => {
    const forms = structuredClone(fixture('leadgen-forms'));
    (forms.body as { data: unknown[] }).data.push({ name: 'no id' });
    const { client } = clientWith({ '2001001001/leadgen_forms': forms });
    const read = await readPageLeadForms(client, TEST_PAGE_TOKEN, '2001001001');
    expect(read.map((f) => f.id)).toEqual(['4001001001', '4001001002']);
  });

  it('subscribes a Page to leadgen with the Page token and releases it with the app token', async () => {
    const { client, recorded } = clientWith({
      'POST 2001001001/subscribed_apps': fixture('subscribed-apps-success'),
      'DELETE 2001001001/subscribed_apps': fixture('subscribed-apps-success'),
    });
    expect(await subscribePageToLeads(client, TEST_PAGE_TOKEN, '2001001001')).toBe(true);
    expect(await unsubscribePageFromApp(client, '2001001001')).toBe(true);
    const [post, del] = recorded.requests;
    expect(post?.form?.get('subscribed_fields')).toBe('leadgen');
    expect(del?.method).toBe('DELETE');
    expect(del?.url.searchParams.get('access_token')).toBe(
      `${TEST_CONFIG.appId}|${TEST_CONFIG.appSecret}`,
    );
  });

  it('a permission error is a MetaApiError the caller records as failed', async () => {
    const { client } = clientWith({
      'POST 2001001001/subscribed_apps': fixture('error-permission'),
    });
    const error = await subscribePageToLeads(client, TEST_PAGE_TOKEN, '2001001001').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MetaApiError);
    expect((error as MetaApiError).kind).toBe('permission_missing');
  });
});

describe('lead reads', () => {
  it('reads one lead with its answers and consent boxes', async () => {
    const { client, recorded } = clientWith({ '5001001001': fixture('lead') });
    const lead = await readLead(client, TEST_PAGE_TOKEN, '5001001001');
    expect(lead).toMatchObject({
      id: '5001001001',
      form_id: '4001001001',
      campaign_id: '6003003003',
    });
    expect(lead.custom_disclaimer_responses.map((r) => isTicked(r.is_checked))).toEqual([
      true,
      false,
    ]);
    expect(recorded.urls[0]?.searchParams.get('fields')).toContain('custom_disclaimer_responses');
    expect(leadCreatedAt(lead.created_time)?.toISOString()).toBe('2026-12-26T10:00:00.000Z');
  });

  it('reads a form’s recent leads with a time filter', async () => {
    const { client, recorded } = clientWith({ '4001001001/leads': fixture('form-leads') });
    const since = new Date('2026-12-26T09:00:00Z');
    const leads = await readFormLeads(client, TEST_PAGE_TOKEN, '4001001001', since);
    expect(leads.map((l) => l.id)).toEqual(['5001001002']);
    const filtering = JSON.parse(
      recorded.urls[0]?.searchParams.get('filtering') ?? '[]',
    ) as unknown;
    expect(filtering).toEqual([
      { field: 'time_created', operator: 'GREATER_THAN', value: since.getTime() / 1000 },
    ]);
  });

  it('only "1" or true counts as ticked', () => {
    expect(isTicked('1')).toBe(true);
    expect(isTicked(true)).toBe(true);
    expect(isTicked('')).toBe(false);
    expect(isTicked('0')).toBe(false);
    expect(isTicked(undefined)).toBe(false);
  });
});

describe('META_WEBHOOK_VERIFY_TOKEN', () => {
  it('is optional, and a malformed value stops the start without showing it', () => {
    expect(readMetaWebhookVerifyToken({})).toBeNull();
    expect(
      readMetaWebhookVerifyToken({ META_WEBHOOK_VERIFY_TOKEN: ' good-token-0123456789 ' }),
    ).toBe('good-token-0123456789');
    let error: unknown;
    try {
      readMetaWebhookVerifyToken({ META_WEBHOOK_VERIFY_TOKEN: 'short secret!' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MetaConfigError);
    expect((error as Error).message).not.toContain('short secret');
  });
});
