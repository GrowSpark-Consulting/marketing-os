/**
 * Meta's refusals while a campaign is published, in our words (day 19, D29). Codes from the Marketing API
 * error reference, read 28 Dec 2026. Meta's own text is never kept (errors.ts), so a code that is not here
 * is shown as a number to look up.
 */
import type { MetaErrorInfo } from './errors.js';

export interface PublishErrorText {
  message: string;
  nextStep: string;
  budget?: true;
}

const BUDGET: PublishErrorText = {
  message: 'Facebook says the budget is too low.',
  nextStep: 'Delete what was created, set a higher budget in step 2, and submit it again.',
  budget: true,
};
const PAYER: PublishErrorText = {
  message:
    'For ads in the European Union, Facebook needs to know who benefits from and pays for them.',
  nextStep: 'Set the beneficiary and payer of the ad account in Ads Manager, then retry.',
};
const APP: PublishErrorText = {
  message: 'Facebook does not let Marketing OS make ads for this ad account yet.',
  nextStep: 'Our team has to finish Facebook’s app review first. Contact support.',
};

const TEXTS: Readonly<Record<number, PublishErrorText>> = {
  1885272: BUDGET,
  1885650: BUDGET,
  1487901: BUDGET,
  3858079: PAYER,
  3858081: PAYER,
  3858152: PAYER,
  270: APP,
  1885183: APP,
  1885029: {
    message: 'The Facebook Page of the ad and of the campaign do not match.',
    nextStep: 'Delete what was created, check the Page and the form, and submit it again.',
  },
  2641: {
    message: 'Facebook does not allow ads in one of the chosen places.',
    nextStep: 'Delete what was created, change the locations in step 2, and submit it again.',
  },
};

/** Null: a code we have no words for. The subcode says more than the code. */
export function explainPublishError(info: MetaErrorInfo): PublishErrorText | null {
  return (
    (info.subcode === null ? undefined : TEXTS[info.subcode]) ??
    (info.code === null ? undefined : TEXTS[info.code]) ??
    null
  );
}
