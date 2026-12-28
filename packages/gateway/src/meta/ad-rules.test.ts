/** Day 18: every rule of steps 3 (ad) and 4 (lead collection), one by one (D28). */
import { afterAll, describe, expect, it } from 'vitest';
import {
  adTextsHash,
  adTextsOf,
  buttonsFor,
  checkAdStep,
  checkLeadCollectionStep,
  currentPolicyCheck,
  EMPTY_AD_STEP,
  EMPTY_LEAD_COLLECTION_STEP,
  hasAdText,
  leadMethodsFor,
  sendableImages,
  type AdFacts,
  type AdMedia,
  type AdVideoFacts,
  type LeadFormFacts,
  type StoredAdData,
} from './ad-rules.js';
import type { AdVideoThumbnail } from '@marketing-os/contracts';
import { videoLimitProblem } from './ad-videos.js';
import type { StepCheck } from './campaign-rules.js';

const A = '01a2b755-0000-7000-8000-00000000000a';
const B = '01a2b755-0000-7000-8000-00000000000b';
const image = (more: Partial<AdMedia> = {}): AdMedia => ({
  kind: 'image',
  status: 'ready',
  contentType: 'image/jpeg',
  sizeBytes: 200_000,
  width: 1080,
  height: 1080,
  ...more,
});
const facts = (a: AdMedia | null, b: AdMedia | null = image()): AdFacts => ({
  media: new Map([
    ...(a === null ? [] : [[A, a] as const]),
    ...(b === null ? [] : [[B, b] as const]),
  ]),
  images: new Map(),
  video: null,
});
const card = (mediaId: string, headline: string | null = null) => ({
  mediaId,
  headline,
  description: null,
});
const single: StoredAdData = {
  format: 'single_image',
  cards: [card(A)],
  video: null,
  primaryText: 'Book your free check-up this week.',
  headline: 'Free dental check-up',
  description: null,
  callToAction: 'sign_up',
};
const carousel: StoredAdData = { ...single, format: 'carousel', cards: [card(A), card(B)] };
const BUTTONS = buttonsFor('instant_form', []);
const check = (data: StoredAdData, about: AdFacts = facts(image())) =>
  checkAdStep(data, about, BUTTONS);
const seen = new Set<string>();
const codes = (result: StepCheck) => {
  for (const item of [...result.issues, ...result.warnings]) seen.add(item.code);
  return result.issues.map((i) => `${i.path}:${i.code}`);
};
const warned = (result: StepCheck) => {
  codes(result);
  return result.warnings.map((w) => `${w.path}:${w.code}`);
};

afterAll(() => {
  // Every code of steps 3 and 4 in the contract can be met (steps 1 and 2: campaign-rules.test.ts).
  expect([...seen].sort()).toEqual([
    'call_to_action_not_allowed',
    'card_count',
    'image_missing',
    'image_not_ready',
    'image_refused',
    'image_shape',
    'image_too_large',
    'image_too_small',
    'image_type',
    'image_will_be_cropped',
    'lead_form_not_usable',
    'method_not_available',
    'required',
    'text_may_be_cut',
    'video_failed',
    'video_missing',
    'video_not_ready',
    'video_too_large',
    'video_type',
  ]);
});

describe('step 3: what is needed', () => {
  it('one image, texts and a button make it valid', () => {
    expect(check(single)).toEqual({ status: 'valid', issues: [], warnings: [] });
    expect(check(carousel)).toEqual({ status: 'valid', issues: [], warnings: [] });
  });

  it('empty: incomplete, with every missing field; the description is optional', () => {
    const result = check({ ...EMPTY_AD_STEP, cards: [] });
    expect(result.status).toBe('incomplete');
    expect(codes(result)).toEqual([
      'format:required',
      'cards:required',
      'primaryText:required',
      'headline:required',
      'callToAction:required',
    ]);
  });

  it('counts the images: one for a single image, at least two for a carousel', () => {
    expect(codes(check({ ...single, cards: [card(A), card(B)] }))).toEqual(['cards:card_count']);
    const half = check({ ...carousel, cards: [card(A)] });
    expect(codes(half)).toEqual(['cards:required']);
    expect(half.status).toBe('incomplete');
  });

  it('a carousel needs no headline of its own when every card has one', () => {
    const cards = [card(A, 'Clean teeth'), card(B, 'Bright smile')];
    expect(codes(check({ ...carousel, headline: null, cards }))).toEqual([]);
    expect(codes(check({ ...carousel, headline: null }))).toEqual(['headline:required']);
    expect(codes(check({ ...single, headline: null, cards: [card(A, 'Only here')] }))).toEqual([
      'headline:required',
    ]);
  });

  it('refuses a button that does not go with an instant form', () => {
    expect(codes(check({ ...single, callToAction: 'book_now' }))).toEqual([
      'callToAction:call_to_action_not_allowed',
    ]);
  });
});

