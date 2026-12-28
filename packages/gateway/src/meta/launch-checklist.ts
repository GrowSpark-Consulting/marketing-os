/**
 * The pre-launch checklist of a campaign draft (Week 3 plan day 18; V1 plan 3.1; D28). Contract:
 * packages/contracts/src/shared/campaign-checklist.ts. Pure: the checked steps and the facts in, the items
 * out. The rules of a step stay in campaign-rules.ts and ad-rules.ts; an item only reads their issues, so the
 * checklist and the wizard can never disagree. The gateway checks permission and spend again when the
 * campaign is submitted (day 19).
 */
import type {
  AdVideoStatus,
  CampaignStepData,
  ChecklistItem,
  ChecklistItemKey,
  LaunchChecklist,
  LeadMethod,
  Money,
} from '@marketing-os/contracts';
import { moneyText } from '../ad-spend.js';
import type { LeadFormFacts, StoredAdData } from './ad-rules.js';
import type { StepCheck } from './campaign-rules.js';
import type { LandingPageCheck } from './landing-page.js';

export interface ChecklistFacts {
  steps: Record<'campaign' | 'adSet' | 'ad' | 'leadCollection', StepCheck>;
  campaign: CampaignStepData;
  ad: StoredAdData;
  /** Where the chosen video is on its way (day 22); null: nothing sent yet. */
  videoStatus: AdVideoStatus | null;
  method: LeadMethod | null;
  /** The chosen instant form. */
  leadForm: (LeadFormFacts & { madeHere: boolean }) | null;
  /** From the last sync; null: not connected, or gone from the connection. */
  adAccount: {
    selected: boolean;
    problems: readonly string[];
    canRunAds: boolean;
    cannotRunReason: string | null;
    /** Our plain words for it, and what to do. */
    reasonText: string | null;
    nextStep: string | null;
    hasPaymentMethod: boolean | null;
    /** The spending limit set in Meta itself (day 20); null: none. */
    spendCap: Money | null;
  } | null;
  /** The Page the ad is shown as; null: none chosen. */
  page: { name: string; usable: boolean } | null;
  /** The Pixels of this ad account that are chosen and work. */
  pixels: readonly { receivesEvents: boolean }[];
  /** The ad account's monthly spend limit (D27) and currency. */
  spendLimit: Money | null;
  currency: string;
  landingPage: LandingPageCheck | null;
  /** The AI's check of the texts as they are now; null: not checked. */
  policyFlags: number | null;
}

type Outcome = Omit<ChecklistItem, 'key' | 'label'>;

const LABELS: Readonly<Record<ChecklistItemKey, string>> = {
  steps_complete: 'Campaign details',
  ad_account: 'Ad account',
  payment_method: 'Payment method',
  spend_limit_set: 'Monthly spend limit',
  budget_within_limit: 'Budget',
  account_spending_limit: 'Spending limit in Meta',
  special_ad_category: 'Special ad category',
  facebook_page: 'Facebook Page',
  pixel: 'Pixel',
  images: 'Images',
  video: 'Video',
  privacy_link: 'Privacy policy',
  landing_page: 'Landing page',
  ad_policy: 'Facebook’s advertising rules',
};

const pass = (reason: string): Outcome => ({
  status: 'pass',
  reason,
  nextStep: null,
  fixIn: null,
});
const todo =
  (status: 'fail' | 'warning') =>
  (reason: string, nextStep: string, fixIn: ChecklistItem['fixIn']): Outcome => ({
    status,
    reason,
    nextStep,
    fixIn,
  });
const fail = todo('fail');
const warning = todo('warning');

const STEP_NAMES = [
  ['campaign', 'campaign', '1 (campaign)'],
  ['adSet', 'ad_set', '2 (audience and budget)'],
  ['ad', 'ad', '3 (ad)'],
  ['leadCollection', 'lead_collection', '4 (lead collection)'],
] as const;

function stepsComplete({ steps }: ChecklistFacts): Outcome {
  const open = STEP_NAMES.filter(([key]) => steps[key].status !== 'valid');
  const [first] = open;
  if (first === undefined) return pass('Steps 1 to 4 are complete.');
  const names = open.map(([, , name]) => name).join(', ');
  return fail(
    open.length === 1
      ? `Step ${names} is not finished.`
      : `These steps are not finished: ${names}.`,
    steps[first[0]].issues[0]?.message ?? `Fill in step ${first[2]}.`,
    first[1],
  );
}

