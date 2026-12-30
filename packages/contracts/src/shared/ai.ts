/**
 * AI credits, usage, estimates and the heavy-task notice (Week 1 plan days 4–5; V1 plan 9.8; D14).
 * Requested by Developer B for the usage card, the heavy-task notice and the allowance banners
 * (apps/web/docs/contract-requests/ai-usage-and-estimate.md).
 *
 * Users see AI credits, never tokens, models or our cost. Credits are whole numbers.
 *
 * GET    /api/v1/businesses/{businessId}/ai/usage                      → aiUsageSchema          (any member)
 * POST   /api/v1/businesses/{businessId}/ai/estimate   aiEstimateRequestSchema → aiEstimateSchema (any member; no side effects)
 * GET    /api/v1/businesses/{businessId}/ai/reminders                  → aiReminderListSchema   (any member: own choices)
 * PUT    /api/v1/businesses/{businessId}/ai/reminders/{task}           → 204  "don't remind me" (Owner, Admin, Editor)
 * DELETE /api/v1/businesses/{businessId}/ai/reminders/{task}           → 204  remind me again   (Owner, Admin, Editor)
 * GET    /api/v1/businesses/{businessId}/ai/pause                      → aiPauseSchema          (any member)
 * PUT    /api/v1/businesses/{businessId}/ai/pause      updateAiPauseRequestSchema → aiPauseSchema (Owner)
 * POST   /api/v1/businesses/{businessId}/ai/test       aiTestRequestSchema → 202 aiTestResponseSchema (Owner, Admin)
 * GET    /api/v1/businesses/{businessId}/jobs/{jobId}                  → jobStatusSchema        (any member)
 *
 * Errors of AI work (also the `code` of a failed job):
 * - 402 AI_ALLOWANCE_REACHED, details aiAllowanceReachedDetailsSchema: a heavy task at 100% of the
 *   monthly allowance. Light and medium tasks and revenue-critical work keep running.
 * - 428 AI_CONFIRM_REQUIRED, details aiConfirmRequiredDetailsSchema (carries the estimate, so the
 *   notice can open from the error): a heavy task sent without `confirmed: true`, unless the user
 *   chose "don't remind me" for it. Send the request again with `confirmed: true`.
 * - 503 SERVICE_UNAVAILABLE with details.reason `ai_paused`: AI is paused for this deployment and our
 *   team has been notified (OpenAI limit or key problem). Show "AI is paused, our team has been
 *   notified". Other 503s are short outages: retry later.
 * - 409 CONFLICT with details aiPausedByOwnerDetailsSchema (reason `ai_paused_by_owner`): an Owner paused AI for this
 *   business. Show who and since when (GET …/ai/pause). A queued job fails with CONFLICT and is not repeated.
 * - 429 RATE_LIMITED with details aiRateLimitedDetailsSchema (reason `ai_user_rate_limit`,
 *   retryAfterSeconds; also the Retry-After header): this user sent too many AI requests in a short
 *   time. Other 429s are the API's own per-IP and per-user limits (Retry-After header only).
 */
import { z } from 'zod';
import { brainJobDraftSchema } from './brain.js';

const isoDate = z.iso.datetime({ offset: false });
const credits = z.int().nonnegative();
/** Percent with one decimal, rounded down. Can be above 100 (light and medium tasks keep running). */
const percent = z.number().nonnegative();

/** Task names, e.g. `content.website`. The list of tasks is data (ai_feature_tiers). */
export const aiTaskNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/)
  .max(64);

export const AI_TIERS = ['light', 'medium', 'heavy'] as const;
export const aiTierSchema = z.enum(AI_TIERS);
export type AiTier = z.infer<typeof aiTierSchema>;

/**
 * Where the business is in its monthly allowance (from the server; the web app never hard-codes the
 * thresholds): ok < 80%, warning 80–99.9%, reached ≥ 100% (heavy tasks blocked).
 */
