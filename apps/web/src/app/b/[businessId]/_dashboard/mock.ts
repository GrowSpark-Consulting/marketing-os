/**
 * The dashboard of a small clinic, for tests and for working without the API. Its numbers are those of the API's own test
 * (apps/api main-dashboard.integration.test.ts), worked out by hand there. Not part of the app: nothing on a page imports it.
 */
import type {
  DashboardActions,
  DashboardExplanation,
  MainDashboard,
  Money,
} from '@marketing-os/contracts';
import { http, HttpResponse } from 'msw';

const NEXT_STEPS = {
  website:
    'Publish your website to see visitors, forms and what people search for. This part of Marketing OS is on its way.',
  messaging:
    'Connect WhatsApp or email to answer leads and see who replies. This part of Marketing OS is on its way.',
  social:
    'Plan posts for Facebook and Instagram to see who they reach. This part of Marketing OS is on its way.',
} as const;
export const CHECKUP = '01942f00-0000-7000-8000-0000000000a1';
export const TOURISTS = '01942f00-0000-7000-8000-0000000000a2';
const inr = (amountMinor: number): Money => ({ amountMinor, currency: 'INR' });
const usd = (amountMinor: number): Money => ({ amountMinor, currency: 'USD' });
const compared = <T>(value: T, previous: T, change: number | null) => ({ value, previous, change });
const day = (date: string) => ({ from: date, to: date });

export const clinicDashboard = (businessId: string): MainDashboard => ({
  period: { from: '2027-01-08', to: '2027-01-14' },
  previousPeriod: { from: '2027-01-01', to: '2027-01-07' },
  timezone: 'Asia/Kolkata',
  attribution: 'last',
  hasData: true,
  headline: {
    leads: compared(4, 2, 100),
    customers: compared(2, 1, 100),
    money: [
      {
        currency: 'INR',
        spend: compared(inr(36_000), inr(20_000), 80),
        costPerLead: compared(inr(7_200), inr(10_000), -28),
        revenue: compared(inr(200_000), inr(100_000), 100),
        costPerCustomer: compared<Money | null>(null, inr(20_000), null),
      },
    ],
  },
  funnel: [
    {
      ...{ step: 'reached', label: 'People reached', value: 2500, previous: 1000, change: 150 },
      ...{ ofPrevious: null, note: 'Counted once a day.' },
    },
    {
      ...{ step: 'engaged', label: 'Visited or engaged', value: 59, previous: 40, change: 47.5 },
      ...{ ofPrevious: 2.4, note: 'Clicks and visits.' },
    },
    {
      ...{ step: 'leads', label: 'Leads', value: 4, previous: 2, change: 100, ofPrevious: 6.8 },
      note: 'Enquiries from every channel.',
    },
    {
      ...{ step: 'replies', label: 'Contacted', value: 2, previous: 1, change: 100 },
      ...{ ofPrevious: 50, note: 'Leads your team marked as contacted.' },
    },
    {
      ...{ step: 'customers', label: 'Customers won', value: 2, previous: 1, change: 100 },
      ...{ ofPrevious: 100, note: 'Contacts marked as Customer.' },
    },
  ],
  leadFunnel: {
    bySource: [
      {
        ...{ source: 'meta_lead_ad', label: 'Facebook and Instagram ads', leads: 2, contacted: 2 },
        ...{ customers: 1, revenue: [usd(30_000)], contactedRate: 100, customerRate: 50 },
      },
      {
        ...{ source: 'website_form', label: 'Website form', leads: 1, contacted: 0, customers: 1 },
        ...{ revenue: [inr(200_000)], contactedRate: 0, customerRate: 100 },
      },
      {
        ...{ source: 'manual', label: 'Added by hand', leads: 1, contacted: 0, customers: 0 },
        ...{ revenue: [], contactedRate: 0, customerRate: 0 },
      },
    ],
    byCampaign: [
      {
        ...{ campaignId: CHECKUP, name: 'Check-up', leads: 1, contacted: 1, customers: 0 },
        ...{ revenue: [], contactedRate: 100, customerRate: 0, spend: inr(36_000) },
      },
    ],
    moreCampaigns: 0,
  },
  leadsOverTime: {
    unit: 'day',
    buckets: ['08', '09', '10', '11', '12', '13', '14'].map((d) => day(`2027-01-${d}`)),
    series: [
      {
        ...{ key: 'meta_lead_ad', kind: 'source', label: 'Facebook and Instagram ads' },
        values: [1, 0, 1, 0, 0, 0, 0],
      },
      {
        ...{ key: 'website_form', kind: 'source', label: 'Website form' },
        values: [0, 0, 1, 0, 0, 0, 0],
      },
      {
        ...{ key: 'manual', kind: 'source', label: 'Added by hand' },
        values: [0, 0, 0, 0, 0, 1, 0],
      },
      {
        ...{ key: `campaign:${CHECKUP}`, kind: 'campaign', label: 'Check-up' },
        values: [1, 0, 0, 0, 0, 0, 0],
      },
    ],
  },
  metaAds: {
    status: 'ready',
    link: `/b/${businessId}/ads/dashboard`,
    syncedAt: '2027-01-14T12:00:00.000Z',
    currencies: [
      {
        currency: 'INR',
        spend: compared(inr(36_000), inr(20_000), 80),
        leads: compared(5, 2, 150),
        costPerLead: compared(inr(7_200), inr(10_000), -28),
        best: { campaignId: CHECKUP, name: 'Check-up', leads: 5, costPerLead: inr(7_200) },
        worst: null,
      },
    ],
    budgets: [
      { adAccountName: 'Ads INR', spent: inr(56_000), limit: inr(100_000), percentUsed: 56 },
    ],
  },
  modules: (['website', 'messaging', 'social'] as const).map((module) => ({
    module,
    status: 'not_set_up',
    nextStep: NEXT_STEPS[module],
    link: null,
    metrics: [],
  })),
});

