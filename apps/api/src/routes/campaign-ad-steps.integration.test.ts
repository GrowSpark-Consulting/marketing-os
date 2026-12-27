/**
 * Campaign drafts, steps 3 (ad) and 4 (lead collection), sending images to Meta, and the AI help (Week 3
 * plan day 18; D28), on recorded Meta responses and a fake AI, never live calls. Every route: success,
 * invalid input, wrong role and another business's draft (404). Each rule by itself is tested in
 * packages/gateway ad-rules.test.ts and packages/ai campaign-ai.test.ts.
 */
import { randomUUID } from 'node:crypto';
import {
  adCopySchema,
  adPolicyCheckSchema,
  audienceSuggestionsSchema,
  type CampaignDraft,
} from '@marketing-os/contracts';
import { fixture, type Recorded } from '@marketing-os/connector-meta/testing';
import { AD_IMAGE_CLAIM_MS, CAMPAIGN_GOAL_FLAGS } from '@marketing-os/gateway';
import { createUnavailableStorage } from '@marketing-os/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectError } from '../test/accounts-harness.js';
import {
  ACCOUNT,
  CAMPAIGN,
  codes,
  createCampaignHarness,
  refusedCodes,
  TARGETING,
  warningCodes,
  type Business,
} from '../test/campaign-harness.js';

/** The media storage: what the worker would read, by key. */
const files = new Map<string, Uint8Array>();
const harness = createCampaignHarness({
  storage: {
    ...createUnavailableStorage(),
    read: (key) => {
      const file = files.get(key);
      return file === undefined
        ? Promise.reject(new Error(`no file ${key}`))
        : Promise.resolve(file);
    },
  },
});
const { h, meta, newBusiness, connected, newDraft, save, read, activity } = harness;
afterAll(() => h.close());

let main: Awaited<ReturnType<typeof connected>>;
let other: Business;
beforeAll(async () => {
  main = await connected();
  other = await newBusiness();
}, 60_000);
beforeEach(() => {
  h.aiProvider.reset();
  meta.setRoutes(TARGETING);
});

// Image jobs a test did not look at: the next one starts without them.
afterEach(async () => {
  answering(uploaded);
  await h.deliverEmails();
});

const db = (b: Business) => h.database.forBusiness(b.id);

/** An image as the media library leaves it: ready, with its clean file in storage. */
async function image(b: Business, more: object = {}, bytes = 'image bytes'): Promise<string> {
  const id = randomUUID();
  const storageKey = `businesses/${b.id}/media/${id}/original.jpg`;
  files.set(storageKey, Buffer.from(bytes));
  await db(b).mediaAsset.create({
    data: {
      id,
      businessId: b.id,
      kind: 'image',
      status: 'ready',
      fileName: 'clinic.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 200_000,
      width: 1080,
      height: 1080,
      storageKey,
      ...more,
    },
  });
  return id;
}

const TEXTS = {
  primaryText: 'Book your free dental check-up this week.',
  headline: 'Free dental check-up',
  callToAction: 'sign_up',
};
const singleAd = (mediaId: string) => ({
  format: 'single_image',
  cards: [{ mediaId }],
  ...TEXTS,
});
const ad = (draft: CampaignDraft) => {
  if (draft.steps.ad === undefined) throw new Error('step 3 missing');
  return draft.steps.ad;
};
const leads = (draft: CampaignDraft) => {
  if (draft.steps.leadCollection === undefined) throw new Error('step 4 missing');
  return draft.steps.leadCollection;
};

const UPLOAD = `POST act_${ACCOUNT}/adimages`;
const uploads = () =>
  meta.requests().filter((r) => r.method === 'POST' && r.url.pathname.endsWith('/adimages'));
const answering = (...answers: Recorded[]) => {
  meta.setRoutes({ ...TARGETING, [UPLOAD]: answers });
};
const uploaded = fixture('ad-image-uploaded');