export const AI_ALLOWANCE_LEVELS = ['ok', 'warning', 'reached'] as const;
export const aiAllowanceLevelSchema = z.enum(AI_ALLOWANCE_LEVELS);
export type AiAllowanceLevel = z.infer<typeof aiAllowanceLevelSchema>;

// ---- GET …/ai/usage ----------------------------------------------------------------------------

export const aiUsageSchema = z.strictObject({
  /** The calendar month in the business's timezone, as UTC instants: [periodStart, periodEnd). */
  periodStart: isoDate,
  periodEnd: isoDate,
  /** The business's IANA timezone that defines the month and the `byDay` dates. */
  timezone: z.string(),
  creditsUsed: credits,
  allowanceCredits: credits,
  /** max(allowance − used, 0). */
  creditsRemaining: credits,
  percentUsed: percent,
  level: aiAllowanceLevelSchema,
  /** AI is paused for this deployment (show "AI is paused, our team has been notified"). */
  aiPaused: z.boolean(),
  /** Week 6: an Owner paused AI for this business; who and when: GET …/ai/pause. The API always sends it. */
  aiPausedByOwner: z.boolean().optional(),
  /** Every task with usage this month, credits descending, then label. No "Other" bucket. */
  byFeature: z.array(z.strictObject({ task: aiTaskNameSchema, label: z.string(), credits })),
  /** Every day of the month so far (business timezone), oldest first, including days with 0. */
  byDay: z.array(z.strictObject({ date: z.iso.date(), credits })),
});
export type AiUsage = z.infer<typeof aiUsageSchema>;

// ---- POST …/ai/estimate --------------------------------------------------------------------------

export const aiEstimateRequestSchema = z.strictObject({
  task: aiTaskNameSchema,
  /** How many units (pages, posts, images, requests: see the task's `unit`). Default 1. */
  units: z.int().min(1).max(1000).default(1),
});
export type AiEstimateRequest = z.input<typeof aiEstimateRequestSchema>;

export const aiEstimateSchema = z.strictObject({
  task: aiTaskNameSchema,
  taskLabel: z.string(),
  tier: aiTierSchema,
  /** What one unit is (page, post, image, request). */
  unit: z.string(),
  units: z.int().min(1),
  /**
   * The most units this task takes in one request (e.g. 30 pages); more is a 400.
   *
   * maxUnits, creditsUsed and allowanceCredits (added 17 Dec, Dev B's request) are always sent by
   * the API. They are optional here only until the web app's mocks include them; then required.
   */
  maxUnits: z.int().min(1).optional(),
  estimatedCredits: credits,
  /**
   * estimatedCredits as a share of the monthly allowance (same rounding as percentUsed). An
   * allowance of 0 counts as 100%, as in GET …/ai/usage.
   */
  percentOfAllowance: percent,
  /** This month's credits used so far and the allowance: the same values as GET …/ai/usage. */
  creditsUsed: credits.optional(),
  allowanceCredits: credits.optional(),
  /** The business's level now (not after this task), as in GET …/ai/usage. */
  level: aiAllowanceLevelSchema,
  /** Show the heavy-task notice: a heavy task, unless this user chose "don't remind me" for it. */
  requiresConfirmation: z.boolean(),
  /** The task cannot run now: a heavy task at the `reached` level. Disable Continue. */
  blocked: z.boolean(),
});
export type AiEstimate = z.infer<typeof aiEstimateSchema>;

// ---- …/ai/reminders ("don't remind me for this task") -------------------------------------------

export const aiReminderSchema = z.strictObject({
  task: aiTaskNameSchema,
  taskLabel: z.string(),
  /** When the user turned the notice off. */
  createdAt: isoDate,
});
/** The signed-in user's tasks with the notice turned off, in this business. Not paginated (few). */
export const aiReminderListSchema = z.strictObject({ data: z.array(aiReminderSchema) });
export type AiReminderList = z.infer<typeof aiReminderListSchema>;

