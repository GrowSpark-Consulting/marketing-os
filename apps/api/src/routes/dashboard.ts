/**
 * The main dashboard summary (Week 2 plan day 10: the empty dashboard; contracts shared/dashboard.ts;
 * D18): GET …/dashboard/summary (any member).
 *
 * Contact metrics (day 11), over active contacts (not deleted, no erase requested):
 * - `contacts`: how many;
 * - `newLeadsThisMonth`: created this month;
 * - `customersThisMonth`: lead status customer, became a customer this month (`customerSince`);
 * - `revenueThisMonth`: the sum of those customers' values in the business currency (minor units).
 * `hasActivity` is true once the business has a contact or a campaign. `adSpendThisMonth` is what the
 * campaigns made here spent this month, in the business currency (week 8). "This month" is the calendar month in the business's timezone. The import step is done
 * once the business has any contact.
 *
 * Next steps, in the order shown: finish onboarding, one per skipped question (done once its Brain
 * field has a value), check what the website scan found (when a scan completed), review Brain
 * drafts (when there are any), connect Facebook, import contacts, create the first campaign. Each
 * says which permission it needs, so the web app can hide or disable it. "Connect Facebook" is done
 * while the business has a usable Meta connection (`active` or `expiring`); `needs_reconnect` and
 * `disconnected` show it as not done again (Dev B's audit, 24 Dec 2026).
 */
import {
  dashboardSummarySchema,
  type DashboardSummary,
  type NextStep,
} from '@marketing-os/contracts';
import { monthPeriod } from '@marketing-os/ai';
import { getContext, readStoredBrainFields, zonedParts } from '@marketing-os/core';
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

    const active = { deletedAt: null, eraseRequestedAt: null } as const;
    const thisMonth = { gte: period.start, lt: period.end };
    const customerWhere = {
      ...active,
      leadStatus: 'customer',
      customerSince: thisMonth,
    } as const;
    const { year, month } = zonedParts(deps.now().getTime(), timezone);
    const [contacts, newLeads, customers, revenue, campaigns, spend] = await Promise.all([
      db.contact.count({ where: active }),
      db.contact.count({ where: { ...active, createdAt: thisMonth } }),
      db.contact.count({ where: customerWhere }),
      db.contact.aggregate({
        where: { ...customerWhere, customerValueCurrency: currency },
        _sum: { customerValueMinor: true },
      }),
      db.campaign.count(),
      db.adMetricsDaily.aggregate({
        where: {
          level: 'campaign',
          currency,
          date: {
            gte: new Date(Date.UTC(year, month - 1, 1)),
            lt: new Date(Date.UTC(year, month, 1)),
          },
        },
        _sum: { spendMinor: true },
      }),
    ]);
    const revenueMinor = Number(revenue._sum.customerValueMinor ?? 0n);
    const metaConnected =
      (await db.connectedAccount.count({
        where: { provider: 'meta', status: { in: ['active', 'expiring'] } },
      })) > 0;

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
        done: metaConnected,
        target: 'connected_accounts',
        permission: 'business.owner',
      }),
      step({
        id: 'import_contacts',
        kind: 'import_contacts',
        label: 'Import your contacts',
        done: contacts > 0,
        target: 'contacts_import',
        permission: 'drafts.write',
      }),
      step({
        id: 'create_first_campaign',
        kind: 'create_first_campaign',
        label: 'Create your first campaign',
        done: campaigns > 0,
        target: 'meta_campaign_new',
        permission: 'drafts.write',
      }),
    );

    const summary: DashboardSummary = {
      onboardingStatus: onboarding.status,
      hasActivity: contacts > 0 || campaigns > 0,
      timezone,
      periodStart: period.start.toISOString(),
      periodEnd: period.end.toISOString(),
      metrics: {
        contacts,
        newLeadsThisMonth: newLeads,
        customersThisMonth: customers,
        revenueThisMonth: { amountMinor: revenueMinor, currency },
        adSpendThisMonth: { amountMinor: Number(spend._sum.spendMinor ?? 0n), currency },
      },
      nextSteps: steps,
    };
    sendJson(res, dashboardSummarySchema, summary);
  };
}