/** The same clinic, also paid in dollars. */
export function twoCurrencies(businessId: string): MainDashboard {
  const view = clinicDashboard(businessId);
  view.headline.money.push({
    currency: 'USD',
    spend: compared(usd(5_000), usd(0), null),
    costPerLead: compared<Money | null>(usd(2_500), null, null),
    revenue: compared(usd(30_000), usd(0), null),
    costPerCustomer: compared<Money | null>(usd(5_000), null, null),
  });
  return view;
}

/** Nothing has happened yet. */
export function newDashboard(businessId: string): MainDashboard {
  const view = clinicDashboard(businessId);
  const none = compared(0, 0, null);
  return {
    ...view,
    hasData: false,
    headline: {
      leads: none,
      customers: none,
      money: [
        {
          currency: 'INR',
          spend: compared(inr(0), inr(0), null),
          costPerLead: compared(null, null, null),
          revenue: compared(inr(0), inr(0), null),
          costPerCustomer: compared(null, null, null),
        },
      ],
    },
    leadFunnel: { bySource: [], byCampaign: [], moreCampaigns: 0 },
    leadsOverTime: { ...view.leadsOverTime, series: [] },
    metaAds: {
      status: 'not_connected',
      link: `/b/${businessId}/settings/connections`,
      syncedAt: null,
      currencies: [],
      budgets: [],
    },
  };
}

export const quietActions: DashboardActions = {
  nextSteps: [],
  approvals: { pending: 0, items: [] },
  alerts: [],
  activity: [],
  ai: { creditsUsed: 0, allowanceCredits: 10_000, percentUsed: 0, level: 'ok', paused: false },
};

export const busyActions = (businessId: string): DashboardActions => ({
  nextSteps: [
    {
      kind: 'leads_waiting',
      title: '3 leads are still New after more than 24 hours',
      detail: 'Call or message them today.',
      link: `/b/${businessId}/contacts?leadStatus=new`,
      linkLabel: 'See new leads',
      permission: 'drafts.write',
    },
    {
      kind: 'no_monthly_limit',
      title: 'Set a monthly limit for your ads',
      detail: '“Ads INR” can spend without a limit.',
      link: `/b/${businessId}/settings/connections`,
      linkLabel: 'Set a limit',
      permission: 'business.settings',
    },
  ],
  approvals: {
    pending: 7,
    items: [
      {
        id: '01942f00-0000-7000-8000-0000000000b1',
        title: 'Send “Pongal offer” to 120 people',
        expiresAt: '2027-01-17T12:00:00.000Z',
        link: `/b/${businessId}/approvals?approvalId=01942f00-0000-7000-8000-0000000000b1`,
      },
    ],
  },
  alerts: [
    {
      id: '01942f00-0000-7000-8000-0000000000c1',
      type: 'lead.new',
      title: 'New lead from Facebook',
      body: 'Form: Free check-up',
      link: `/b/${businessId}/contacts/01942f00-0000-7000-8000-0000000000d1`,
      entity: null,
      readAt: null,
      createdAt: '2027-01-14T10:00:00.000Z',
    },
  ],
  activity: [
    {
      id: '01942f00-0000-7000-8000-0000000000e1',
      actor: { type: 'system', userId: null, name: null },
      action: 'contact.lead_reply_sent',
      entity: null,
      reason: null,
      metadata: {},
      requestId: 'r1',
      createdAt: '2027-01-14T10:01:00.000Z',
    },
  ],
  ai: {
    creditsUsed: 1_250,
    allowanceCredits: 10_000,
    percentUsed: 12.5,
    level: 'ok',
    paused: false,
  },
});

export const explanation: DashboardExplanation = {
  metric: 'leads',
  period: { from: '2027-01-08', to: '2027-01-14' },
  previousPeriod: { from: '2027-01-01', to: '2027-01-07' },
  currency: 'INR',
  attribution: 'last',
  explanation: 'You had 4 leads, up from 2.',
  nextSteps: ['Call the lead you added by hand.'],
  explainedAt: '2027-01-14T12:00:00.000Z',
  cached: false,
  credits: 10,
};

type Answer<T> = (businessId: string) => T;
/** `dashboard` and `actions` answer for every business; a new one unless told otherwise. */
export const mainDashboardHandlers = ({
  dashboard = newDashboard,
  actions = () => quietActions,
}: { dashboard?: Answer<MainDashboard>; actions?: Answer<DashboardActions> } = {}) => [
  http.get<{ businessId: string }>('*/businesses/:businessId/dashboard', ({ params }) =>
    HttpResponse.json(dashboard(params.businessId)),
  ),
  http.get<{ businessId: string }>('*/businesses/:businessId/dashboard/actions', ({ params }) =>
    HttpResponse.json(actions(params.businessId)),
  ),
  http.post('*/businesses/:businessId/dashboard/explain', () => HttpResponse.json(explanation)),
];
