/**
 * The rules steps 3 (ad) and 4 (lead collection) of a campaign draft are checked against (Week 3 plan
 * day 18; V1 plan 3.1; D28). Pure functions, as campaign-rules.ts: facts in, issues and warnings out.
 *
 * Meta's rules were read in its docs on 27 Dec 2026 (Marketing API v27.0): the ad image reference (JPG or
 * PNG, 30 MB), the Facebook and Instagram feed guides (600 px wide; 4:5 to 1.91:1, 1 % tolerance), the
 * carousel guides (2 to 10 cards, square, 3 % tolerance) and the lead ads guide (buttons). Text lengths are
 * what Meta recommends; it names no hard limit, so a long text is a warning.
 */
import { createHash } from 'node:crypto';
import {
  AD_STEP_LIMITS,
  type AdPolicyCheckResult,
  type AdPolicyFlag,
  type AdStepData,
  type AdVideoStatus,
  type AdVideoThumbnail,
  type CallToAction,
  type CampaignGoal,
  type CampaignStepIssue,
  type CampaignStepWarning,
  type LeadMethod,
} from '@marketing-os/contracts';
import { callToActionsFor } from '@marketing-os/connector-meta';
import { result, type StepCheck } from './campaign-rules.js';

/** Step 3 as stored: where each image and the video is on its way to Meta is worked out when it is shown. */
export type StoredAdData = Omit<AdStepData, 'cards' | 'video'> & {
  cards: { mediaId: string; headline: string | null; description: string | null }[];
  /** Day 22. Used with the format `single_video` only; the cards then stay as they are, unused. */
  video: { mediaId: string; thumbnail: AdVideoThumbnail | null } | null;
};

/** Step 4 as stored: the form by its ID. */
export interface StoredLeadCollectionData {
  method: LeadMethod | null;
  leadFormId: string | null;
  landingPageUrl: string | null;
}

export const EMPTY_AD_STEP: Readonly<StoredAdData> = Object.freeze<StoredAdData>({
  format: null,
  cards: [],
  video: null,
  primaryText: null,
  headline: null,
  description: null,
  callToAction: null,
});

export const EMPTY_LEAD_COLLECTION_STEP: Readonly<StoredLeadCollectionData> = Object.freeze({
  method: null,
  leadFormId: null,
  landingPageUrl: null,
});

