import {
  AI_PAUSED_BY_OWNER_REASON,
  AI_RATE_LIMITED_REASON,
  aiAllowanceReachedDetailsSchema,
  aiConfirmRequiredDetailsSchema,
  aiPausedDetailsSchema,
  aiRateLimitedDetailsSchema,
  approvalConflictDetailsSchema,
  conflictReasonSchema,
  forbiddenReasonSchema,
  idempotencyConflictReasonSchema,
  metaUnavailableReasonSchema,
  AD_SPEND_CONFLICT_REASONS,
  CAMPAIGN_CONFLICT_REASONS,
  checklistConflictDetailsSchema,
  DOMAIN_TAKEN_REASON,
  type AD_SPEND_LIMIT_REFUSED_CODES,
  type AiEstimate,
  type BRAIN_CONFLICT_REASONS,
  type CAMPAIGN_AI_CONFLICT_REASONS,
  type CAMPAIGN_AI_UNAVAILABLE_REASONS,
  type CAMPAIGN_DRAFT_CONFLICT_REASONS,
  type CAMPAIGN_DRAFT_REFUSED_CODES,
  type BROCHURE_CONFLICT_REASONS,
  type ASSET_SELECTION_ISSUE_CODES,
  type CONTACT_CONFLICT_REASONS,
  type CONTACT_IMPORT_CONFLICT_REASONS,
  type DEFAULTS_ISSUE_CODES,
  type LEAD_FORM_CONFLICT_REASONS,
  type LEAD_FORM_ISSUE_CODES,
  type META_CONFLICT_REASONS,
  type META_UNAVAILABLE_REASONS,
  type ONBOARDING_CONFLICT_REASONS,
  type ApprovalConflictReason,
  type ChecklistItem,
  type ConflictReason,
  type ErrorCode,
  type ForbiddenReason,
  type IdempotencyConflictReason,
} from '@marketing-os/contracts';

/** The API's error codes, plus two the client raises itself. */
export type ApiErrorCode = ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

/**
 * A failed API call, in the one error format (CLAUDE.md rule 25). `requestId` matches the API's
 * logs and Sentry, so it is shown to the user on unexpected errors.
 */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(options: {
    status: number;
    code: ApiErrorCode;
    message: string;
    details?: unknown;
    requestId: string | null;
  }) {
    super(options.message);
    this.name = 'ApiRequestError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

/**
 * An error whose message is written for the user (a check in the browser before a request), so
 * describeError shows it as it is.
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

function reasonOf(error: unknown): unknown {
  if (!(error instanceof ApiRequestError)) return undefined;
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('reason' in details)) return undefined;
  return details.reason;
}

/** `details.reason` of a 403, when it is one the client can act on (FORBIDDEN_REASONS). */
export function forbiddenReason(error: unknown): ForbiddenReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'FORBIDDEN') return undefined;
  const parsed = forbiddenReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

/** `details.reason` of a 409 (CONFLICT_REASONS). */
export function conflictReason(error: unknown): ConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = conflictReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

/** 409 CONFLICT details from approve, reject or cancel routes. */
export function approvalConflict(error: unknown) {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = approvalConflictDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data : undefined;
}

export function idempotencyConflictReason(error: unknown): IdempotencyConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const parsed = idempotencyConflictReasonSchema.safeParse(reasonOf(error));
  return parsed.success ? parsed.data : undefined;
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'NOT_FOUND';
}

// ---- AI errors (contracts shared/ai.ts) ------------------------------------------------------------

/** 503 with details.reason `ai_paused`: AI is paused for this deployment, our team is notified. */
export function isAiPaused(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.code === 'SERVICE_UNAVAILABLE' &&
    aiPausedDetailsSchema.safeParse(error.details).success
  );
}

/**
 * 429 with details.reason `ai_user_rate_limit`: this user started too many AI requests. Returns the
 * seconds to wait (null when details do not match aiRateLimitedDetailsSchema), or undefined for any
 * other error.
 */
export function aiRateLimitRetryAfter(error: unknown): number | null | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'RATE_LIMITED') return undefined;
  if (reasonOf(error) !== AI_RATE_LIMITED_REASON) return undefined;
  const parsed = aiRateLimitedDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.retryAfterSeconds : null;
}