function adAccount({ adAccount: account }: ChecklistFacts): Outcome {
  if (account === null) {
    return fail(
      'This ad account is not connected any more.',
      'Ask the Owner to connect it again in Connected Accounts, or start a campaign with another ad account.',
      'connected_accounts',
    );
  }
  // A missing payment method has its own item.
  const stopped = !account.canRunAds && account.cannotRunReason !== 'no_payment_method';
  if (stopped || account.problems.length > 0) {
    return fail(
      account.reasonText ?? 'Facebook does not let this ad account run ads.',
      account.nextStep ?? 'Check the ad account in Ads Manager, then press Refresh.',
      'connected_accounts',
    );
  }
  if (!account.selected) {
    return fail(
      'This ad account is not chosen in Connected Accounts.',
      'Ask the Owner to choose it there.',
      'connected_accounts',
    );
  }
  return pass('The ad account can run ads.');
}

function paymentMethod({ adAccount: account }: ChecklistFacts): Outcome {
  if (account?.hasPaymentMethod === true) return pass('The ad account has a payment method.');
  const add = 'Add a payment method in Ads Manager → Billing, then press Refresh.';
  return account?.hasPaymentMethod === false
    ? fail('This ad account has no payment method on Facebook.', add, 'connected_accounts')
    : warning(
        'We cannot see whether this ad account has a payment method.',
        'Check Ads Manager → Billing. Without one, Facebook will not run the ad.',
        'connected_accounts',
      );
}

function spendLimitSet({ spendLimit, currency }: ChecklistFacts): Outcome {
  if (spendLimit === null) {
    return fail(
      'No monthly spend limit is set for this ad account.',
      'An Owner or Admin has to set the most this ad account may spend in a month.',
      'spend_limit',
    );
  }
  return spendLimit.currency === currency
    ? pass(`The limit is ${moneyText(spendLimit)} a month.`)
    : fail(
        `The monthly spend limit is in ${spendLimit.currency}, but the ad account uses ${currency}.`,
        `An Owner or Admin has to set it again in ${currency}.`,
        'spend_limit',
      );
}

function budgetWithinLimit(facts: ChecklistFacts): Outcome | null {
  // Without a limit there is nothing to compare; that item says so.
  if (facts.spendLimit === null || facts.spendLimit.currency !== facts.currency) return null;
  const issue = facts.steps.adSet.issues.find((i) => i.path === 'budget');
  if (facts.steps.adSet.status === 'not_started') {
    return fail('No budget is set.', 'Set a budget in step 2.', 'ad_set');
  }
  if (issue === undefined) return pass('The budget is within your monthly spend limit.');
  return issue.code === 'budget_over_monthly_cap'
    ? fail(
        issue.message,
        'Lower the budget, end the campaign sooner, or ask an Owner or Admin to raise the limit.',
        'ad_set',
      )
    : fail('The budget is not right yet.', issue.message, 'ad_set');
}

/** The backstop outside our own limit (day 20, D30): advice only, and we never set it ourselves. */
export const NO_SPENDING_LIMIT = {
  message: 'This ad account has no spending limit in Meta itself.',
  nextStep: 'Set an account spending limit in Meta as a backstop (Ads Manager → Billing).',
} as const;
function accountSpendingLimit({ adAccount: account }: ChecklistFacts): Outcome | null {
  if (account === null) return null;
  return account.spendCap === null
    ? warning(NO_SPENDING_LIMIT.message, NO_SPENDING_LIMIT.nextStep, 'connected_accounts')
    : pass(`Meta stops this ad account at ${moneyText(account.spendCap)}.`);
}

const specialAdCategory = ({ campaign }: ChecklistFacts): Outcome =>
  campaign.specialAdCategories === null
    ? fail(
        'Facebook requires an answer about special ad categories.',
        'Say in step 1 whether the ad is about housing, jobs, credit or money, or social issues.',
        'campaign',
      )
    : pass('Declared in step 1.');

function facebookPage({ page }: ChecklistFacts): Outcome {
  if (page?.usable === true) return pass(`The ad is shown as ${page.name}.`);
  return fail(
    page === null
      ? 'No Facebook Page is chosen to show the ad as.'
      : `${page.name} cannot be used for ads any more.`,
    'Ask the Owner to choose a default Page in Connected Accounts.',
    'connected_accounts',
  );
}

