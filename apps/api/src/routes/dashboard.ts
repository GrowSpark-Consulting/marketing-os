/**
 * The main dashboard summary (Week 2 plan day 10: the empty dashboard; contracts shared/dashboard.ts;
 * D18): GET …/dashboard/summary (any member).
 *
 * Until contacts, leads and ad spend exist (days 11, 13 and later weeks) every count is 0, every
 * amount is 0 in the business currency and `hasActivity` is false. "This month" is the calendar
 * month in the business's timezone.
 *
 * Next steps, in the order shown: finish onboarding, one per skipped question (done once its Brain
 * field has a value), check what the website scan found (when a scan completed), review Brain
 * drafts (when there are any), connect Facebook, import contacts, create the first campaign. Each
 * says which permission it needs, so the web app can hide or disable it.
 */
import {
  dashboardSummarySchema,
  type DashboardSummary,
  type NextStep,
} from '@marketing-os/contracts';
import { monthPeriod } from '@marketing-os/ai';
import { getContext, readStoredBrainFields } from '@marketing-os/core';
import type { RequestHandler } from 'express';
import { sendJson } from '../http.js';
import { ensureBrain } from '../services/brain.js';
import { ensureOnboarding, latestScan, questionOrder } from '../services/onboarding.js';
import type { RouteDependencies } from './deps.js';

type Step = Omit<NextStep, 'description' | 'questionId'> &
  Partial<Pick<NextStep, 'description' | 'questionId'>>;

const step = (s: Step): NextStep => ({ description: null, questionId: null, ...s });

export function dashboardSummaryHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    const db = getContext().db;
    const business = await db.business.findFirst({ select: { timezone: true, currency: true } });
    const timezone = business?.timezone ?? 'Asia/Kolkata';
    const currency = business?.currency ?? 'INR';
    const period = monthPeriod(deps.now(), timezone);

    const onboarding = await ensureOnboarding(db);
    const fields = readStoredBrainFields((await ensureBrain(db)).fields);
    const scan = await latestScan(db);
    const notDeleted = { status: 'draft', deletedAt: null } as const;
    const [fieldDrafts, services, offers, audiences] = await Promise.all([
      db.brainDraft.count({ where: { status: 'pending' } }),
      db.brainService.count({ where: notDeleted }),
      db.brainOffer.count({ where: notDeleted }),
      db.brainAudience.count({ where: notDeleted }),
    ]);
    const drafts = fieldDrafts + services + offers + audiences;

    const finished = onboarding.status === 'finished';
    const steps: NextStep[] = [
      step({
        id: 'finish_onboarding',
        kind: 'finish_onboarding',
        label: 'Finish setting up your business',
        done: finished,
        target: 'onboarding',
        permission: 'drafts.write',
      }),
    ];
    for (const question of questionOrder(onboarding.skippedQuestionIds)) {
      if (!onboarding.skippedQuestionIds.includes(question.id)) continue;
      steps.push(
        step({
          id: `answer_question:${question.id}`,
          kind: 'answer_question',
          label: `Add ${question.shortLabel.toLowerCase()}`,
          description: 'You skipped this while setting up. Add it in your Business Brain.',
          done: fields[question.brainField] !== undefined,
          target: 'brain',
          questionId: question.id,
          permission: 'drafts.write',
        }),
      );
    }
    if (scan?.state === 'completed') {
      steps.push(
        step({
          id: 'confirm_scan',
          kind: 'confirm_scan',
          label: 'Check what we found on your website',
          done: scan.confirmedAt !== null,
          target: 'onboarding',
          permission: 'drafts.write',
        }),
      );
    }
    if (drafts > 0) {
      steps.push(
        step({
          id: 'review_brain_drafts',
          kind: 'review_brain_drafts',
          label: 'Review suggestions in your Business Brain',
          done: false,
          target: 'brain',
          permission: 'drafts.write',
        }),
      );
    }
    steps.push(
      step({
        id: 'connect_facebook',
        kind: 'connect_facebook',
        label: 'Connect Facebook and Instagram',
        description: 'See your ads and leads in Marketing OS.',
        done: false,
        target: 'connected_accounts',
        permission: 'business.owner',
      }),
      step({
        id: 'import_contacts',
        kind: 'import_contacts',
        label: 'Import your contacts',
        done: false,
        target: 'contacts_import',
        permission: 'drafts.write',
      }),
      step({
        id: 'create_first_campaign',
        kind: 'create_first_campaign',
        label: 'Create your first campaign',
        done: false,
        target: 'meta_campaign_new',
        permission: 'drafts.write',
      }),
    );

    const zero = { amountMinor: 0, currency };
    const summary: DashboardSummary = {
      onboardingStatus: onboarding.status,
      hasActivity: false,
      timezone,
      periodStart: period.start.toISOString(),
      periodEnd: period.end.toISOString(),
      metrics: {
        contacts: 0,
        newLeadsThisMonth: 0,
        customersThisMonth: 0,
        revenueThisMonth: zero,
        adSpendThisMonth: zero,
      },
      nextSteps: steps,
    };
    sendJson(res, dashboardSummarySchema, summary);
  };
}