// ---- POST …/ai/test and GET …/jobs/{jobId} --------------------------------------------------------

export const aiTestRequestSchema = z.strictObject({ confirmed: z.boolean().optional() });
export const aiTestResponseSchema = z.strictObject({ jobId: z.string() });
export type AiTestResponse = z.infer<typeof aiTestResponseSchema>;

export const JOB_STATES = ['queued', 'running', 'retrying', 'completed', 'failed'] as const;
export const jobStateSchema = z.enum(JOB_STATES);
export type JobState = z.infer<typeof jobStateSchema>;

export const jobStatusSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  state: jobStateSchema,
  /** Runs so far (a failed run is retried up to 5 times in all). */
  attempts: z.int().nonnegative(),
  createdAt: isoDate,
  finishedAt: isoDate.nullable(),
  /** For a failed job: an error code (e.g. AI_ALLOWANCE_REACHED, SERVICE_UNAVAILABLE), no message. */
  failureCode: z.string().nullable(),
  /** The job's result, for jobs that have one the user may see (the AI test: its text). */
  result: z.strictObject({ text: z.string() }).nullable(),
  /**
   * Write with AI on a Brain field (`brain.write`, D17): the new draft once `completed`; null when
   * completed with nothing to write. Absent on other jobs. `result` stays null for these jobs.
   */
  draft: brainJobDraftSchema.nullable().optional(),
});
export type JobStatus = z.infer<typeof jobStatusSchema>;

// ---- Error details -------------------------------------------------------------------------------

export const aiAllowanceReachedDetailsSchema = z.strictObject({
  reason: z.literal('allowance_reached'),
  task: aiTaskNameSchema,
  creditsUsed: credits,
  allowanceCredits: credits,
  /** When the allowance starts again (start of next month, business timezone). */
  periodEnd: isoDate,
});

export const aiConfirmRequiredDetailsSchema = z.strictObject({
  reason: z.literal('confirm_required'),
  estimate: aiEstimateSchema,
});

export const aiPausedDetailsSchema = z.strictObject({ reason: z.literal('ai_paused') });

export const AI_PAUSED_BY_OWNER_REASON = 'ai_paused_by_owner';
export const aiPausedByOwnerDetailsSchema = z.strictObject({
  reason: z.literal(AI_PAUSED_BY_OWNER_REASON),
});

// ---- GET and PUT …/ai/pause (Week 6; V1 plan 9.7; D41) ---------------------------------------------

/** The two reasons AI may stand still. They are independent: resuming one does not end the other. */
export const aiPauseSchema = z.strictObject({
  /** The Owner's switch for this business; null: not paused. */
  pausedByOwner: z
    .strictObject({
      since: isoDate,
      /** Name null: no longer a member. */
      by: z.strictObject({ userId: z.uuid(), name: z.string().nullable() }).nullable(),
    })
    .nullable(),
  /** Our own pause for everybody (an OpenAI problem): `aiPaused` of the usage card. Only our team ends it. */
  pausedByPlatform: z.boolean(),
  /** What goes on while the Owner's switch is off, in words. */
  keepsRunning: z.array(z.string()),
});
export type AiPause = z.infer<typeof aiPauseSchema>;

/** Repeating it changes nothing. */
export const updateAiPauseRequestSchema = z.strictObject({ paused: z.boolean() });

export const AI_RATE_LIMITED_REASON = 'ai_user_rate_limit';

/** 429 RATE_LIMITED from AI work: this user's AI requests per window (platform setting). */
export const aiRateLimitedDetailsSchema = z.strictObject({
  reason: z.literal(AI_RATE_LIMITED_REASON),
  /** Seconds until the user may try again (at least 1); the Retry-After header says the same. */
  retryAfterSeconds: z.int().min(1),
});
export type AiRateLimitedDetails = z.infer<typeof aiRateLimitedDetailsSchema>;