describe('step 3: images', () => {
  const problem = (media: AdMedia | null, data: StoredAdData = single) =>
    codes(check(data, facts(media)));

  it.each([
    ['deleted', null, 'image_missing'],
    ['failed', image({ status: 'failed' }), 'image_missing'],
    ['a video', image({ kind: 'video', contentType: 'video/mp4' }), 'image_type'],
    ['WebP', image({ contentType: 'image/webp' }), 'image_type'],
    ['GIF', image({ contentType: 'image/gif' }), 'image_type'],
    ['processing', image({ status: 'processing', width: null, height: null }), 'image_not_ready'],
    ['over 30 MB', image({ sizeBytes: 30 * 1024 * 1024 + 1 }), 'image_too_large'],
    ['599 px wide', image({ width: 599, height: 599 }), 'image_too_small'],
    ['a tall story image', image({ width: 1080, height: 1920 }), 'image_shape'],
    ['a banner', image({ width: 2000, height: 800 }), 'image_shape'],
  ])('%s', (_name, media, code) => {
    expect(problem(media)).toEqual([`cards.0.mediaId:${code}`]);
    // Nothing that breaks a rule is sent to Meta.
    expect(sendableImages(single, facts(media).media)).toEqual([]);
  });

  it('takes the edges of what Meta allows: 600 px, 4:5 and 1.91:1 with 1 % tolerance', () => {
    expect(problem(image({ width: 600, height: 600 }))).toEqual([]);
    expect(problem(image({ width: 1080, height: 1350 }))).toEqual([]);
    expect(problem(image({ width: 1200, height: 628 }))).toEqual([]);
    expect(problem(image({ width: 1080, height: 1364 }))).toEqual(['cards.0.mediaId:image_shape']);
  });

  it('a carousel image may have another shape, with a warning, but needs 600 px both ways', () => {
    const wide = check(carousel, facts(image({ width: 1200, height: 628 })));
    expect(codes(wide)).toEqual([]);
    expect(warned(wide)).toEqual(['cards.0.mediaId:image_will_be_cropped']);
    expect(warned(check(carousel, facts(image({ width: 1080, height: 1110 }))))).toEqual([]);
    expect(problem(image({ width: 1200, height: 599 }), carousel)).toEqual([
      'cards.0.mediaId:image_too_small',
    ]);
  });

  it('shows an image Facebook refused, which may still be tried again', () => {
    const about = { ...facts(image()), images: new Map([[A, 'refused' as const]]) };
    expect(codes(check(single, about))).toEqual(['cards.0.mediaId:image_refused']);
    expect(sendableImages(single, about.media)).toEqual([A]);
  });

  it('sends each image once, however many cards show it, and none before a format is chosen', () => {
    const { media } = facts(image());
    expect(sendableImages({ ...carousel, cards: [card(A), card(B), card(A)] }, media)).toEqual([
      A,
      B,
    ]);
    expect(sendableImages({ ...single, format: null }, media)).toEqual([]);
  });
});

