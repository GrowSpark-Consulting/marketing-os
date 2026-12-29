/**
 * The rules of steps 3 and 4 and the checklist of the mock campaign drafts: a short version of
 * packages/gateway/src/meta/{ad-rules,launch-checklist}.ts with the same codes and sentences. The
 * real rules are the server's.
 */
import {
  AD_STEP_LIMITS as LIMITS,
  type AdCard,
  type AdFormat,
  type AdPolicyFlag,
  type AdVideo,
  type AdVideoThumbnail,
  type CallToAction,
  type CampaignStepData,
  type CampaignStepIssue,
  type CampaignStepWarning,
  type ChecklistItem,
  type ConnectedAsset,
  type LaunchChecklist,
  type LeadForm,
  type LeadMethod,
  type MediaAsset,
  type Money,
} from '@marketing-os/contracts';
import { formatMoney } from '@/lib/format';
import { result, type StepCheck } from './campaign-rules';

type AdImageStatus = AdCard['imageStatus'];
/** Where the chosen video is on its way to Facebook. */
export type VideoFacts = Pick<AdVideo, 'videoStatus' | 'reason'>;
export type StoredCard = { mediaId: string; headline: string | null; description: string | null };
export type StoredAd = {
  format: AdFormat | null;
  cards: StoredCard[];
  /** For `single_video` only; the cards then stay as they are, unused. */
  video: { mediaId: string; thumbnail: AdVideoThumbnail | null } | null;
  primaryText: string | null;
  headline: string | null;
  description: string | null;
  callToAction: CallToAction | null;
};
export type StoredLeadCollection = {
  method: LeadMethod | null;
  leadFormId: string | null;
  landingPageUrl: string | null;
};
export type LandingPageResult = 'ok' | 'not_found' | 'unreachable';

const INSTANT_FORM: readonly CallToAction[] = [
  'learn_more',
  'sign_up',
  'get_quote',
  'apply_now',
  'subscribe',
  'download',
];
const LANDING_PAGE: readonly CallToAction[] = [
  ...INSTANT_FORM,
  'contact_us',
  'book_now',
  'get_offer',
];
export const buttonsFor = (method: LeadMethod | null): CallToAction[] => [
  ...(method === 'instant_form' ? INSTANT_FORM : LANDING_PAGE),
];