/** What the media library says about one of this business's items. */
export interface AdMedia {
  kind: 'image' | 'video';
  status: 'uploading' | 'processing' | 'ready' | 'failed';
  contentType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

export type AdImageStatus = AdStepData['cards'][number]['imageStatus'];

/** Where a video is on its way to the draft's ad account. */
export interface AdVideoFacts {
  status: AdVideoStatus;
  reason: string | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
}

export interface AdFacts {
  /** By asset ID; an item that is not there was deleted. */
  media: ReadonlyMap<string, AdMedia>;
  /** By asset ID, for the draft's ad account; not there: nothing sent yet. */
  images: ReadonlyMap<string, AdImageStatus>;
  /** The chosen video; null: none, or nothing sent yet. */
  video: AdVideoFacts | null;
}

const RULES = AD_STEP_LIMITS.image;
const RATIO_TOLERANCE = 0.01;
const SQUARE_TOLERANCE = 0.03;

// ---- Images --------------------------------------------------------------------------------------------

type ImageProblem = Pick<CampaignStepIssue, 'code' | 'message'>;

/**
 * What stops Facebook from taking this image for this format; null: nothing we know of. For `single_video` it is
 * the still picture, which has the shape of the video.
 */
export function imageProblem(
  media: AdMedia | undefined,
  format: AdStepData['format'],
): ImageProblem | null {
  if (media === undefined || media.status === 'failed') {
    return {
      code: 'image_missing',
      message:
        media === undefined
          ? 'This image was deleted from your media library. Choose another one.'
          : 'This file could not be prepared. Choose another image.',
    };
  }
  if (
    media.kind !== 'image' ||
    !(RULES.contentTypes as readonly string[]).includes(media.contentType)
  ) {
    return {
      code: 'image_type',
      message: 'Facebook ads need a JPG or PNG image. Choose another one.',
    };
  }
  if (media.status !== 'ready' || media.width === null || media.height === null) {
    return {
      code: 'image_not_ready',
      message: 'This image is still being prepared. Try again in a moment.',
    };
  }
  if (media.sizeBytes > RULES.maxBytes) {
    return {
      code: 'image_too_large',
      message: `This file is too big. Facebook takes images up to ${String(RULES.maxBytes / 1024 / 1024)} MB.`,
    };
  }
  const { width, height } = media;
  const least = String(RULES.minSidePx);
  if (width < RULES.minSidePx || (format === 'carousel' && height < RULES.minSidePx)) {
    return {
      code: 'image_too_small',
      message:
        format === 'carousel'
          ? `This image is too small. Use one of at least ${least} × ${least} pixels.`
          : `This image is too small. Use one at least ${least} pixels wide.`,
    };
  }
  const ratio = width / height;
  if (
    format !== 'carousel' &&
    format !== 'single_video' &&
    (ratio < RULES.singleRatioMin * (1 - RATIO_TOLERANCE) ||
      ratio > RULES.singleRatioMax * (1 + RATIO_TOLERANCE))
  ) {
    return {
      code: 'image_shape',
      message:
        ratio < 1
          ? 'This image is too tall for a feed ad. Use a square image, or one up to 4:5.'
          : 'This image is too wide for a feed ad. Use a square image, or one up to 1.91:1.',
    };
  }
  return null;
}

const isSquare = ({ width, height }: AdMedia) =>
  width !== null && height !== null && Math.abs(width / height - 1) <= SQUARE_TOLERANCE;

/** The images the ad is made of, each once: the cards, or the video's own still picture. */
export function imageIdsOf(data: StoredAdData): string[] {
  if (data.format !== 'single_video') return [...new Set(data.cards.map((card) => card.mediaId))];
  const thumbnail = data.video?.thumbnail;
  return thumbnail?.source === 'media' ? [thumbnail.mediaId] : [];
}

/** The images of the step that may go to Meta: nothing wrong with them. */
export function sendableImages(data: StoredAdData, media: AdFacts['media']): string[] {
  if (data.format === null) return [];
  return imageIdsOf(data).filter((id) => imageProblem(media.get(id), data.format) === null);
}

// ---- The video (day 22, D32) ---------------------------------------------------------------------------

/**
 * What stops the file from being sent to Facebook; null: nothing we know of. Its length and shape are read when
 * it is sent (ad-videos.ts).
 */
export function videoProblem(media: AdMedia | undefined): ImageProblem | null {
  const { contentTypes, maxBytes } = AD_STEP_LIMITS.video;
  if (media === undefined || media.status === 'failed') {
    return {
      code: 'video_missing',
      message:
        media === undefined
          ? 'This video was deleted from your media library. Choose another one.'
          : 'This file could not be prepared. Choose another video.',
    };
  }
  if (!(contentTypes as readonly string[]).includes(media.contentType)) {
    return { code: 'video_type', message: 'Facebook ads need an MP4 video. Choose another one.' };
  }
  if (media.status !== 'ready') {
    return {
      code: 'video_not_ready',
      message: 'This video is still being prepared. Try again in a moment.',
    };
  }
  return media.sizeBytes > maxBytes
    ? {
        code: 'video_too_large',
        message: `This file is too big. Facebook takes videos up to ${String(maxBytes / 1024 ** 3)} GB.`,
      }
    : null;
}

function videoIssues(data: StoredAdData, facts: AdFacts): CampaignStepIssue[] {
  const { video } = data;
  if (video === null) {
    return [{ path: 'video.mediaId', code: 'required', message: 'Choose a video.' }];
  }
  const issues: CampaignStepIssue[] = [];
  const problem = videoProblem(facts.media.get(video.mediaId));
  if (problem !== null) issues.push({ path: 'video.mediaId', ...problem });
  else if (facts.video?.status === 'failed') {
    issues.push({
      path: 'video.mediaId',
      code: 'video_failed',
      message: facts.video.reason ?? 'Facebook could not use this video. Choose another one.',
    });
  }
  const path = 'video.thumbnail';
  const { thumbnail } = video;
  if (thumbnail === null) {
    issues.push({
      path,
      code: 'required',
      message: 'Choose the picture shown before the video plays.',
    });
  } else if (thumbnail.source === 'media') {
    const wrong = imageProblem(facts.media.get(thumbnail.mediaId), data.format);
    if (wrong !== null) issues.push({ path, ...wrong });
    else if (facts.images.get(thumbnail.mediaId) === 'refused') {
      issues.push({
        path,
        code: 'image_refused',
        message:
          'Facebook did not accept this picture. Choose another one, or pick it again to try once more.',
      });
    }
  }
  return issues;
}

// ---- Step 3 --------------------------------------------------------------------------------------------

/** Characters as a reader counts them, in any script. */
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const lengthOf = (text: string) => [...segmenter.segment(text)].length;

export function checkAdStep(
  data: StoredAdData,
  facts: AdFacts,
  buttons: readonly CallToAction[],
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const warnings: CampaignStepWarning[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });
  const carousel = data.format === 'carousel';
  const withVideo = data.format === 'single_video';
  const cards = withVideo ? [] : data.cards;

