/** Why a publish stopped, in plain words (day 19, D29). Meta's own text is never kept or shown. */
import type {
  CampaignChangeKind,
  CampaignProblemCode,
  ChecklistItem,
} from '@marketing-os/contracts';
import { explainPublishError, MetaApiError } from '@marketing-os/connector-meta';
import { AppError, ServiceUnavailableError } from '@marketing-os/core';

export interface Problem {
  code: CampaignProblemCode;
  message: string;
  nextStep: string;
}

const PAUSED = 'Nothing is running: everything made so far is paused.';

export const PROBLEMS = {
  switchedOff: {
    code: 'publishing_switched_off',
    message: 'Publishing is switched off for this workspace.',
    nextStep: 'Contact support to have it switched on, then retry.',
  },
  noPaymentMethod: {
    code: 'no_payment_method',
    message: 'The ad account has no payment method on Facebook. The campaign is ready and paused.',
    nextStep: 'Add a payment method on Facebook, then check again.',
  },
  endPassed: {
    code: 'end_date_passed',
    message: 'The end date of this campaign has passed.',
    nextStep: 'Delete what was created, choose new dates in step 2, and submit it again.',
  },
  endPassedLater: {
    code: 'end_date_passed',
    message: 'The end date of this campaign has passed.',
    nextStep: 'Make a new campaign with new dates.',
  },
  stoppedByPause: {
    code: 'stopped_by_pause',
    message: 'It was stopped by "Pause all campaigns" before it was switched on.',
    nextStep: 'An Owner or Admin can resume it when it may run. Or delete what was created.',
  },
  aiPaused: {
    code: 'ai_paused',
    message: 'The AI asked for this campaign, and AI is paused at the moment.',
    nextStep: 'Retry when AI works again.',
  },
  imageRefused: {
    code: 'image_refused',
    message: 'Facebook did not accept one of the images.',
    nextStep: 'Delete what was created, choose another image in step 3, and submit it again.',
  },
  imageMissing: {
    code: 'image_missing',
    message: 'One of the images could not be sent to Facebook.',
    nextStep: 'Retry. If it happens again, choose another image in step 3.',
  },
  videoMissing: {
    code: 'video_failed',
    message: 'The video could not be sent to Facebook.',
    nextStep: 'Retry. If it happens again, choose another video in step 3.',
  },
  thumbnailGone: {
    code: 'image_missing',
    message: 'Facebook no longer offers the thumbnail chosen for the video.',
    nextStep: 'Delete what was created, choose another thumbnail in step 3, and submit it again.',
  },
  internal: {
    code: 'internal',
    message: `Something went wrong on our side. ${PAUSED}`,
    nextStep: 'Retry in a few minutes. If it happens again, contact support.',
  },
} as const satisfies Record<string, Problem>;

/** `reason`: our words for why Facebook cannot use it (ad-videos.ts). */
export const videoFailedProblem = (reason: string | null): Problem => ({
  code: 'video_failed',
  message: reason ?? 'Facebook could not use the video.',
  nextStep:
    'Delete what was created, choose the video again or another one in step 3, and submit it again.',
});

export const checklistProblem = (items: readonly ChecklistItem[]): Problem => ({
  code: 'checklist_not_ready',
  message: items.map((item) => item.reason).join(' '),
  nextStep: `${items[0]?.nextStep ?? 'Fix it'} Then retry, or delete what was created to change the campaign.`,
});

/** The checklist items that fail before a resume. */
export const resumeProblem = (items: readonly ChecklistItem[]): Problem => ({
  code: 'checklist_not_ready',
  message: items.map((item) => item.reason).join(' '),
  nextStep: `${items[0]?.nextStep ?? 'Fix it.'} Then resume.`,
});

/**
 * Why a change of a campaign that ran did not work (day 20). The words for a publish speak of things that are
 * "made so far", of deleting and submitting again; here the campaign stays as it is.
 */