describe('step 3: a video (day 22, D32)', () => {
  const film = (more: Partial<AdMedia> = {}): AdMedia => ({
    ...image({ kind: 'video', contentType: 'video/mp4', width: null, height: null }),
    ...more,
  });
  const withVideo = (thumbnail: AdVideoThumbnail | null = { source: 'suggested', id: '600' }) => ({
    ...single,
    format: 'single_video' as const,
    video: { mediaId: A, thumbnail },
  });
  const sent = (more: Partial<AdVideoFacts>): AdVideoFacts => ({
    status: 'ready',
    reason: null,
    durationMs: null,
    width: null,
    height: null,
    ...more,
  });

  it('needs the video and its thumbnail; the cards chosen before are left alone', () => {
    // Card A is a video, which no image ad could use.
    expect(check(withVideo(), facts(film()))).toEqual({
      status: 'valid',
      issues: [],
      warnings: [],
    });
    const empty = check({ ...withVideo(), video: null });
    expect(codes(empty)).toEqual(['video.mediaId:required']);
    expect(empty.status).toBe('incomplete');
    expect(codes(check(withVideo(null), facts(film())))).toEqual(['video.thumbnail:required']);
  });

  it.each([
    ['deleted', null, 'video_missing'],
    ['failed', film({ status: 'failed' }), 'video_missing'],
    ['processing', film({ status: 'processing' }), 'video_not_ready'],
    ['an image', image(), 'video_type'],
    ['WebM', film({ contentType: 'video/webm' }), 'video_type'],
    ['over 2 GB', film({ sizeBytes: 2 * 1024 ** 3 + 1 }), 'video_too_large'],
  ])('%s', (_name, media, code) => {
    expect(codes(check(withVideo(), facts(media)))).toEqual([`video.mediaId:${code}`]);
  });

  it('on its way is no problem; one Facebook cannot use is, with the reason', () => {
    const at = (video: AdVideoFacts) => check(withVideo(), { ...facts(film()), video });
    for (const status of ['waiting', 'processing', 'ready'] as const) {
      expect(codes(at(sent({ status })))).toEqual([]);
    }
    const failed = at(sent({ status: 'failed', reason: 'Too long.' }));
    expect(codes(failed)).toEqual(['video.mediaId:video_failed']);
    expect(failed.issues[0]?.message).toBe('Too long.');
    expect(at(sent({ status: 'failed' })).issues[0]?.message).toContain('Choose another one');
  });

  it('an image as thumbnail follows the rules of images, except for the shape', () => {
    const own = withVideo({ source: 'media', mediaId: B });
    const thumbnail = (media: AdMedia | null) => codes(check(own, facts(film(), media)));
    expect(thumbnail(image({ width: 1080, height: 1920 }))).toEqual([]);
    expect(thumbnail(null)).toEqual(['video.thumbnail:image_missing']);
    expect(thumbnail(image({ contentType: 'image/webp' }))).toEqual(['video.thumbnail:image_type']);
    const refused = { ...facts(film()), images: new Map([[B, 'refused' as const]]) };
    expect(codes(check(own, refused))).toEqual(['video.thumbnail:image_refused']);
    // Only the thumbnail goes to the image library, never the cards of an earlier format.
    expect(sendableImages(own, facts(image(), image()).media)).toEqual([B]);
    expect(sendableImages(withVideo(), facts(image()).media)).toEqual([]);
  });

  it('the policy check does not read the texts of unused cards', () => {
    const cards = [card(A, 'Old card')];
    expect(adTextsOf({ ...withVideo(), cards })).toEqual(adTextsOf(withVideo()));
  });

  it.each([
    [{ durationMs: 999 }, 'shorter than 1 second'],
    [{ durationMs: 40 * 60_000 + 1 }, 'up to 40 minutes'],
    [{ width: 249, height: 249 }, '250 pixels wide'],
    [{ width: 1000, height: 1900 }, 'too tall'],
    [{ width: 2000, height: 1000 }, 'too wide'],
  ])('%o cannot be sent', (more, words) => {
    expect(videoLimitProblem({ durationMs: null, width: null, height: null, ...more })).toContain(
      words,
    );
  });
  it('takes the edges, and does not judge what it does not know', () => {
    for (const [durationMs, width, height] of [
      [null, null, null],
      [1000, 1080, 1920],
      [40 * 60_000, 1920, 1080],
    ] as const) {
      expect(videoLimitProblem({ durationMs, width, height })).toBeNull();
    }
  });
});

describe('step 3: text lengths are warnings', () => {
  it('warns above what Facebook shows, which is less in a carousel', () => {
    const data = { ...single, primaryText: 'a'.repeat(125), headline: 'b'.repeat(40) };
    expect(warned(check(data))).toEqual([]);
    expect(warned(check({ ...data, primaryText: 'a'.repeat(126) }))).toEqual([
      'primaryText:text_may_be_cut',
    ]);
    const inCarousel = check({
      ...data,
      format: 'carousel',
      cards: [card(A, 'c'.repeat(36)), card(B)],
    });
    expect(warned(inCarousel)).toEqual([
      'cards.0.headline:text_may_be_cut',
      'primaryText:text_may_be_cut',
      'headline:text_may_be_cut',
    ]);
    expect(inCarousel.status).toBe('valid');
  });

  it('counts letters as a reader does, also in Tamil', () => {
    // 40 letters, 80 code points.
    expect(warned(check({ ...single, headline: 'கி'.repeat(40) }))).toEqual([]);
    expect(warned(check({ ...single, headline: 'கி'.repeat(41) }))).toEqual([
      'headline:text_may_be_cut',
    ]);
  });
});