/** A form of the business's connected Page. */
async function leadForm(b: Business, more: object = {}): Promise<string> {
  const page = await db(b).connectedAsset.findFirst({
    where: { kind: 'page', externalId: '2001001001' },
  });
  if (page === null) throw new Error('page missing');
  await db(b).connectedAsset.update({ where: { id: page.id }, data: { selected: true } });
  const form = await db(b).leadForm.create({
    data: {
      businessId: b.id,
      metaFormId: String(Date.now()) + String(Math.floor(Math.random() * 1000)),
      pageExternalId: page.externalId,
      name: 'Check-up form',
      origin: 'marketing_os',
      privacyPolicy: { url: 'https://sunrise.example.com/privacy', linkText: 'Privacy' },
      createdByType: 'user',
      ...more,
    },
  });
  return form.id;
}

describe('step 3: the ad', () => {
  it('takes an image of the media library and the texts, and becomes valid', async () => {
    const draft = await newDraft(main);
    const mediaId = await image(main);
    const saved = await save(main, draft, 'ad', singleAd(mediaId));
    expect(ad(saved)).toMatchObject({
      status: 'valid',
      issues: [],
      warnings: [],
      available: true,
      data: {
        format: 'single_image',
        cards: [{ mediaId, headline: null, description: null, imageStatus: 'waiting' }],
        ...TEXTS,
      },
      policyCheck: null,
    });
    // Only the fields sent change; null clears.
    const changed = await save(main, draft, 'ad', { headline: 'Healthy teeth', description: null });
    expect(ad(changed).data).toMatchObject({ headline: 'Healthy teeth', format: 'single_image' });
    expect(codes(ad(await save(main, draft, 'ad', { callToAction: null })))).toEqual([
      'callToAction:required',
    ]);
    // Asking Meta is the job's work, never the save's.
    expect(meta.requests()).toEqual([]);
    const entry = (await activity(main, 'campaign_draft.step_saved')).find(
      (a) => a.entity?.id === draft.id,
    );
    expect(entry?.metadata).toMatchObject({ step: 'ad', stepStatuses: { ad: 'incomplete' } });
    // Neither the file's place in storage nor its name leaves the API.
    expect(JSON.stringify(changed)).not.toMatch(/original\.jpg|clinic\.jpg/);
  });

  it('saves a carousel of 2 to 10 cards with their own texts; 11 are refused', async () => {
    const draft = await newDraft(main);
    const [one, two] = [await image(main), await image(main, { width: 1200, height: 628 })];
    const cards = [
      { mediaId: one, headline: 'Cleaning' },
      { mediaId: two, description: 'From our dentists' },
    ];
    const saved = await save(main, draft, 'ad', { format: 'carousel', cards, ...TEXTS });
    expect(ad(saved).status).toBe('valid');
    expect(warningCodes(ad(saved))).toEqual(['image_will_be_cropped']);
    const alone = await save(main, draft, 'ad', { cards: cards.slice(0, 1) });
    expect(ad(alone).status).toBe('incomplete');
    const many = Array.from({ length: 11 }, () => ({ mediaId: one }));
    expect(ad(await save(main, draft, 'ad', { cards: many.slice(0, 10) })).status).toBe('valid');
    expectError(
      await main.call('patch', `/campaign-drafts/${draft.id}/steps/ad`, { cards: many }),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('saves an image that breaks Meta’s rules with the reason, and sends nothing', async () => {
    answering(uploaded);
    const draft = await newDraft(main);
    const saved = await save(
      main,
      draft,
      'ad',
      singleAd(await image(main, { width: 1080, height: 1920 })),
    );
    expect(codes(ad(saved))).toEqual(['cards.0.mediaId:image_shape']);
    await h.deliverEmails();
    expect(uploads()).toEqual([]);
  });

  it('refuses an image of another business or none, and keeps one deleted later as an issue', async () => {
    const draft = await newDraft(main);
    const foreign = await image(other);
    const patch = (body: object, as = main.editor) =>
      main.call('patch', `/campaign-drafts/${draft.id}/steps/ad`, body, as);
    for (const mediaId of [foreign, randomUUID()]) {
      const res = await patch({ cards: [{ mediaId }] });
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(refusedCodes(res)).toEqual(['cards.0.mediaId:unknown_media']);
    }
    for (const body of [
      { cards: [{ mediaId: 'not-an-id' }] },
      { format: 'video' },
      { primaryText: 'a'.repeat(2001) },
      { headline: '' },
      { callToAction: 'BUY' },
      { cards: [{ mediaId: foreign, imageStatus: 'sent' }] },
      { imageHash: 'x' },
    ]) {
      expectError(await patch(body), 400, 'VALIDATION_ERROR');
    }
    expectError(await patch({ headline: 'Hi' }, main.viewer), 403, 'FORBIDDEN');
    expectError(
      await other.call('patch', `/campaign-drafts/${draft.id}/steps/ad`, { headline: 'Hi' }),
      404,
      'NOT_FOUND',
    );
    expect(ad(await read(main, draft)).savedAt).toBeNull();

    const mediaId = await image(main);
    await save(main, draft, 'ad', singleAd(mediaId));
    await db(main).mediaAsset.update({ where: { id: mediaId }, data: { deletedAt: new Date() } });
    expect(codes(ad(await read(main, draft)))).toEqual(['cards.0.mediaId:image_missing']);
    // Saving the texts still works; the image has to be replaced.
    expect(ad(await save(main, draft, 'ad', { headline: 'Hi' })).status).toBe('invalid');
  });
});

describe('sending images to the ad account', () => {
  it('sends each file once per ad account, however often it is used', async () => {
    answering(uploaded);
    const draft = await newDraft(main);
    const mediaId = await image(main, {}, 'the clean file');
    await save(main, draft, 'ad', singleAd(mediaId));
    await h.deliverEmails();
    expect(uploads()).toHaveLength(1);
    expect(uploads()[0]?.form?.get('bytes')).toBe(Buffer.from('the clean file').toString('base64'));
    expect(ad(await read(main, draft)).data.cards[0]?.imageStatus).toBe('sent');
    const row = await db(main).metaAdImage.findFirst({ where: { mediaAssetId: mediaId } });
    expect(row).toMatchObject({
      adAccountExternalId: ACCOUNT,
      status: 'sent',
      imageHash: '02bee5277ec507b6fd0f9b9ff2f22d9c',
      claimedBy: null,
    });
    const [entry] = (await activity(main, 'ads.image_uploaded')).filter(
      (a) => a.entity?.id === mediaId,
    );
    expect(entry).toMatchObject({
      actor: { type: 'system' },
      metadata: { adAccountExternalId: ACCOUNT, draftId: draft.id },
    });

    // Chosen again here, on two cards of another draft: nothing is sent, and no job is made.
    await save(main, draft, 'ad', singleAd(mediaId));
    const second = await newDraft(main);
    const again = await save(main, second, 'ad', {
      format: 'carousel',
      cards: [{ mediaId }, { mediaId }],
      ...TEXTS,
    });
    expect(ad(again).data.cards.map((c) => c.imageStatus)).toEqual(['sent', 'sent']);
    await h.deliverEmails();
    expect(uploads()).toHaveLength(1);
  });

  it('an image still being prepared is sent with a later save of any step', async () => {
    answering(uploaded);
    const draft = await newDraft(main);
    const mediaId = await image(main, { status: 'processing', width: null, height: null });
    const saved = await save(main, draft, 'ad', singleAd(mediaId));
    expect(codes(ad(saved))).toEqual(['cards.0.mediaId:image_not_ready']);
    await h.deliverEmails();
    expect(uploads()).toEqual([]);
    await db(main).mediaAsset.update({
      where: { id: mediaId },
      data: { status: 'ready', width: 1080, height: 1080 },
    });
    await save(main, draft, 'campaign', { name: 'Ready now' });
    await h.deliverEmails();
    expect(uploads()).toHaveLength(1);
    expect(ad(await read(main, draft))).toMatchObject({
      status: 'valid',
      data: { cards: [{ imageStatus: 'sent' }] },
    });
  });

  it('shows a file Facebook refused; picking it again tries once more', async () => {
    answering(fixture('error-image-refused'), uploaded);
    const draft = await newDraft(main);
    const mediaId = await image(main);
    await save(main, draft, 'ad', singleAd(mediaId));
    await h.deliverEmails();
    const refused = ad(await read(main, draft));
    expect(codes(refused)).toEqual(['cards.0.mediaId:image_refused']);
    expect(refused.data.cards[0]?.imageStatus).toBe('refused');
    // Changing a text does not send it again; picking it does.
    await save(main, draft, 'ad', { headline: 'Another headline' });
    await h.deliverEmails();
    expect(uploads()).toHaveLength(1);
    await save(main, draft, 'ad', { cards: [{ mediaId }] });
    await h.deliverEmails();
    expect(uploads()).toHaveLength(2);
    expect(ad(await read(main, draft)).status).toBe('valid');
    // Meta's own words never reach anyone.
    expect(JSON.stringify(refused) + h.logs.join('\n')).not.toContain('cannot be used');
  });

  it('an outage leaves the image waiting and the job is tried again', async () => {
    answering(fixture('error-server'), uploaded);
    const draft = await newDraft(main);
    await save(main, draft, 'ad', singleAd(await image(main)));
    await expect(h.deliverEmails()).rejects.toThrow('SERVICE_UNAVAILABLE');
    expect(ad(await read(main, draft)).data.cards[0]?.imageStatus).toBe('waiting');
    await h.deliverEmails();
    expect(ad(await read(main, draft)).data.cards[0]?.imageStatus).toBe('sent');
  });

  it('two jobs never send the same file; a claim left by a crash is taken over later', async () => {
    answering(uploaded);
    const draft = await newDraft(main);
    const mediaId = await image(main);
    await save(main, draft, 'ad', singleAd(mediaId));
    const claimedAt = (agoMs: number) =>
      db(main).metaAdImage.updateMany({
        where: { mediaAssetId: mediaId },
        data: {
          status: 'sending',
          claimedBy: 'another-job',
          claimedAt: new Date(h.clock.now.getTime() - agoMs),
        },
      });
    await claimedAt(1000);
    await h.deliverEmails();
    expect(uploads()).toEqual([]);
    expect(ad(await read(main, draft)).data.cards[0]?.imageStatus).toBe('waiting');
    await claimedAt(AD_IMAGE_CLAIM_MS + 1000);
    await save(main, draft, 'ad', { headline: 'Once more' });
    await h.deliverEmails();
    expect(uploads()).toHaveLength(1);
    expect(ad(await read(main, draft)).data.cards[0]?.imageStatus).toBe('sent');
  });
});

describe('step 4: how leads are collected', () => {
  it('an instant form of this business, with its privacy link; the buttons follow', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
    await save(b, draft, 'ad', { ...singleAd(await image(b)), callToAction: 'book_now' });
    const formId = await leadForm(b);
    const saved = await save(b, draft, 'lead_collection', {
      method: 'instant_form',
      leadFormId: formId,
    });
    expect(leads(saved)).toMatchObject({
      status: 'valid',
      available: true,
      data: {
        method: 'instant_form',
        leadForm: {
          id: formId,
          name: 'Check-up form',
          pageExternalId: '2001001001',
          privacyPolicyUrl: 'https://sunrise.example.com/privacy',
        },
        landingPageUrl: null,
      },
    });
    // Step 3's button no longer fits, and says so.
    expect(codes(ad(saved))).toEqual(['callToAction:call_to_action_not_allowed']);
    expect(ad(saved).callToActions).not.toContain('book_now');
    const list = await b.call('get', '/campaign-drafts');
    expect((list.body as { data: { stepStatuses: object }[] }).data[0]?.stepStatuses).toMatchObject(
      { ad: 'invalid', leadCollection: 'valid', payment: 'not_started' },
    );

    const page = await save(b, draft, 'lead_collection', {
      method: 'landing_page',
      landingPageUrl: 'https://sunrise.example.com/check-up?utm=ad',
    });
    expect(leads(page).status).toBe('valid');
    expect(leads(page).data.leadForm?.id).toBe(formId);
    expect(ad(page).status).toBe('valid');

    // The form is archived at Meta: the draft says so when it is opened again.
    await save(b, draft, 'lead_collection', { method: 'instant_form' });
    await db(b).leadForm.update({ where: { id: formId }, data: { status: 'archived' } });
    expect(codes(leads(await read(b, draft)))).toEqual(['leadForm:lead_form_not_usable']);
    await db(b).leadForm.update({ where: { id: formId }, data: { status: 'active' } });
    await db(b).connectedAsset.updateMany({ where: { kind: 'page' }, data: { selected: false } });
    expect(codes(leads(await read(b, draft)))).toEqual(['leadForm:lead_form_not_usable']);
  });

  it('refuses addresses nobody else can open, another business’s form, WhatsApp, and a Viewer', async () => {
    const draft = await newDraft(main);
    const patch = (body: object, as = main.editor) =>
      main.call('patch', `/campaign-drafts/${draft.id}/steps/lead_collection`, body, as);
    for (const landingPageUrl of [
      'sunrise.example.com',
      'ftp://sunrise.example.com',
      'javascript:alert(1)',
      'http://localhost:3000/offer',
      'http://127.0.0.1/offer',
      'http://[::1]/offer',
      'https://intranet/offer',
      'https://crm.internal/offer',
      'https://user:secret@sunrise.example.com',
      `https://sunrise.example.com/${'a'.repeat(2048)}`,
    ]) {
      expectError(await patch({ landingPageUrl }), 400, 'VALIDATION_ERROR');
    }
    const foreignForm = await db(other).leadForm.create({
      data: {
        businessId: other.id,
        metaFormId: String(Date.now()),
        pageExternalId: '2001001001',
        name: 'Theirs',
        origin: 'marketing_os',
        createdByType: 'user',
      },
    });
    for (const leadFormId of [foreignForm.id, randomUUID()]) {
      const res = await patch({ method: 'instant_form', leadFormId });
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(refusedCodes(res)).toEqual(['leadFormId:unknown_lead_form']);
    }
    const whatsapp = await patch({ method: 'whatsapp_chat' });
    expectError(whatsapp, 400, 'VALIDATION_ERROR');
    expect(refusedCodes(whatsapp)).toEqual(['method:method_not_available']);
    expectError(await patch({ method: 'phone' }), 400, 'VALIDATION_ERROR');
    expectError(await patch({ method: 'landing_page' }, main.viewer), 403, 'FORBIDDEN');
    expectError(
      await other.call('patch', `/campaign-drafts/${draft.id}/steps/lead_collection`, {}),
      404,
      'NOT_FOUND',
    );
    expect(leads(await read(main, draft)).savedAt).toBeNull();
  });

  it('WhatsApp chat opens with its flag, and closes again as an issue', async () => {
    const b = await connected();
    const draft = await newDraft(b);
    const flag = await db(b).featureFlag.create({
      data: { businessId: b.id, key: CAMPAIGN_GOAL_FLAGS.whatsapp_chats, enabled: true },
    });
    const saved = await save(b, draft, 'lead_collection', { method: 'whatsapp_chat' });
    expect(leads(saved).status).toBe('valid');
    expect(ad(saved).callToActions).toEqual(['whatsapp_message']);
    await db(b).featureFlag.update({ where: { id: flag.id }, data: { enabled: false } });
    expect(codes(leads(await read(b, draft)))).toEqual(['method:method_not_available']);
  });
});

/** What the Business Brain holds, some of it not for ads. */
async function fillBrain(b: Business, fields: object = {}) {
  const res = await b.call('patch', '/brain', {
    fields: {
      'profile.businessName': 'Sunrise Dental',
      'tone.voice': ['friendly'],
      'tone.languages': ['ta', 'en'],
      'tone.wordsToAvoid': ['cheap'],
      'locations.serviceAreas': ['Chennai', 'Tambaram'],
      'contact.phone': '+914428150001',
      ...fields,
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const by = { businessId: b.id, updatedByType: 'user' as const };
  await db(b).brainService.create({
    data: { ...by, name: 'Teeth cleaning', priceAmountMinor: 150_000n, priceCurrency: 'INR' },
  });
  await db(b).brainService.create({ data: { ...by, name: 'Secret draft', status: 'draft' } });
  await db(b).brainOffer.create({
    data: { ...by, title: 'Diwali offer 40% off', endsOn: new Date('2020-01-01') },
  });
  await db(b).brainOffer.create({
    data: { ...by, title: 'New year check-up', endsOn: new Date('2099-01-01') },
  });
}

const variants = {
  variants: ['one', 'two', 'three'].map((n) => ({
    primary_text: `Teeth cleaning for ₹1,500, idea ${n}.`,
    headline: 'Teeth cleaning',
    call_to_action: 'sign_up',
    why: 'It names your service and its price.',
  })),
};

describe('AI help', () => {
  let b: Awaited<ReturnType<typeof connected>>;
  let draft: CampaignDraft;
  const post = (path: string, body?: object, as?: Business['editor']) =>
    b.call('post', `/campaign-drafts/${draft.id}/${path}`, body, as);
  beforeAll(async () => {
    b = await connected();
    await fillBrain(b);
    draft = await newDraft(b);
    await save(b, draft, 'campaign', CAMPAIGN);
  }, 60_000);

  describe('ad copy', () => {
    it('writes three variants from accepted Business Brain content only, and saves nothing', async () => {
      h.aiProvider.answerJson(variants);
      const res = await post('ad-copy', { wish: 'Stress the price' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const copy = adCopySchema.parse(res.body);
      expect(copy).toMatchObject({ language: 'ta', credits: 10 });
      expect(copy.variants.map((v) => v.why)).toHaveLength(3);
      const [call] = h.aiProvider.calls;
      expect(call?.instructions).toContain('in Tamil');
      expect(call?.input).toContain('Service: Teeth cleaning');
      expect(call?.input).toContain('Tone of voice: Friendly');
      expect(call?.input).toContain('New year check-up');
      // Not accepted, over, or not needed for an ad.
      expect(call?.input).not.toMatch(/Secret draft|Diwali|\+9144/);
      expect(ad(await read(b, draft)).savedAt).toBeNull();
      // Users see credits only (D14).
      expect(JSON.stringify(res.body)).not.toMatch(/token|gpt/i);
    });

    it('offers only the buttons that go with step 4, in the language asked for', async () => {
      const own = await newDraft(b);
      await save(b, own, 'lead_collection', { method: 'instant_form' });
      h.aiProvider.answerJson(variants);
      const res = await b.call('post', `/campaign-drafts/${own.id}/ad-copy`, { language: 'en' });
      expect(adCopySchema.parse(res.body).language).toBe('en');
      expect(h.aiProvider.calls[0]?.instructions).toContain('in English');
      expect(variants.variants[0]?.call_to_action).toBe('sign_up');
      h.aiProvider.reset();
      const bad = {
        variants: variants.variants.map((v) => ({ ...v, call_to_action: 'book_now' })),
      };
      h.aiProvider.answerJson(bad, bad);
      expectError(
        await b.call('post', `/campaign-drafts/${own.id}/ad-copy`, {}),
        503,
        'SERVICE_UNAVAILABLE',
        'ai_answer_unusable',
      );
    });

    it('asks once more after a broken answer, then says so; writing by hand still works', async () => {
      h.aiProvider.answerJson({ raw: 'not json' }, variants);
      const again = await post('ad-copy', {});
      expect(again.status).toBe(200);
      expect(adCopySchema.parse(again.body).credits).toBe(20);

      h.aiProvider.reset();
      h.aiProvider.answerJson({ variants: [] }, { raw: 'not json' }, variants);
      const failed = await post('ad-copy', {});
      expectError(failed, 503, 'SERVICE_UNAVAILABLE', 'ai_answer_unusable');
      expect((failed.body as { error: { message: string } }).error.message).toContain(
        'write the ad yourself',
      );
      expect(h.aiProvider.calls).toHaveLength(2);
      const saved = await save(b, draft, 'ad', { primaryText: 'Written by hand.' });
      expect(ad(saved).data.primaryText).toBe('Written by hand.');
    });

    it('AI down is a clear 503', async () => {
      h.aiProvider.failWith('unavailable');
      const res = await post('ad-copy', {});
      expectError(res, 503, 'SERVICE_UNAVAILABLE', 'ai_unavailable');
      expect((res.body as { error: { message: string } }).error.message).toMatch(
        /not available right now.*write the ad yourself/,
      );
    });

    it('the same Idempotency-Key asks the AI once', async () => {
      h.aiProvider.answerJson(variants);
      const send = () => post('ad-copy', {}).set('Idempotency-Key', 'copy-once');
      const [first, second] = [await send(), await send()];
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.body).toEqual(first.body);
      expect(h.aiProvider.calls).toHaveLength(1);
    });

    it('refuses wrong input, a Viewer, another business, and an empty Business Brain', async () => {
      for (const body of [{ language: 'fr' }, { wish: 'a'.repeat(501) }, { tone: 'loud' }]) {
        expectError(await post('ad-copy', body), 400, 'VALIDATION_ERROR');
      }
      expectError(await post('ad-copy', {}, b.viewer), 403, 'FORBIDDEN');
      expectError(
        await other.call('post', `/campaign-drafts/${draft.id}/ad-copy`, {}),
        404,
        'NOT_FOUND',
      );
      const empty = await newDraft(main);
      expectError(
        await main.call('post', `/campaign-drafts/${empty.id}/ad-copy`, {}),
        409,
        'CONFLICT',
        'brain_too_empty',
      );
      expect(h.aiProvider.calls).toEqual([]);
    });
  });

  describe('audience suggestions', () => {
    const answer = (more: object = {}) => ({
      audiences: [
        {
          name: 'Families in Chennai',
          why: 'You serve Chennai and clean teeth.',
          places: ['Chennai', 'Tambaram'],
          age_min: 25,
          age_max: 45,
          gender: 'all',
          interests: ['Yoga', 'Parenting'],
          ...more,
        },
      ],
    });

    it('turns places and interests into Meta’s, and `apply` saves step 2 as it is', async () => {
      h.aiProvider.answerJson(answer());
      const res = await post('audience-suggestions');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { suggestions, credits } = audienceSuggestionsSchema.parse(res.body);
      expect(credits).toBe(1);
      expect(suggestions).toHaveLength(1);
      expect(suggestions[0]).toMatchObject({
        name: 'Families in Chennai',
        why: 'You serve Chennai and clean teeth.',
        locations: [{ type: 'city', key: '1023191', name: 'Chennai' }],
        interests: [{ id: '6003306084421', name: 'Yoga' }],
        notFound: ['Tambaram', 'Parenting'],
      });
      expect((await read(b, draft)).steps.adSet.savedAt).toBeNull();
      const saved = await save(b, draft, 'ad_set', suggestions[0]?.apply ?? {});
      expect(saved.steps.adSet.data).toMatchObject({
        ageMin: 25,
        ageMax: 45,
        locations: [{ name: 'Chennai', radiusKm: null }],
        interests: [{ name: 'Yoga' }],
      });
      // Meta was only read.
      expect(new Set(meta.requests().map((r) => r.method))).toEqual(new Set(['GET']));
    });

    it('a special ad category gives an audience its rules allow', async () => {
      const own = await newDraft(b);
      await save(b, own, 'campaign', { ...CAMPAIGN, specialAdCategories: ['housing'] });
      h.aiProvider.answerJson(answer({ gender: 'female', places: ['Chennai'] }));
      const res = await b.call('post', `/campaign-drafts/${own.id}/audience-suggestions`);
      const [suggestion] = audienceSuggestionsSchema.parse(res.body).suggestions;
      const saved = await save(b, own, 'ad_set', suggestion?.apply ?? {});
      expect(codes(saved.steps.adSet)).toEqual(['budget:required']);
      expect(saved.steps.adSet.data).toMatchObject({ gender: 'all', interests: [], ageMax: 65 });
    });

    it('without a place, the business’s own address is used', async () => {
      const own = await connected();
      await fillBrain(own, { 'locations.address': '12 Beach Road, Chennai' });
      const ownDraft = await newDraft(own);
      h.aiProvider.answerJson(answer({ places: [] }));
      const res = await own.call('post', `/campaign-drafts/${ownDraft.id}/audience-suggestions`);
      const [suggestion] = audienceSuggestionsSchema.parse(res.body).suggestions;
      expect(suggestion?.apply.locations).toEqual([{ type: 'business_address', radiusKm: 15 }]);
      expect(suggestion?.locations[0]?.name).toBe('12 Beach Road, Chennai');
    });

    it('refuses a Viewer and another business; Meta or the AI being down is a clear 503', async () => {
      expectError(await post('audience-suggestions', undefined, b.viewer), 403, 'FORBIDDEN');
      expectError(
        await other.call('post', `/campaign-drafts/${draft.id}/audience-suggestions`),
        404,
        'NOT_FOUND',
      );
      h.aiProvider.failWith('unavailable', undefined, 1);
      expectError(await post('audience-suggestions'), 503, 'SERVICE_UNAVAILABLE', 'ai_unavailable');
      h.aiProvider.reset();
      h.aiProvider.answerJson(answer({ places: ['Tambaram'], interests: ['Swimming'] }));
      meta.setRoutes({ 'search?type=adgeolocation': fixture('error-server') });
      const down = await connected();
      await fillBrain(down);
      const downDraft = await newDraft(down);
      meta.setRoutes({ 'search?type=adgeolocation': fixture('error-server') });
      expectError(
        await down.call('post', `/campaign-drafts/${downDraft.id}/audience-suggestions`),
        503,
        'SERVICE_UNAVAILABLE',
        'meta_unavailable',
      );
    });
  });

  describe('policy check', () => {
    const flag = {
      topic: 'personal_attributes',
      field: 'primary_text',
      quote: 'Are you diabetic?',
      reason: 'It says something personal about the reader.',
      suggestion: 'Care for people with diabetes.',
    };

    it('lists possible problems, never blocks, and is kept until the texts change', async () => {
      const own = await newDraft(b);
      const mediaId = await image(b);
      await save(b, own, 'ad', { ...singleAd(mediaId), primaryText: 'Are you diabetic? Call us.' });
      h.aiProvider.answerJson({ flags: [flag] });
      const res = await b.call('post', `/campaign-drafts/${own.id}/policy-check`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const check = adPolicyCheckSchema.parse(res.body);
      expect(check).toMatchObject({ credits: 1, flags: [flag] });
      const after = ad(await read(b, own));
      expect(after.status).toBe('valid');
      expect(after.policyCheck).toEqual({ checkedAt: check.checkedAt, flags: [flag] });
      const [entry] = (await activity(b, 'campaign_draft.policy_checked')).filter(
        (a) => a.entity?.id === own.id,
      );
      expect(entry).toMatchObject({ actor: { type: 'user' }, metadata: { flags: 1 } });
      // Another step keeps it; new words make it out of date.
      await save(b, own, 'campaign', { name: 'Diabetes care' });
      expect(ad(await read(b, own)).policyCheck).not.toBeNull();
      const changed = await save(b, own, 'ad', { primaryText: 'Care for people with diabetes.' });
      expect(ad(changed).policyCheck).toBeNull();
    });

    it('needs a text; refuses a Viewer and another business; AI down is a clear 503', async () => {
      const own = await newDraft(b);
      const check = (as?: Business['editor']) =>
        b.call('post', `/campaign-drafts/${own.id}/policy-check`, undefined, as);
      expectError(await check(), 409, 'CONFLICT', 'no_ad_text');
      expect(h.aiProvider.calls).toEqual([]);
      expectError(await check(b.viewer), 403, 'FORBIDDEN');
      expectError(
        await other.call('post', `/campaign-drafts/${own.id}/policy-check`),
        404,
        'NOT_FOUND',
      );
      await save(b, own, 'ad', { headline: 'Healthy teeth' });
      h.aiProvider.answerJson({ flags: [flag] }, { flags: [flag] });
      expectError(await check(), 503, 'SERVICE_UNAVAILABLE', 'ai_answer_unusable');
      expect(ad(await read(b, own)).policyCheck).toBeNull();
    });
  });

  it('AI paused: a clear 503 for all three, and the wizard still works by hand', async () => {
    // The provider refuses our account: the AI layer pauses itself (this harness's own flag). Last test.
    await save(b, draft, 'ad', { headline: 'Healthy teeth' });
    h.aiProvider.failWith('account', 'insufficient_quota', 1);
    for (const path of ['ad-copy', 'audience-suggestions', 'policy-check']) {
      const res = await post(path);
      expectError(res, 503, 'SERVICE_UNAVAILABLE', 'ai_paused');
      expect((res.body as { error: { message: string } }).error.message).toContain('yourself');
    }
    expect(h.aiProvider.calls).toHaveLength(1);
    const mediaId = await image(b);
    expect(ad(await save(b, draft, 'ad', singleAd(mediaId))).status).toBe('valid');
  });
});