export function changeProblem(kind: CampaignChangeKind, error: unknown): Problem {
  const problem = problemOf(error);
  const message = problem.message.replace(` ${PAUSED}`, '');
  if (kind === 'pause') {
    return {
      ...problem,
      message: `It may still be running. ${message}`,
      nextStep: 'Pause it in Meta Ads Manager now, then check it here again.',
    };
  }
  const again = kind === 'resume' ? 'Resume it again' : 'Change the budget again';
  return {
    ...problem,
    message,
    nextStep:
      problem.code === 'meta_reconnect_required' || problem.code === 'meta_permission_missing'
        ? 'Ask the Owner to reconnect Facebook in Connected Accounts, then try again.'
        : problem.code === 'meta_budget_too_low'
          ? 'Choose a higher budget.'
          : `${again} in a few minutes. If it does not work, make the change in Meta Ads Manager: we take it over from there.`,
  };
}

export const spendProblem = (message: string): Problem => ({
  code: 'spend_limit',
  message,
  nextStep: 'An Owner or Admin can raise the monthly spend limit. Then retry.',
});

/** A failed deletion. */
export const deleteProblem = (problem: Problem): Problem => ({
  ...problem,
  message: `Not everything could be deleted on Facebook. ${problem.message}`,
  nextStep: 'Delete it again in a few minutes.',
});

const reasonOf = (error: AppError) =>
  (error.details as { reason?: unknown } | undefined)?.reason ?? null;

/** Worth another try by itself: an outage, a rate limit, or a fault nobody expected. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof MetaApiError)
    return error.kind === 'unavailable' || error.kind === 'rate_limited';
  if (error instanceof AppError) return error instanceof ServiceUnavailableError;
  return true;
}

export function problemOf(error: unknown): Problem {
  if (error instanceof MetaApiError) {
    const { kind, code, subcode } = error.info;
    const known = explainPublishError(error.info);
    if (known !== null) {
      return {
        code: known.budget === true ? 'meta_budget_too_low' : 'meta_refused',
        message: known.message,
        nextStep: known.nextStep,
      };
    }
    switch (kind) {
      case 'unavailable':
        return {
          code: 'meta_unavailable',
          message: `Facebook did not answer. ${PAUSED}`,
          nextStep:
            'Retry in a few minutes. We first look at what is there, so nothing is made twice.',
        };
      case 'rate_limited':
        return {
          code: 'meta_unavailable',
          message: `Facebook asked us to slow down. ${PAUSED}`,
          nextStep: 'Retry in an hour.',
        };
      case 'permission_missing':
        return {
          code: 'meta_permission_missing',
          message: 'Facebook says Marketing OS may not do this in the ad account.',
          nextStep: 'Ask the Owner to reconnect Facebook in Connected Accounts, then retry.',
        };
      case 'account_disabled':
        return {
          code: 'meta_account_restricted',
          message: 'Facebook has blocked advertising for this ad account or person.',
          nextStep: 'Open Account Quality in Meta Business Suite to see why, then retry.',
        };
      case 'token_expired':
        break;
      case 'unknown': {
        const number = [code, subcode].filter((n) => n !== null).join(' / ');
        return {
          code: 'meta_refused',
          message: `Facebook refused this step${number === '' ? '' : ` (error ${number})`}. ${PAUSED}`,
          nextStep:
            'Retry once. If Facebook refuses again, delete what was created, check the campaign, and submit it again.',
        };
      }
    }
  }
  const reason = error instanceof AppError ? reasonOf(error) : null;
  if (
    error instanceof MetaApiError ||
    reason === 'meta_reconnect_required' ||
    reason === 'connection_not_active'
  ) {
    return {
      code: 'meta_reconnect_required',
      message: 'The Facebook connection does not work any more.',
      nextStep: 'Ask the Owner to reconnect Facebook in Connected Accounts, then retry.',
    };
  }
  if (error instanceof ServiceUnavailableError) {
    return {
      code: 'meta_unavailable',
      message: `Facebook cannot be reached right now. ${PAUSED}`,
      nextStep: 'Retry in a few minutes.',
    };
  }
  return PROBLEMS.internal;
}