  if (data.format === null) add('format', 'required', 'Choose one image, a carousel or a video.');
  if (withVideo) issues.push(...videoIssues(data, facts));
  else if (data.cards.length === 0) {
    add('cards', 'required', carousel ? 'Choose at least 2 images.' : 'Choose an image.');
  } else if (carousel && data.cards.length < AD_STEP_LIMITS.carouselCardsMin) {
    add('cards', 'required', 'A carousel needs at least 2 images. Add another one.');
  } else if (data.format === 'single_image' && data.cards.length > 1) {
    add('cards', 'card_count', 'Use one image only, or change the format to a carousel.');
  }

  const recommended = AD_STEP_LIMITS.recommended[data.format ?? 'single_image'];
  const shorten = (path: string, what: string, text: string | null, most: number) => {
    if (text !== null && lengthOf(text) > most) {
      warnings.push({
        path,
        code: 'text_may_be_cut',
        message: `Facebook may cut off this ${what} after about ${String(most)} characters.`,
      });
    }
  };

  cards.forEach((card, i) => {
    const path = `cards.${String(i)}`;
    const media = facts.media.get(card.mediaId);
    const problem = imageProblem(media, data.format);
    if (problem !== null) issues.push({ path: `${path}.mediaId`, ...problem });
    else if (facts.images.get(card.mediaId) === 'refused') {
      add(
        `${path}.mediaId`,
        'image_refused',
        'Facebook did not accept this image. Choose another one, or pick it again to try once more.',
      );
    } else if (carousel && media !== undefined && !isSquare(media)) {
      warnings.push({
        path: `${path}.mediaId`,
        code: 'image_will_be_cropped',
        message: 'Carousel images are shown square: Facebook will cut off the edges of this one.',
      });
    }
    shorten(`${path}.headline`, 'headline', card.headline, recommended.headline);
    shorten(`${path}.description`, 'description', card.description, recommended.description);
  });

  if (data.primaryText === null) add('primaryText', 'required', 'Write the main text of the ad.');
  shorten('primaryText', 'text', data.primaryText, recommended.primaryText);
  const everyCardHasOne =
    carousel && data.cards.length > 0 && data.cards.every((card) => card.headline !== null);
  if (data.headline === null && !everyCardHasOne) add('headline', 'required', 'Write a headline.');
  shorten('headline', 'headline', data.headline, recommended.headline);
  shorten('description', 'description', data.description, recommended.description);

  if (data.callToAction === null) add('callToAction', 'required', 'Choose a button.');
  else if (!buttons.includes(data.callToAction)) {
    add(
      'callToAction',
      'call_to_action_not_allowed',
      'Facebook does not allow this button for the way you collect leads. Choose another one.',
    );
  }
  return result(issues, warnings);
}

// ---- Step 4 --------------------------------------------------------------------------------------------

/** Which ways go with a goal. `leads` with a WhatsApp chat waits for the same flag as the goal (D26). */
const METHODS: Readonly<Record<CampaignGoal, readonly LeadMethod[]>> = {
  leads: ['instant_form', 'landing_page', 'whatsapp_chat'],
  whatsapp_chats: ['whatsapp_chat'],
  website_visits: ['landing_page'],
  // Meta itself is the destination (the Call button, the Page): nothing to choose in step 4.
  calls: [],
  followers: [],
};