describe('step 4: how leads are collected', () => {
  const leads = leadMethodsFor('leads', new Set(['leads']));
  const form: LeadFormFacts = {
    id: A,
    name: 'Check-up',
    status: 'active',
    pageExternalId: '2001001001',
    privacyPolicyUrl: 'https://sunrise.example.com/privacy',
    pageUsable: true,
  };
  const step = (more: object) => ({ ...EMPTY_LEAD_COLLECTION_STEP, ...more });

  it('offers a form and a page; WhatsApp waits for its flag (D26)', () => {
    expect(leads).toEqual([
      { method: 'instant_form', available: true },
      { method: 'landing_page', available: true },
      { method: 'whatsapp_chat', available: false },
    ]);
    expect(leadMethodsFor(null, new Set(['leads']))).toEqual(leads);
    expect(leadMethodsFor('whatsapp_chats', new Set(['leads', 'whatsapp_chats']))).toEqual([
      { method: 'whatsapp_chat', available: true },
    ]);
    expect(leadMethodsFor('website_visits', new Set())).toEqual([
      { method: 'landing_page', available: true },
    ]);
  });

  it('needs a choice, then what goes with it', () => {
    const at = (more: object, about: LeadFormFacts | null = null) =>
      checkLeadCollectionStep(step(more), leads, about);
    expect(codes(at({}))).toEqual(['method:required']);
    expect(codes(at({ method: 'instant_form' }))).toEqual(['leadForm:required']);
    expect(codes(at({ method: 'landing_page' }))).toEqual(['landingPageUrl:required']);
    expect(at({ method: 'instant_form', leadFormId: A }, form).status).toBe('valid');
    expect(at({ method: 'landing_page', landingPageUrl: 'https://a.example.com' }).status).toBe(
      'valid',
    );
    expect(codes(at({ method: 'whatsapp_chat' }))).toEqual(['method:method_not_available']);
    // Of a goal that has nothing to choose.
    expect(checkLeadCollectionStep(step({}), leadMethodsFor('calls', new Set()), null).status).toBe(
      'valid',
    );
  });

  it.each([
    ['gone', null],
    ['archived', { ...form, status: 'archived' }],
    ['on a Page that is not connected', { ...form, pageUsable: false }],
  ])('a form that is %s cannot be used', (_name, about) => {
    const result = checkLeadCollectionStep(
      step({ method: 'instant_form', leadFormId: A }),
      leads,
      about,
    );
    expect(codes(result)).toEqual(['leadForm:lead_form_not_usable']);
    expect(result.status).toBe('invalid');
  });

  it('gives the buttons of the way chosen, else of every way that is open', () => {
    expect(buttonsFor('instant_form', leads)).not.toContain('book_now');
    expect(buttonsFor(null, leads)).toContain('book_now');
    expect(buttonsFor(null, leads)).not.toContain('whatsapp_message');
  });
});

describe('the policy check belongs to the texts it read', () => {
  it('is shown until a text changes, whatever happens to the images', () => {
    const stored = {
      checkedAt: '2026-12-27T06:00:00.000Z',
      textsHash: adTextsHash(adTextsOf(single)),
      flags: [],
    };
    expect(currentPolicyCheck(stored, single)).toEqual({
      checkedAt: '2026-12-27T06:00:00.000Z',
      flags: [],
    });
    expect(currentPolicyCheck(stored, { ...single, cards: [card(B)] })).not.toBeNull();
    expect(currentPolicyCheck(stored, { ...single, headline: 'New' })).toBeNull();
    expect(currentPolicyCheck(stored, { ...single, cards: [card(A, 'On the card')] })).toBeNull();
    expect(currentPolicyCheck(null, single)).toBeNull();
    // A text moved from one field to another is another ad.
    const [one, two] = [
      { ...single, headline: 'x', description: null },
      { ...single, headline: null, description: 'x' },
    ].map((data) => adTextsHash(adTextsOf(data)));
    expect(one).not.toBe(two);
  });

  it('knows whether there is any text to check', () => {
    expect(hasAdText(adTextsOf(EMPTY_AD_STEP))).toBe(false);
    expect(hasAdText(adTextsOf({ ...EMPTY_AD_STEP, cards: [card(A, 'Hi')] }))).toBe(true);
  });
});
