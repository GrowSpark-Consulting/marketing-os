/**
 * The main dashboard summary (Week 2 plan day 10: the empty dashboard; filled in from Week 8). Requested
 * by Developer B (onboarding-and-dashboard.md §"Empty dashboard").
 *
 * GET /api/v1/businesses/{businessId}/dashboard/summary → dashboardSummarySchema (any member)
 *
 * - For a new business every count is 0 and every amount is 0 in the business currency; the web app
 *   may skip the metric tiles while `hasActivity` is false. Fields are only ever added.
 * - "This month" is the calendar month in the business's timezone ([periodStart, periodEnd) in UTC).
 * - `nextSteps` are in the order to show. Each says which permission it needs, so the web app can
 *   hide or disable steps the member cannot do (e.g. connect Facebook needs the Owner).
 */
import { z } from 'zod';
import { moneySchema } from './money.js';
import { permissionSchema } from './permissions.js';

const isoDate = z.iso.datetime({ offset: false });
const count = z.int().nonnegative();

export const NEXT_STEP_KINDS = [
  'finish_onboarding',
  /** A skipped onboarding question; `questionId` names it. Leads to the Brain field. */
  'answer_question',
  'confirm_scan',
  'review_brain_drafts',
  'connect_facebook',
  'import_contacts',
  'create_first_campaign',
] as const;

/** Where a step leads; the web app maps each to its route. */
export const NEXT_STEP_TARGETS = [
  'onboarding',
  'brain',
  'connected_accounts',
  'contacts_import',
  'meta_campaign_new',
] as const;

export const nextStepSchema = z.strictObject({
  /** Stable per business, e.g. `answer_question:offerings`. */
  id: z.string(),
  kind: z.enum(NEXT_STEP_KINDS),
  label: z.string(),
  description: z.string().nullable(),
  done: z.boolean(),
  target: z.enum(NEXT_STEP_TARGETS),
  /** For `answer_question`: the question (and through it the Brain field). */
  questionId: z.string().nullable(),
  /** Who can do it. */
  permission: permissionSchema,
});
export type NextStep = z.infer<typeof nextStepSchema>;

export const dashboardSummarySchema = z.strictObject({
  onboardingStatus: z.enum(['in_progress', 'finished']),
  /** False until anything has happened (contacts, leads, spend): show the empty dashboard. */
  hasActivity: z.boolean(),
  timezone: z.string(),
  periodStart: isoDate,
  periodEnd: isoDate,
  metrics: z.strictObject({
    contacts: count,
    newLeadsThisMonth: count,
    customersThisMonth: count,
    revenueThisMonth: moneySchema,
    adSpendThisMonth: moneySchema,
  }),
  nextSteps: z.array(nextStepSchema),
});
export type DashboardSummary = z.infer<typeof dashboardSummarySchema>;