export interface LeadMethodAvailability {
  method: LeadMethod;
  available: boolean;
}

export function leadMethodsFor(
  goal: CampaignGoal | null,
  goals: ReadonlySet<CampaignGoal>,
): LeadMethodAvailability[] {
  return METHODS[goal ?? 'leads'].map((method) => ({
    method,
    available: method !== 'whatsapp_chat' || goals.has('whatsapp_chats'),
  }));
}

/** The buttons for the way chosen; all that are possible while none is. */
export function buttonsFor(
  method: LeadMethod | null,
  methods: readonly LeadMethodAvailability[],
): CallToAction[] {
  const available = methods.filter((m) => m.available).map((m) => m.method);
  return callToActionsFor(method === null ? available : [method]);
}

export interface LeadFormFacts {
  id: string;
  name: string;
  status: string;
  pageExternalId: string;
  privacyPolicyUrl: string | null;
  /** The Page is still chosen in Connected Accounts and works. */
  pageUsable: boolean;
}

export function checkLeadCollectionStep(
  data: StoredLeadCollectionData,
  methods: readonly LeadMethodAvailability[],
  form: LeadFormFacts | null,
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });
  if (methods.length === 0) return result(issues, []);
  const { method } = data;
  if (method === null) add('method', 'required', 'Choose how people reach you.');
  else if (methods.find((m) => m.method === method)?.available !== true) {
    add(
      'method',
      'method_not_available',
      'This way of collecting leads is not available for this campaign. Choose another one.',
    );
  } else if (method === 'instant_form') {
    if (data.leadFormId === null) add('leadForm', 'required', 'Choose a lead form, or make one.');
    else if (form === null || form.status !== 'active') {
      add(
        'leadForm',
        'lead_form_not_usable',
        'This lead form is no longer active on Facebook. Choose another one.',
      );
    } else if (!form.pageUsable) {
      add(
        'leadForm',
        'lead_form_not_usable',
        'The Facebook Page of this form is not connected any more. Choose another form, or ask the Owner to connect the Page.',
      );
    }
  } else if (method === 'landing_page' && data.landingPageUrl === null) {
    add('landingPageUrl', 'required', 'Give the web address people should go to.');
  }
  return result(issues, []);
}

// ---- The AI's policy check: it belongs to the exact texts it read -------------------------------------------

export interface AdTexts {
  primaryText: string | null;
  headline: string | null;
  description: string | null;
  /** Each card's own texts. */
  cards: string[];
}

export function adTextsOf(
  data: Pick<StoredAdData, 'format' | 'primaryText' | 'headline' | 'description'> & {
    cards: readonly Pick<StoredAdData['cards'][number], 'headline' | 'description'>[];
  },
): AdTexts {
  return {
    primaryText: data.primaryText,
    headline: data.headline,
    description: data.description,
    // A video ad does not show the cards.
    cards: (data.format === 'single_video' ? [] : data.cards).flatMap((card) =>
      [card.headline, card.description].filter((text) => text !== null),
    ),
  };
}

export const hasAdText = (texts: AdTexts) =>
  texts.cards.length > 0 ||
  [texts.primaryText, texts.headline, texts.description].some((text) => text !== null);

export const adTextsHash = (texts: AdTexts): string =>
  createHash('sha256')
    .update(JSON.stringify([texts.primaryText, texts.headline, texts.description, texts.cards]))
    .digest('hex');

export interface StoredPolicyCheck {
  checkedAt: string;
  textsHash: string;
  flags: AdPolicyFlag[];
}

/** The stored check while the texts are still the ones it read. */
export function currentPolicyCheck(
  stored: StoredPolicyCheck | null | undefined,
  data: StoredAdData,
): AdPolicyCheckResult | null {
  if (stored === null || stored === undefined) return null;
  return stored.textsHash === adTextsHash(adTextsOf(data))
    ? { checkedAt: stored.checkedAt, flags: stored.flags }
    : null;
}