function imageProblem(
  media: MediaAsset | undefined,
  format: StoredAd['format'],
): Pick<CampaignStepIssue, 'code' | 'message'> | null {
  if (media === undefined || media.status === 'failed') {
    return {
      code: 'image_missing',
      message:
        media === undefined
          ? 'This image was deleted from your media library. Choose another one.'
          : 'This file could not be prepared. Choose another image.',
    };
  }
  if (!(LIMITS.image.contentTypes as readonly string[]).includes(media.contentType)) {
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
  const { width, height } = media;
  const least = LIMITS.image.minSidePx;
  if (width < least || (format === 'carousel' && height < least)) {
    return {
      code: 'image_too_small',
      message:
        format === 'carousel'
          ? `This image is too small. Use one of at least ${String(least)} × ${String(least)} pixels.`
          : `This image is too small. Use one at least ${String(least)} pixels wide.`,
    };
  }
  const ratio = width / height;
  if (
    format !== 'carousel' &&
    // The still picture of a video has the shape of the video.
    format !== 'single_video' &&
    (ratio < LIMITS.image.singleRatioMin * 0.99 || ratio > LIMITS.image.singleRatioMax * 1.01)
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

function videoProblem(
  media: MediaAsset | undefined,
): Pick<CampaignStepIssue, 'code' | 'message'> | null {
  if (media === undefined || media.status === 'failed') {
    return {
      code: 'video_missing',
      message:
        media === undefined
          ? 'This video was deleted from your media library. Choose another one.'
          : 'This file could not be prepared. Choose another video.',
    };
  }
  if (!(LIMITS.video.contentTypes as readonly string[]).includes(media.contentType)) {
    return { code: 'video_type', message: 'Facebook ads need an MP4 video. Choose another one.' };
  }
  return media.status === 'ready'
    ? null
    : {
        code: 'video_not_ready',
        message: 'This video is still being prepared. Try again in a moment.',
      };
}

function videoIssues(
  { video, format }: StoredAd,
  facts: VideoFacts | null,
  mediaOf: (id: string) => MediaAsset | undefined,
  imageStatusOf: (id: string) => AdImageStatus,
): CampaignStepIssue[] {
  if (video === null) {
    return [{ path: 'video.mediaId', code: 'required', message: 'Choose a video.' }];
  }
  const issues: CampaignStepIssue[] = [];
  const problem = videoProblem(mediaOf(video.mediaId));
  if (problem !== null) issues.push({ path: 'video.mediaId', ...problem });
  else if (facts?.videoStatus === 'failed') {
    issues.push({
      path: 'video.mediaId',
      code: 'video_failed',
      message: facts.reason ?? 'Facebook could not use this video. Choose another one.',
    });
  }
  const path = 'video.thumbnail';
  const { thumbnail } = video;
  if (thumbnail === null) {
    const message = 'Choose the picture shown before the video plays.';
    issues.push({ path, code: 'required', message });
  } else if (thumbnail.source === 'media') {
    const wrong = imageProblem(mediaOf(thumbnail.mediaId), format);
    if (wrong !== null) issues.push({ path, ...wrong });
    else if (imageStatusOf(thumbnail.mediaId) === 'refused') {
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

export function checkAd(
  data: StoredAd,
  buttons: readonly CallToAction[],
  mediaOf: (id: string) => MediaAsset | undefined,
  imageStatusOf: (id: string) => AdImageStatus,
  video: VideoFacts | null,
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const warnings: CampaignStepWarning[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });
  const carousel = data.format === 'carousel';
  const withVideo = data.format === 'single_video';
  const cards = withVideo ? [] : data.cards;

  if (data.format === null) add('format', 'required', 'Choose one image, a carousel or a video.');
  if (withVideo) issues.push(...videoIssues(data, video, mediaOf, imageStatusOf));
  else if (data.cards.length === 0) {
    add('cards', 'required', carousel ? 'Choose at least 2 images.' : 'Choose an image.');
  } else if (carousel && data.cards.length < LIMITS.carouselCardsMin) {
    add('cards', 'required', 'A carousel needs at least 2 images. Add another one.');
  } else if (data.format === 'single_image' && data.cards.length > 1) {
    add('cards', 'card_count', 'Use one image only, or change the format to a carousel.');
  }
  cards.forEach((card, index) => {
    const path = `cards.${String(index)}.mediaId`;
    const media = mediaOf(card.mediaId);
    const problem = imageProblem(media, data.format);
    if (problem !== null) issues.push({ path, ...problem });
    else if (imageStatusOf(card.mediaId) === 'refused') {
      add(
        path,
        'image_refused',
        'Facebook did not accept this image. Choose another one, or pick it again to try once more.',
      );
    } else if (carousel && Math.abs((media?.width ?? 1) / (media?.height ?? 1) - 1) > 0.03) {
      warnings.push({
        path,
        code: 'image_will_be_cropped',
        message: 'Carousel images are shown square: Facebook will cut off the edges of this one.',
      });
    }
  });
  const most = LIMITS.recommended[data.format ?? 'single_image'].primaryText;
  if (data.primaryText === null) add('primaryText', 'required', 'Write the main text of the ad.');
  else if (data.primaryText.length > most) {
    warnings.push({
      path: 'primaryText',
      code: 'text_may_be_cut',
      message: `Facebook may cut off this text after about ${String(most)} characters.`,
    });
  }
  const everyCardHasOne =
    carousel && data.cards.length > 0 && data.cards.every((card) => card.headline !== null);
  if (data.headline === null && !everyCardHasOne) add('headline', 'required', 'Write a headline.');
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

export function checkLeadCollection(
  data: StoredLeadCollection,
  form: LeadForm | undefined,
): StepCheck {
  const issues: CampaignStepIssue[] = [];
  const add = (path: string, code: CampaignStepIssue['code'], message: string) =>
    issues.push({ path, code, message });
  if (data.method === null) add('method', 'required', 'Choose how people reach you.');
  else if (data.method === 'instant_form') {
    if (data.leadFormId === null) add('leadForm', 'required', 'Choose a lead form, or make one.');
    else if (form?.status !== 'active') {
      add(
        'leadForm',
        'lead_form_not_usable',
        'This lead form is no longer active on Facebook. Choose another one.',
      );
    }
  } else if (data.landingPageUrl === null) {
    add('landingPageUrl', 'required', 'Give the web address people should go to.');
  }
  return result(issues, []);
}

// ---- The checklist -------------------------------------------------------------------------------------

export type ChecklistFacts = {
  steps: Record<'campaign' | 'adSet' | 'ad' | 'leadCollection', StepCheck>;
  campaign: CampaignStepData;
  ad: StoredAd;
  video: VideoFacts | null;
  method: LeadMethod | null;
  form: LeadForm | undefined;
  account: Extract<ConnectedAsset, { kind: 'ad_account' }>;
  page: { name: string } | undefined;
  hasPixel: boolean;
  limit: Money | null;
  landingPage: LandingPageResult | null;
  policyFlags: readonly AdPolicyFlag[] | null;
};
type Outcome = Pick<ChecklistItem, 'status' | 'reason' | 'nextStep' | 'fixIn'>;

const pass = (reason: string): Outcome => ({ status: 'pass', reason, nextStep: null, fixIn: null });
const fail = (reason: string, nextStep: string, fixIn: ChecklistItem['fixIn']): Outcome => ({
  status: 'fail',
  reason,
  nextStep,
  fixIn,
});
const warning = (...args: Parameters<typeof fail>): Outcome => ({
  ...fail(...args),
  status: 'warning',
});

function stepsComplete({ steps }: ChecklistFacts): Outcome {
  const names = [
    ['campaign', 'campaign', '1 (campaign)'],
    ['adSet', 'ad_set', '2 (audience and budget)'],
    ['ad', 'ad', '3 (ad)'],
    ['leadCollection', 'lead_collection', '4 (lead collection)'],
  ] as const;
  const open = names.filter(([key]) => steps[key].status !== 'valid');
  const [first] = open;
  if (first === undefined) return pass('Steps 1 to 4 are complete.');
  const list = open.map(([, , name]) => name).join(', ');
  return fail(
    open.length === 1 ? `Step ${list} is not finished.` : `These steps are not finished: ${list}.`,
    steps[first[0]].issues[0]?.message ?? `Fill in step ${first[2]}.`,
    first[1],
  );
}

function budgetWithinLimit({ steps, limit }: ChecklistFacts): Outcome | null {
  if (limit === null) return null;
  if (steps.adSet.status === 'not_started') {
    return fail('No budget is set.', 'Set a budget in step 2.', 'ad_set');
  }
  const issue = steps.adSet.issues.find(({ path }) => path === 'budget');
  if (issue === undefined) return pass('The budget is within your monthly spend limit.');
  return issue.code === 'budget_over_monthly_cap'
    ? fail(
        issue.message,
        'Lower the budget, end the campaign sooner, or ask an Owner or Admin to raise the limit.',
        'ad_set',
      )
    : fail('The budget is not right yet.', issue.message, 'ad_set');
}

function pixel({ method, hasPixel }: ChecklistFacts): Outcome | null {
  if (method === null) return null;
  if (hasPixel) return pass('A Pixel is chosen.');
  return method === 'landing_page'
    ? fail(
        'No Pixel is chosen. Without one, Facebook cannot count the leads of your landing page.',
        'Ask the Owner to choose the Pixel of your website in Connected Accounts.',
        'connected_accounts',
      )
    : warning(
        'No Pixel is chosen. The form works without one, but you cannot reach visitors of your website again.',
        'You can choose the Pixel of your website in Connected Accounts.',
        'connected_accounts',
      );
}

function images({ ad, steps }: ChecklistFacts): Outcome | null {
  if (ad.format === 'single_video') return null;
  if (ad.cards.length === 0) return fail('No image is chosen.', 'Choose one in step 3.', 'ad');
  const [first, ...others] = steps.ad.issues.filter(({ path }) => path.startsWith('cards'));
  if (first === undefined) return pass('The images meet Facebook’s rules.');
  return fail(
    others.length === 0
      ? 'One thing is wrong with the images.'
      : `${String(others.length + 1)} things are wrong with the images.`,
    first.message,
    'ad',
  );
}

function videoOf({ ad, steps, video }: ChecklistFacts): Outcome | null {
  if (ad.format !== 'single_video') return null;
  const first = steps.ad.issues.find(({ path }) => path.startsWith('video.'));
  if (first !== undefined) {
    return fail(
      first.path === 'video.thumbnail'
        ? 'The thumbnail of the video is not right yet.'
        : ad.video === null
          ? 'No video is chosen.'
          : 'The video cannot be used yet.',
      first.message,
      'ad',
    );
  }
  return video?.videoStatus === 'ready'
    ? pass('The video is ready on Facebook and has a thumbnail.')
    : warning(
        'Facebook is still preparing the video.',
        'You can submit the campaign now: it goes on by itself when the video is ready.',
        'ad',
      );
}

function landingPage({ method, landingPage: opened }: ChecklistFacts): Outcome | null {
  if (method !== 'landing_page') return null;
  const fixIt = 'Check the address in step 4, then check again.';
  if (opened === 'ok') return pass('Your landing page opens.');
  if (opened === 'not_found') {
    return fail('There is no page at this address.', fixIt, 'lead_collection');
  }
  if (opened === 'unreachable') {
    return fail('Your landing page did not open.', fixIt, 'lead_collection');
  }
  return fail(
    'We have not opened your landing page yet.',
    'Give its address, then check again.',
    'lead_collection',
  );
}

function adPolicy({ policyFlags }: ChecklistFacts): Outcome {
  if (policyFlags === null) {
    return warning(
      'The texts have not been checked against Facebook’s advertising rules.',
      'Let the AI check them in step 3.',
      'ad',
    );
  }
  if (policyFlags.length === 0) return pass('The AI check found no problem.');
  return warning(
    policyFlags.length === 1
      ? 'The AI check found something Facebook might refuse.'
      : `The AI check found ${String(policyFlags.length)} things Facebook might refuse.`,
    'Look at them in step 3. You decide whether to change the text.',
    'ad',
  );
}

export function checklistOf(facts: ChecklistFacts): LaunchChecklist {
  const { account, campaign, form, limit, method, page } = facts;
  const rows: [ChecklistItem['key'], string, Outcome | null][] = [
    ['steps_complete', 'Campaign details', stepsComplete(facts)],
    [
      'ad_account',
      'Ad account',
      account.canRunAds || account.cannotRunReason === 'no_payment_method'
        ? pass('The ad account can run ads.')
        : fail(
            account.metaReasonText ?? 'Facebook does not let this ad account run ads.',
            account.nextStep ?? 'Check the ad account in Ads Manager, then press Refresh.',
            'connected_accounts',
          ),
    ],
    [
      'payment_method',
      'Payment method',
      account.hasPaymentMethod === true
        ? pass('The ad account has a payment method.')
        : fail(
            'This ad account has no payment method on Facebook.',
            'Add a payment method in Ads Manager → Billing, then press Refresh.',
            'connected_accounts',
          ),
    ],
    [
      'spend_limit_set',
      'Monthly spend limit',
      limit === null
        ? fail(
            'No monthly spend limit is set for this ad account.',
            'An Owner or Admin has to set the most this ad account may spend in a month.',
            'spend_limit',
          )
        : pass(`The limit is ${formatMoney(limit, 'en-IN')} a month.`),
    ],
    ['budget_within_limit', 'Budget', budgetWithinLimit(facts)],
    [
      'special_ad_category',
      'Special ad category',
      campaign.specialAdCategories === null
        ? fail(
            'Facebook requires an answer about special ad categories.',
            'Say in step 1 whether the ad is about housing, jobs, credit or money, or social issues.',
            'campaign',
          )
        : pass('Declared in step 1.'),
    ],
    [
      'facebook_page',
      'Facebook Page',
      page === undefined
        ? fail(
            'No Facebook Page is chosen to show the ad as.',
            'Ask the Owner to choose a default Page in Connected Accounts.',
            'connected_accounts',
          )
        : pass(`The ad is shown as ${page.name}.`),
    ],
    ['pixel', 'Pixel', pixel(facts)],
    ['images', 'Images', images(facts)],
    ['video', 'Video', videoOf(facts)],
    [
      'privacy_link',
      'Privacy policy',
      method !== 'instant_form' || form === undefined
        ? null
        : form.privacyPolicy !== null
          ? pass('The form links to your privacy policy.')
          : warning(
              'This form was made in Facebook’s own tools, so we cannot see its privacy policy link.',
              'Check the form on Facebook.',
              'lead_collection',
            ),
    ],
    ['landing_page', 'Landing page', landingPage(facts)],
    ['ad_policy', 'Facebook’s advertising rules', adPolicy(facts)],
  ];
  const items = rows.flatMap(([key, label, outcome]) =>
    outcome === null ? [] : [{ key, label, ...outcome }],
  );
  const failing = items.filter(({ status }) => status === 'fail');
  return {
    ready: failing.length === 0,
    canSubmit: failing.every(({ key }) => key === 'payment_method'),
    items,
  };
}