/** 402 AI_ALLOWANCE_REACHED: a heavy task at 100% of the monthly allowance. */
export function aiAllowanceReached(error: unknown) {
  if (!(error instanceof ApiRequestError) || error.code !== 'AI_ALLOWANCE_REACHED')
    return undefined;
  const parsed = aiAllowanceReachedDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data : undefined;
}

/** 428 AI_CONFIRM_REQUIRED: the estimate to show in the heavy-task notice before sending again. */
export function aiConfirmEstimate(error: unknown): AiEstimate | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'AI_CONFIRM_REQUIRED') return undefined;
  const parsed = aiConfirmRequiredDetailsSchema.safeParse(error.details);
  return parsed.success ? parsed.data.estimate : undefined;
}

function waitText(seconds: number | null): string {
  if (seconds === null) return 'in a few minutes';
  if (seconds < 60) return seconds <= 1 ? 'in a second' : `in ${String(seconds)} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'in a minute' : `in ${String(minutes)} minutes`;
}

const CONFLICT_MESSAGES: Record<ConflictReason, string> = {
  last_owner: 'A business needs at least one Owner. Make someone else an Owner first.',
  already_member: 'This person is already a member of the business.',
  invitation_pending: 'This email already has a pending invitation.',
  invitation_expired: 'This invitation has expired. Ask for a new one.',
  invitation_used: 'This invitation has already been used.',
  invitation_revoked: 'This invitation was cancelled. Ask for a new one.',
  concurrent_change: 'Someone else changed this at the same time. Please try again.',
};

const APPROVAL_CONFLICT_MESSAGES: Record<ApprovalConflictReason, string> = {
  approval_not_pending: 'This approval has already been decided.',
  approval_expired: 'This approval has expired and can no longer be approved.',
  action_no_longer_allowed:
    'This action is no longer allowed. Please reject the approval with a note.',
};

const IDEMPOTENCY_CONFLICT_MESSAGES: Record<IdempotencyConflictReason, string> = {
  idempotency_key_reused: 'This request key was already used for a different action.',
  idempotency_request_in_progress: 'This request is still running. Please wait a moment.',
};

const FORBIDDEN_MESSAGES: Record<ForbiddenReason, string> = {
  reauth_required: 'Please confirm it is you to continue.',
  role_not_allowed: 'Your role does not allow this change.',
  email_mismatch: 'This invitation was sent to a different email address.',
};

// ---- Week 2 modules (Brain, onboarding, contacts, import/export; D17–D19) ------------------------

type ModuleConflictReason =
  | (typeof BRAIN_CONFLICT_REASONS)[number]
  | (typeof BROCHURE_CONFLICT_REASONS)[number]
  | (typeof ONBOARDING_CONFLICT_REASONS)[number]
  | (typeof CONTACT_CONFLICT_REASONS)[number]
  | (typeof CONTACT_IMPORT_CONFLICT_REASONS)[number]
  | (typeof META_CONFLICT_REASONS)[number]
  | (typeof LEAD_FORM_CONFLICT_REASONS)[number]
  | (typeof CAMPAIGN_DRAFT_CONFLICT_REASONS)[number]
  | (typeof CAMPAIGN_AI_CONFLICT_REASONS)[number]
  | typeof AI_PAUSED_BY_OWNER_REASON
  | typeof DOMAIN_TAKEN_REASON;

const MODULE_CONFLICT_MESSAGES: Record<ModuleConflictReason, string> = {
  draft_superseded:
    'This AI draft was replaced or the field was edited. Look at the latest version.',
  ai_write_in_progress: 'The AI is already writing this field. Wait for it to finish.',
  limit_reached: 'You have reached the most items allowed here. Remove one to add another.',
  restore_window_passed: 'This can no longer be restored: the 30-day undo window has passed.',
  invalid_state: 'This step is not possible right now. Refresh to see the latest state.',
  already_confirmed: 'These items were already saved.',
  question_required: 'This question is required, so it cannot be skipped.',
  required_missing: 'Answer the required questions before finishing.',
  question_not_available: 'This question is not part of your setup any more. Refresh the page.',
  onboarding_finished: 'Setup is finished. Change your answers in the Business Brain.',
  scan_retry_not_allowed: 'The website cannot be read again right now.',
  scan_not_ready: 'The website has not been read yet.',
  custom_field_limit_reached: 'You have 50 custom fields already. Delete one to add another.',
  custom_field_name_taken: 'A custom field with this name already exists.',
  choice_in_use: 'Some contacts use this choice, so it cannot be removed.',
  tag_name_taken: 'A tag with this name already exists.',
  duplicate_not_open: 'This possible duplicate was already reviewed.',
  export_expired: 'This export file has been deleted. Start a new export.',
  connect_state_invalid: 'This Facebook sign-in has expired or was already used. Start again.',
  meta_code_rejected: 'Facebook did not accept the sign-in. Start again.',
  connection_not_active: 'Facebook is not connected right now. Connect or reconnect it first.',
  meta_reconnect_required: 'Facebook no longer accepts this connection. Reconnect it.',
  meta_permission_missing:
    'Facebook did not allow this. Reconnect and allow every permission Marketing OS asks for.',
  page_not_selected:
    'Marketing OS does not use this Facebook Page yet. An Owner must select it in Connected accounts first.',
  page_token_missing:
    'Marketing OS has no access to this Facebook Page yet. Refresh the accounts in Connected accounts, then try again.',
  page_already_linked:
    'This Facebook Page already sends its leads to another business in Marketing OS. Turn leads off for this Page there first.',
  ad_account_not_selected:
    'No working ad account is chosen. An Owner must choose one in Connected accounts first.',
  draft_submitted: 'This campaign was already submitted, so it can no longer be changed.',
  step_not_available: 'This step is not open yet.',
  draft_changed:
    'Someone else changed this campaign at the same moment. You now see the latest version: check it, then save again.',
  brain_too_empty:
    'The Business Brain says too little to write from. Add your services or a description there first.',
  no_ad_text: 'Write and save the text of the ad first.',
  [AI_PAUSED_BY_OWNER_REASON]: 'AI is paused for this business. An Owner can switch it on again.',
  [DOMAIN_TAKEN_REASON]: 'This web address is already used on Marketing OS. Choose another one.',
};

const MODULE_CONFLICT_REASONS = new Set<string>(Object.keys(MODULE_CONFLICT_MESSAGES));

/** `details.reason` of a 409 from a Week 2 module route. */
export function moduleConflictReason(error: unknown): ModuleConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const reason = reasonOf(error);
  return typeof reason === 'string' && MODULE_CONFLICT_REASONS.has(reason)
    ? (reason as ModuleConflictReason)
    : undefined;
}

/**
 * Conflicts of a submitted campaign (contracts shared/campaigns.ts, ad-spend.ts). The API writes their
 * message for the user, with the month and the amounts, so it is shown as it comes. They also answer an
 * approval, which runs the same checks. `draft_submitted` has a sentence of its own in the wizard.
 */
const SERVER_WORDED_REASONS: ReadonlySet<unknown> = new Set(
  [...CAMPAIGN_CONFLICT_REASONS, ...AD_SPEND_CONFLICT_REASONS].filter(
    (reason) => reason !== 'draft_submitted',
  ),
);

type CampaignConflictReason =
  (typeof CAMPAIGN_CONFLICT_REASONS)[number] | (typeof AD_SPEND_CONFLICT_REASONS)[number];

/** `details.reason` of a 409 about a submitted campaign or the monthly spend limit. */
export function campaignConflictReason(error: unknown): CampaignConflictReason | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'CONFLICT') return undefined;
  const reason = reasonOf(error);
  return SERVER_WORDED_REASONS.has(reason) || reason === 'draft_submitted'
    ? (reason as CampaignConflictReason)
    : undefined;
}

/** What still fails, from a 409 `checklist_not_ready`; empty for any other error. */
export function failedChecklistItems(error: unknown): readonly ChecklistItem[] {
  if (campaignConflictReason(error) !== 'checklist_not_ready') return [];
  const details = checklistConflictDetailsSchema.safeParse((error as ApiRequestError).details);
  return details.success ? details.data.items : [];
}

/** 409 `not_ready` of a module's action (Week 6, D40): the API says in a sentence what is missing. */
const isActionNotReady = (error: unknown): error is ApiRequestError =>
  error instanceof ApiRequestError && error.code === 'CONFLICT' && reasonOf(error) === 'not_ready';

/** The 403 the upload helper raises when storage refuses the signed link (expired or changed). */
export function isUploadLinkExpired(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.code === 'FORBIDDEN' &&
    reasonOf(error) === 'upload_link_expired'
  );
}

export type ValidationIssue = { path: string; code: string; message: string };

/**
 * `details.issues` of a 400 VALIDATION_ERROR. The API joins each path with dots
 * (`fields.profile.tagline`, `items.0.value`); an empty list for any other error.
 */
export function validationIssues(error: unknown): ValidationIssue[] {
  if (!(error instanceof ApiRequestError) || error.code !== 'VALIDATION_ERROR') return [];
  const details = error.details;
  if (typeof details !== 'object' || details === null || !('issues' in details)) return [];
  const issues: unknown = details.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue: unknown) => {
    if (typeof issue !== 'object' || issue === null) return [];
    const { path, code, message } = issue as Record<string, unknown>;
    if (typeof message !== 'string') return [];
    return [
      {
        path:
          typeof path === 'string' ? path : Array.isArray(path) ? path.map(String).join('.') : '',
        code: typeof code === 'string' ? code : '',
        message,
      },
    ];
  });
}

/** The first issue's message under `path` (exact, or a deeper path below it), if any. */
export function issueAt(error: unknown, path: string): string | undefined {
  return validationIssues(error).find(
    (issue) => issue.path === path || issue.path.startsWith(`${path}.`),
  )?.message;
}

/** Connected Meta assets: the selection and the defaults (contracts shared/connections.ts). */
const META_ISSUE_MESSAGES: Record<
  (typeof ASSET_SELECTION_ISSUE_CODES)[number] | (typeof DEFAULTS_ISSUE_CODES)[number],
  string
> = {
  unknown_asset: 'This account is no longer shared with Marketing OS. Choose another.',
  asset_not_usable: 'This account cannot be used right now. Choose another.',
  too_many_selected: 'Too many accounts of one kind are chosen. Untick some and save again.',
  wrong_kind: 'This is not the right kind of account. Choose another.',
  not_selected: 'Marketing OS does not use this account yet. An Owner must select it first.',
};

/** Lead forms (contracts shared/lead-forms.ts). */
const LEAD_FORM_ISSUE_MESSAGES: Record<(typeof LEAD_FORM_ISSUE_CODES)[number], string> = {
  unknown_custom_field: 'This contact field is no longer available. Choose another text field.',
  privacy_policy_required:
    'Facebook needs a link to your privacy policy. Add one here, or in the Business Brain.',
  meta_rejected_form: 'Facebook did not accept this form. Check the questions and links.',
};

/** Refused, nothing saved (contracts shared/campaign-drafts.ts). */
const CAMPAIGN_ISSUE_MESSAGES: Record<
  Exclude<(typeof CAMPAIGN_DRAFT_REFUSED_CODES)[number], 'unknown_asset'>,
  string
> = {
  goal_not_available: 'This goal is not available yet. Choose another one.',
  unknown_location: 'Facebook does not know this place. Pick it from the search.',
  unknown_interest: 'Facebook does not know this interest any more. Pick it from the search.',
  unknown_saved_audience: 'This audience is not in the ad account. Pick one from the list.',
  unknown_media: 'This image is no longer in your Media Library. Choose another one.',
  unknown_lead_form: 'This lead form is not available. Choose one from the list, or make one.',
  method_not_available: 'This way of collecting leads is not available for this campaign.',
};

/** The monthly spend limit of an ad account (contracts shared/ad-spend.ts). */
const SPEND_LIMIT_ISSUE_MESSAGES: Record<(typeof AD_SPEND_LIMIT_REFUSED_CODES)[number], string> = {
  other_currency: 'Give the limit in the currency of the ad account. Reload the page to see it.',
  must_be_above_zero: 'Set a limit above zero.',
};

/**
 * Messages for the reasons a contract's own checks put in `details.issues[].code` (the API sends the
 * reason instead of Zod's generic `custom`). Other codes fall back to the issue's message.
 */
const ISSUE_CODE_MESSAGES: Readonly<Record<string, string>> = {
  ...META_ISSUE_MESSAGES,
  ...LEAD_FORM_ISSUE_MESSAGES,
  ...CAMPAIGN_ISSUE_MESSAGES,
  ...SPEND_LIMIT_ISSUE_MESSAGES,
  field_read_only: 'This field comes from your website scan and cannot be edited here.',
  file_too_large: 'This file is too large.',
  file_type_not_allowed: 'This type of file cannot be uploaded here.',
  extension_mismatch: 'The file name does not match the type of file.',
};

/** The sentence for one validation issue: by its reason code when known, else its message. */
export function describeIssueCode(issue: ValidationIssue): string {
  // Our sentence for `unknown_media` is about an image; the server's says what it is.
  if (issue.code === 'unknown_media' && issue.path === 'video.mediaId') return issue.message;
  return ISSUE_CODE_MESSAGES[issue.code] ?? issue.message;
}

/** The sentence for the first issue exactly at `path`, by its reason code when known. */
export function issueTextAt(error: unknown, path: string): string | undefined {
  const issue = validationIssues(error).find((item) => item.path === path);
  return issue && describeIssueCode(issue);
}

const META_UNAVAILABLE_MESSAGES: Record<(typeof META_UNAVAILABLE_REASONS)[number], string> = {
  meta_not_configured: 'Connecting Facebook is not set up on this server yet.',
  meta_unavailable: 'Facebook did not answer. Try again shortly.',
  meta_rate_limited: 'Facebook asked us to slow down.',
};

/** The sentence for a 503 about Meta (META_UNAVAILABLE_REASONS), if it is one. */
function metaUnavailableText(error: unknown): string | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'SERVICE_UNAVAILABLE') return undefined;
  const reason = metaUnavailableReasonSchema.safeParse(reasonOf(error));
  if (!reason.success) return undefined;
  const text = META_UNAVAILABLE_MESSAGES[reason.data];
  if (reason.data !== 'meta_rate_limited') return text;
  const seconds = (error.details as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return `${text} Try again ${waitText(typeof seconds === 'number' ? seconds : null)}.`;
}

/** The wizard's AI help (contracts shared/campaign-ad-steps.ts); `ai_paused` has its own message. */
const CAMPAIGN_AI_MESSAGES: Record<
  Exclude<(typeof CAMPAIGN_AI_UNAVAILABLE_REASONS)[number], 'ai_paused'>,
  string
> = {
  ai_unavailable: 'AI is not available right now. Try again, or fill this in yourself.',
  ai_answer_unusable:
    'The AI gave no usable answer this time. Try again, or fill this in yourself.',
};

function campaignAiText(error: unknown): string | undefined {
  if (!(error instanceof ApiRequestError) || error.code !== 'SERVICE_UNAVAILABLE') return undefined;
  const reason = reasonOf(error);
  return reason === 'ai_unavailable' || reason === 'ai_answer_unusable'
    ? CAMPAIGN_AI_MESSAGES[reason]
    : undefined;
}

/** `details.limit` of a 409 `limit_reached`, when the API sent it. */
export function conflictLimit(error: unknown): number | undefined {
  if (moduleConflictReason(error) !== 'limit_reached') return undefined;
  const details = (error as ApiRequestError).details;
  if (typeof details !== 'object' || details === null || !('limit' in details)) return undefined;
  return typeof details.limit === 'number' ? details.limit : undefined;
}

/** True when the user closed Clerk's re-verification dialog instead of confirming. */
export function isReverificationCancelled(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'reverification_cancelled'
  );
}

/**
 * The API still wants a recent sign-in, or the user closed the dialog. Nothing was done, so the same
 * action can be sent again as it is.
 */
export function needsReverification(error: unknown): boolean {
  return isReverificationCancelled(error) || forbiddenReason(error) === 'reauth_required';
}

/** A sentence for a toast or an inline error. Unexpected errors include the request ID. */
export function describeError(error: unknown): string {
  if (error instanceof UserFacingError) return error.message;
  if (isReverificationCancelled(error)) return FORBIDDEN_MESSAGES.reauth_required;
  if (isUploadLinkExpired(error)) {
    return 'The upload link has expired. Choose the file again to get a new link.';
  }
  const limit = conflictLimit(error);
  if (limit !== undefined) {
    return `You can have at most ${String(limit)} here. Remove one to add another.`;
  }
  if (
    error instanceof ApiRequestError &&
    SERVER_WORDED_REASONS.has(campaignConflictReason(error))
  ) {
    return error.message;
  }
  if (isActionNotReady(error)) return error.message;
  const moduleConflict = moduleConflictReason(error);
  if (moduleConflict) return MODULE_CONFLICT_MESSAGES[moduleConflict];
  const approval = approvalConflict(error);
  if (approval) return APPROVAL_CONFLICT_MESSAGES[approval.reason];
  const idempotency = idempotencyConflictReason(error);
  if (idempotency) return IDEMPOTENCY_CONFLICT_MESSAGES[idempotency];
  const conflict = conflictReason(error);
  if (conflict) return CONFLICT_MESSAGES[conflict];
  if (error instanceof ApiRequestError && error.code === 'CONFLICT') {
    return 'This action could not be completed because the item changed. Please refresh and try again.';
  }
  const forbidden = forbiddenReason(error);
  if (forbidden) return FORBIDDEN_MESSAGES[forbidden];
  const metaUnavailable = metaUnavailableText(error);
  if (metaUnavailable) return metaUnavailable;
  if (isAiPaused(error)) return 'AI is paused, our team has been notified.';
  const campaignAi = campaignAiText(error);
  if (campaignAi) return campaignAi;
  const aiRetryAfter = aiRateLimitRetryAfter(error);
  if (aiRetryAfter !== undefined) {
    return `You have started a lot of AI requests. Try again ${waitText(aiRetryAfter)}.`;
  }
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'AI_ALLOWANCE_REACHED':
        return 'Your monthly AI allowance is used up, so heavy AI tasks are paused until it resets.';
      case 'AI_CONFIRM_REQUIRED':
        return 'This AI task uses more credits. Confirm the estimate to continue.';
      case 'UNAUTHENTICATED':
        return 'Your session has ended or your email is not verified. Sign in again to continue.';
      case 'NETWORK_ERROR':
        return 'Cannot reach Marketing OS. Check your connection and try again.';
      case 'RATE_LIMITED':
        return 'Too many requests. Wait a moment and try again.';
      case 'SERVICE_UNAVAILABLE':
        return 'Marketing OS is temporarily unavailable. Please try again shortly.';
      case 'FORBIDDEN':
        return 'You do not have permission to do this.';
      case 'NOT_FOUND':
        return 'This was not found, or you no longer have access to it.';
      case 'VALIDATION_ERROR': {
        const first = validationIssues(error)[0];
        return first ? describeIssueCode(first) : error.message;
      }
      case 'CONFLICT':
        return error.message;
      default:
        return error.requestId
          ? `Something went wrong. Reference: ${error.requestId}`
          : 'Something went wrong. Please try again.';
    }
  }
  return 'Something went wrong. Please try again.';
}

/** The client's own words for an answer that is not in our error format (a proxy or gateway). */
export const requestFailedText = (status: number) =>
  `Request failed with status ${String(status)}.`;

/**
 * The server's own sentence for a 409 or 503, on screens where the contract asks for it (it says what to do
 * next, in plain English); every other error as `describeError` puts it.
 */
export function describeServerRefusal(error: unknown): string {
  return error instanceof ApiRequestError &&
    (error.code === 'CONFLICT' || error.code === 'SERVICE_UNAVAILABLE') &&
    error.message !== requestFailedText(error.status)
    ? error.message
    : describeError(error);
}

/** Errors worth another poll: the API or the network was briefly unavailable, or a short 429. */
export function isTransient(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    ['SERVICE_UNAVAILABLE', 'NETWORK_ERROR', 'RATE_LIMITED'].includes(error.code)
  );
}