function pixel({ method, pixels }: ChecklistFacts): Outcome | null {
  if (method !== 'instant_form' && method !== 'landing_page') return null;
  const needed = method === 'landing_page';
  if (pixels.length === 0) {
    return needed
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
  return needed && !pixels.some((p) => p.receivesEvents)
    ? warning(
        'The Pixel has received nothing for a week.',
        'Check that it is installed on your landing page: otherwise leads are not counted.',
        'connected_accounts',
      )
    : pass('A Pixel is chosen.');
}

function images({ steps, ad }: ChecklistFacts): Outcome | null {
  if (ad.format === 'single_video') return null;
  if (ad.cards.length === 0) return fail('No image is chosen.', 'Choose one in step 3.', 'ad');
  const problems = steps.ad.issues.filter((i) => /^cards(?:\.\d+\.mediaId)?$/.test(i.path));
  const [first] = problems;
  if (first !== undefined) {
    return fail(
      problems.length === 1
        ? 'One thing is wrong with the images.'
        : `${String(problems.length)} things are wrong with the images.`,
      first.message,
      'ad',
    );
  }
  const cropped = steps.ad.warnings.find((w) => w.code === 'image_will_be_cropped');
  return cropped === undefined
    ? pass('The images meet Facebook’s rules.')
    : warning('Not every carousel image is square.', cropped.message, 'ad');
}

function video({ steps, ad, videoStatus }: ChecklistFacts): Outcome | null {
  if (ad.format !== 'single_video') return null;
  const [first] = steps.ad.issues.filter((i) => i.path.startsWith('video.'));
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
  return videoStatus === 'ready'
    ? pass('The video is ready on Facebook and has a thumbnail.')
    : warning(
        'Facebook is still preparing the video.',
        'You can submit the campaign now: it goes on by itself when the video is ready.',
        'ad',
      );
}

function privacyLink({ method, leadForm }: ChecklistFacts): Outcome | null {
  if (method !== 'instant_form' || leadForm === null) return null;
  if (leadForm.privacyPolicyUrl !== null) return pass('The form links to your privacy policy.');
  return leadForm.madeHere
    ? fail(
        'The form has no link to a privacy policy. Facebook requires one.',
        'Make a new form with the link, and choose it in step 4.',
        'lead_collection',
      )
    : warning(
        'This form was made in Facebook’s own tools, so we cannot see its privacy policy link.',
        'Check the form on Facebook.',
        'lead_collection',
      );
}

function landingPage({ method, landingPage: check }: ChecklistFacts): Outcome | null {
  if (method !== 'landing_page') return null;
  const wrong = (reason: string, nextStep: string) => fail(reason, nextStep, 'lead_collection');
  const fixIt = 'Check the address in step 4, then check again.';
  switch (check?.result) {
    case 'ok':
      return pass('Your landing page opens.');
    case 'not_shown_to_us':
      return warning(
        'Your landing page answered, but did not let us look at it.',
        'Open it yourself in a private window. Visitors must see it without signing in.',
        'lead_collection',
      );
    case 'not_found':
      return wrong('There is no page at this address.', fixIt);
    case 'error':
      return wrong('Your landing page shows an error.', 'Fix the page, then check again.');
    case 'unreachable':
      return wrong('Your landing page did not open.', fixIt);
    case 'not_public':
      return wrong('Your landing page is not on the public internet.', fixIt);
    case 'redirects':
      return wrong(
        'Your landing page keeps sending visitors to another address.',
        'Use the address where they end up.',
      );
    case 'not_checked':
    case undefined:
      return wrong(
        'We have not opened your landing page yet.',
        'Give its address, then check again.',
      );
  }
}

/** Advice only: a flag never blocks (D28). */
function adPolicy({ policyFlags }: ChecklistFacts): Outcome {
  if (policyFlags === 0) return pass('The AI check found no problem.');
  return policyFlags === null
    ? warning(
        'The texts have not been checked against Facebook’s advertising rules.',
        'Let the AI check them in step 3.',
        'ad',
      )
    : warning(
        policyFlags === 1
          ? 'The AI check found something Facebook might refuse.'
          : `The AI check found ${String(policyFlags)} things Facebook might refuse.`,
        'Look at them in step 3. You decide whether to change the text.',
        'ad',
      );
}

/**
 * What stops a submit (day 19). A missing payment method does not: the campaign is made, paused, and waits
 * for it.
 */
export const blockingItems = (items: readonly ChecklistItem[]): ChecklistItem[] =>
  items.filter((item) => item.status === 'fail' && item.key !== 'payment_method');

export function launchChecklist(facts: ChecklistFacts): LaunchChecklist {
  const outcomes: Record<ChecklistItemKey, Outcome | null> = {
    steps_complete: stepsComplete(facts),
    ad_account: adAccount(facts),
    payment_method: paymentMethod(facts),
    spend_limit_set: spendLimitSet(facts),
    budget_within_limit: budgetWithinLimit(facts),
    account_spending_limit: accountSpendingLimit(facts),
    special_ad_category: specialAdCategory(facts),
    facebook_page: facebookPage(facts),
    pixel: pixel(facts),
    images: images(facts),
    video: video(facts),
    privacy_link: privacyLink(facts),
    landing_page: landingPage(facts),
    ad_policy: adPolicy(facts),
  };
  const items = (Object.keys(outcomes) as ChecklistItemKey[]).flatMap((key) => {
    const outcome = outcomes[key];
    return outcome === null ? [] : [{ key, label: LABELS[key], ...outcome }];
  });
  return {
    ready: items.every((item) => item.status !== 'fail'),
    canSubmit: blockingItems(items).length === 0,
    items,
  };
}
