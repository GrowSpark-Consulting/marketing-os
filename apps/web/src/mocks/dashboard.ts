/**
 * Mock handler for the dashboard summary (contracts shared/dashboard.ts; D18), the `dashboard`
 * group. Nothing has run yet in the mocks, so every metric is 0 in the business currency and
 * `hasActivity` is false. The next steps come from the onboarding and Brain mock state; their
 * labels are the mock's, the real ones are the API's.
 */
import {
  dashboardSummarySchema,
  onboardingQuestion,
  type DashboardSummary,
  type NextStep,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness } from './accounts';
import { fieldOf, getMockBrain, getMockBrainData } from './brain-state';
import { getMockDb, type MockBusiness, type MockDb } from './db';
import { getMockOnboarding, latestScan } from './onboarding';
import { handle, ok } from './respond';

const API = `${API_BASE_URL}/api/v1`;

/** Milliseconds `timeZone` is ahead of UTC at `at`. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return local - Math.floor(at / 1000) * 1000;
}

/** This calendar month in the business's timezone, as [start, end) in UTC. */
export function monthPeriod(now: number, timeZone: string): { start: string; end: string } {
  const local = new Date(now + zoneOffset(now, timeZone));
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const startLocal = Date.UTC(year, month, 1);
  const endLocal = Date.UTC(year, month + 1, 1);
  return {
    start: new Date(startLocal - zoneOffset(startLocal, timeZone)).toISOString(),
    end: new Date(endLocal - zoneOffset(endLocal, timeZone)).toISOString(),
  };
}

function nextSteps(db: MockDb, business: MockBusiness): NextStep[] {
  const onboarding = getMockOnboarding(db, business.id);
  const brain = getMockBrain(db, business.id);
  const steps: NextStep[] = [];
  const step = (fields: Omit<NextStep, 'description' | 'questionId'> & Partial<NextStep>) => {
    steps.push({ description: null, questionId: null, ...fields });
  };

  step({
    id: 'finish_onboarding',
    kind: 'finish_onboarding',
    label: 'Finish setting up your business',
    description: 'A few questions so Marketing OS knows your business.',
    done: onboarding.status === 'finished',
    target: 'onboarding',
    permission: 'drafts.write',
  });
  for (const questionId of onboarding.skipped) {
    const question = onboardingQuestion(questionId);
    step({
      id: `answer_question:${questionId}`,
      kind: 'answer_question',
      label: `Add your ${question.shortLabel.toLowerCase()}`,
      description: 'You skipped this in onboarding. Add it in your Business Brain.',
      done: fieldOf(brain, question.brainField).value !== null,
      target: 'brain',
      questionId,
      permission: 'drafts.write',
    });
  }
  const scan = latestScan(onboarding);
  if (scan?.state === 'completed') {
    step({
      id: 'confirm_scan',
      kind: 'confirm_scan',
      label: 'Check what we found on your website',
      description: 'Nothing is saved until you confirm.',
      done: scan.confirmedAt !== null,
      target: 'onboarding',
      permission: 'drafts.write',
    });
  }
  const pendingDrafts =
    Object.values(brain.draftLog).filter((entry) => entry.status === 'pending').length +
    getMockBrainData(db).items.filter(
      (item) => item.businessId === business.id && item.status === 'draft' && !item.deletedAt,
    ).length;
  if (pendingDrafts > 0) {
    step({
      id: 'review_brain_drafts',
      kind: 'review_brain_drafts',
      label: `Review ${String(pendingDrafts)} AI ${pendingDrafts === 1 ? 'draft' : 'drafts'} in your Business Brain`,
      done: false,
      target: 'brain',
      permission: 'drafts.write',
    });
  }
  step({
    id: 'connect_facebook',
    kind: 'connect_facebook',
    label: 'Connect Facebook',
    description: 'Needed to run Meta ads and read your Instagram posts.',
    done: false,
    target: 'connected_accounts',
    permission: 'business.owner',
  });
  step({
    id: 'import_contacts',
    kind: 'import_contacts',
    label: 'Import your contacts',
    description: 'Bring in your customer list from a CSV or Excel file.',
    done: false,
    target: 'contacts_import',
    permission: 'drafts.write',
  });
  step({
    id: 'create_first_campaign',
    kind: 'create_first_campaign',
    label: 'Create your first lead campaign',
    done: false,
    target: 'meta_campaign_new',
    permission: 'drafts.write',
  });
  return steps;
}

export function mockDashboardSummary(db: MockDb, business: MockBusiness): DashboardSummary {
  const period = monthPeriod(Date.now(), business.timezone);
  const zero = { amountMinor: 0, currency: business.currency };
  return dashboardSummarySchema.parse({
    onboardingStatus: getMockOnboarding(db, business.id).status,
    hasActivity: false,
    timezone: business.timezone,
    periodStart: period.start,
    periodEnd: period.end,
    metrics: {
      contacts: 0,
      newLeadsThisMonth: 0,
      customersThisMonth: 0,
      revenueThisMonth: zero,
      adSpendThisMonth: zero,
    },
    nextSteps: nextSteps(db, business),
  });
}

export const dashboardHandlers = [
  http.get(`${API}/businesses/:businessId/dashboard/summary`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business } = requireBusiness(db, auth, String(params.businessId));
      return ok(dashboardSummarySchema, mockDashboardSummary(db, business));
    }),
  ),
];
