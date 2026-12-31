/** The main dashboard screen (Week 8, D46) against a fixture with the numbers of the API's own test. */
import {
  dashboardActionsSchema,
  mainDashboardSchema,
  type DashboardActions,
  type MainDashboard,
} from '@marketing-os/contracts';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai/ai-usage-context';
import { accountHandlers } from '@/mocks/accounts';
import { aiHandlers } from '@/mocks/ai';
import { brainHandlers } from '@/mocks/brain';
import { dashboardHandlers } from '@/mocks/dashboard';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { onboardingHandlers } from '@/mocks/onboarding';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { BusinessHome } from '../business-home';
import {
  CHECKUP,
  busyActions,
  clinicDashboard,
  mainDashboardHandlers,
  newDashboard,
  quietActions,
  twoCurrencies,
} from './mock';
import { activityText, daysProblem, lastDays } from './model';

vi.setConfig({ testTimeout: 20_000 });
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ getToken, isSignedIn: true }) }));

const server = setupServer(
  ...accountHandlers,
  ...aiHandlers,
  ...brainHandlers,
  ...onboardingHandlers,
  ...dashboardHandlers,
);
/** What was asked for: the query of each read, the body of each Explain. */
let reads: Record<string, string>[] = [];
let explains: unknown[] = [];
beforeAll(() => {
  server.listen();
  server.events.on('request:start', ({ request }) => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname.endsWith('/dashboard')) reads.push(Object.fromEntries(searchParams));
    if (pathname.endsWith('/explain')) {
      void request
        .clone()
        .json()
        .then((body: unknown) => explains.push(body));
    }
  });
});
afterAll(() => {
  server.close();
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
  reads = [];
  explains = [];
});

const CLINIC = 'Sunrise Dental'; // Owner, onboarding finished
const VIEWED = 'Metro Fitness'; // Viewer
function open(
  name = CLINIC,
  dashboard: (id: string) => MainDashboard = clinicDashboard,
  actions: (id: string) => DashboardActions = busyActions,
) {
  server.use(...mainDashboardHandlers({ dashboard, actions }));
  const { id, locale } = businessOf(db, name);
  renderInBusiness(
    db,
    name,
    <AiUsageProvider businessId={id} locale={locale}>
      <BusinessHome />
    </AiUsageProvider>,
  );
  return id;
}
const part = async (name: string) => within(await screen.findByRole('region', { name }));
type Area = Awaited<ReturnType<typeof part>>;
const text = (area: Area, name: string, role = 'group') =>
  area.getByRole(role, { name }).textContent;
const cells = (table: Area, row: RegExp) =>
  within(table.getByRole('row', { name: row }))
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('the fixture', () => {
  it('is what the API may send', () => {
    for (const view of [clinicDashboard, twoCurrencies, newDashboard]) {
      expect(() => mainDashboardSchema.parse(view('x'))).not.toThrow();
    }
    expect(() => dashboardActionsSchema.parse(busyActions('x'))).not.toThrow();
  });
});

describe('the numbers', () => {
  it('shows the headline with the period before and what the change means', async () => {
    open();
    const results = await part('Results');
    expect(results.getAllByRole('group').map((tile) => tile.getAttribute('aria-label'))).toEqual([
      'Total spend',
      'Leads',
      'Cost per lead',
      'Customers won',
      'Revenue',
      'Cost per customer',
    ]);
    expect(text(results, 'Total spend')).toMatch(/₹360\.00.*80% higher · ₹200\.00 before/);
    expect(text(results, 'Leads')).toMatch(/4.*100% higher \(better\) · 2 before/);
    // A lower cost is good news.
    expect(text(results, 'Cost per lead')).toMatch(
      /₹72\.00.*28% lower \(better\) · ₹100\.00 before/,
    );
    expect(text(results, 'Revenue')).toMatch(/₹2,000\.00.*100% higher \(better\)/);
    // Not zero: nobody to divide by.
    expect(text(results, 'Cost per customer')).toMatch(/—₹200\.00 before/);
    expect(
      screen.getByText('8 Jan 2027 to 14 Jan 2027, compared with 1 Jan 2027 to 7 Jan 2027'),
    ).toBeTruthy();
  });

  it('keeps currencies apart', async () => {
    open(CLINIC, twoCurrencies);
    const results = await part('Results');
    expect(results.getByRole('heading', { name: 'Money in INR' })).toBeTruthy();
    expect(results.getByRole('heading', { name: 'Money in USD' })).toBeTruthy();
    const [rupees, dollars] = results.getAllByRole('group', { name: 'Revenue' });
    expect(rupees?.textContent).toContain('₹2,000.00');
    expect(dollars?.textContent).toContain('$300.00');
    expect(results.getByText(/Nothing is converted/)).toBeTruthy();
  });

  it('shows the funnel, the leads by source and campaign, and Meta Ads', async () => {
    const id = open();
    const funnel = await part('From seen to customer');
    const steps = funnel.getAllByRole('listitem').map((step) => step.textContent);
    expect(steps).toHaveLength(5);
    expect(steps[1]).toMatch(/Visited or engaged59.*2\.4% of the step before.*47\.5% higher/);
    expect(steps[3]).toMatch(/Contacted2.*50% of the step before/);

    const table = await part('By source');
    expect(cells(table, /Facebook/)).toEqual([
      'Facebook and Instagram ads',
      '2',
      '2 (100%)',
      '1 (50%)',
      '$300.00',
    ]);
    const campaigns = await part('By campaign');
    expect(cells(campaigns, /Check-up/)).toEqual([
      'Check-up',
      '1',
      '1 (100%)',
      '0 (0%)',
      '—',
      '₹360.00',
    ]);
    expect(campaigns.getByRole('link', { name: 'Check-up' }).getAttribute('href')).toBe(
      `/b/${id}/ads/campaigns/${CHECKUP}`,
    );

    const meta = await part('Meta Ads');
    expect(meta.getByText('Leads, as Facebook counts them')).toBeTruthy();
    const budget = meta.getByRole('meter');
    expect(budget.getAttribute('aria-valuenow')).toBe('56');
    expect(meta.getByText(/₹560\.00 spent of ₹1,000\.00 \(56%\)/)).toBeTruthy();
    expect((await part('Website & Blog')).getByText('Not set up yet')).toBeTruthy();
  });

  it('draws the leads over time, by source or by campaign, and as a table', async () => {
    const user = userEvent.setup();
    open();
    const chart = await part('Leads by day');
    expect(chart.getAllByRole('img').map((one) => one.getAttribute('aria-label'))).toEqual([
      'Facebook and Instagram ads: 2 leads, by day. Most: 1, 8 Jan 2027.',
      'Website form: 1 lead, by day. Most: 1, 10 Jan 2027.',
      'Added by hand: 1 lead, by day. Most: 1, 13 Jan 2027.',
    ]);
    await user.click(chart.getByRole('radio', { name: 'By campaign' }));
    expect(chart.getAllByRole('img')).toHaveLength(1);
    await user.click(chart.getByRole('radio', { name: 'By source' }));
    await user.click(chart.getByRole('button', { name: 'Show as table' }));
    expect(cells(chart, /10 Jan 2027/)).toEqual(['10 Jan 2027', '1', '1', '0']);
  });
});

describe('what to show', () => {
  it('asks again for another period or attribution, and not for days that make no sense', async () => {
    const user = userEvent.setup();
    open();
    await part('Results');
    expect(reads).toEqual([{ attribution: 'last' }]);

    await user.selectOptions(screen.getByLabelText('Period'), 'Last 7 days');
    await part('Results');
    const week = reads.at(-1) ?? {};
    expect((Date.parse(week.to ?? '') - Date.parse(week.from ?? '')) / 86_400_000).toBe(6);

    await user.selectOptions(screen.getByLabelText('A customer counts for'), 'first');
    await waitFor(() => {
      expect(reads.at(-1)).toEqual({ ...week, attribution: 'first' });
    });
    await part('Results');

    await user.selectOptions(screen.getByLabelText('Period'), 'Choose days');
    const asked = reads.length;
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2027-02-01');
    expect(screen.getByText('Choose a last day that is not before the first one.')).toBeTruthy();
    expect(reads.slice(asked).every((query) => (query.from ?? '') <= (query.to ?? ''))).toBe(true);
  });

  it('knows today where the business is, and what the server refuses', () => {
    // 01:30 on the 15th in India; still the 14th in New York.
    const now = new Date('2027-01-14T20:00:00.000Z');
    expect(lastDays(7, 'Asia/Kolkata', now)).toEqual({ from: '2027-01-09', to: '2027-01-15' });
    expect(lastDays(7, 'America/New_York', now)).toEqual({ from: '2027-01-08', to: '2027-01-14' });
    expect(daysProblem({ from: '2026-01-14', to: '2027-01-14' })).toBeNull();
    expect(daysProblem({ from: '2026-01-13', to: '2027-01-14' })).toBe('Choose at most 366 days.');
    expect(daysProblem({ from: '', to: '2027-01-14' })).toBe('Choose both days.');
  });
});

describe('explain', () => {
  it('asks only on a click, for this number, period and currency', async () => {
    const user = userEvent.setup();
    open();
    const results = await part('Results');
    expect(explains).toEqual([]);
    await user.click(results.getByRole('button', { name: 'Explain Cost per lead in INR' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('You had 4 leads, up from 2.')).toBeTruthy();
    expect(dialog.getByText('Call the lead you added by hand.')).toBeTruthy();
    expect(dialog.getByText(/10 credits used/)).toBeTruthy();
    expect(explains).toEqual([
      {
        metric: 'costPerLead',
        from: '2027-01-08',
        to: '2027-01-14',
        attribution: 'last',
        currency: 'INR',
      },
    ]);
    await user.click(dialog.getByRole('button', { name: 'Done' }));
    const funnel = await part('From seen to customer');
    await user.click(funnel.getByRole('button', { name: 'Explain Contacted' }));
    await waitFor(() => {
      expect(explains.at(-1)).toMatchObject({ metric: 'replies' });
    });
  });

  it('says what went wrong and lets the member try again', async () => {
    const user = userEvent.setup();
    open();
    const results = await part('Results');
    server.use(
      http.post('*/dashboard/explain', () =>
        HttpResponse.json(
          { error: { code: 'SERVICE_UNAVAILABLE', message: 'AI is paused.', requestId: 'r' } },
          { status: 503 },
        ),
      ),
    );
    await user.click(results.getByRole('button', { name: 'Explain Leads' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((await dialog.findByRole('alert')).textContent).toContain('AI is paused');
    expect(dialog.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('what to do', () => {
  it('links the steps, approvals and alerts', async () => {
    const id = open();
    const steps = await part('What to do next');
    expect(steps.getByRole('link', { name: 'See new leads' }).getAttribute('href')).toBe(
      `/b/${id}/contacts?leadStatus=new`,
    );
    const approvals = await part('Waiting for approval');
    expect(approvals.getByRole('link', { name: /Pongal offer/ })).toBeTruthy();
    expect(approvals.getByRole('link', { name: 'See all 7' }).getAttribute('href')).toBe(
      `/b/${id}/approvals`,
    );
    expect((await part('New alerts')).getByText('Form: Free check-up')).toBeTruthy();
    expect((await part('Latest activity')).getByText('Contact: lead reply sent')).toBeTruthy();
    expect(
      (await part('AI credits')).getByText(/1,250 of 10,000 used this month \(12%\)/),
    ).toBeTruthy();
  });

  it('a Viewer sees all of it, without Explain and without links to what they may not do', async () => {
    open(VIEWED);
    const results = await part('Results');
    expect(results.queryByRole('button', { name: /Explain/ })).toBeNull();
    const steps = await part('What to do next');
    expect(steps.getByText('3 leads are still New after more than 24 hours')).toBeTruthy();
    expect(steps.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button', { name: /Explain/ })).toBeNull();
  });

  it('writes an action it has never heard of in plain words', () => {
    expect(activityText('campaign.budget_changed')).toBe('Campaign: budget changed');
  });
});

describe('without numbers', () => {
  it('guides a new business through its setup instead of showing zeros', async () => {
    open(CLINIC, newDashboard, () => quietActions);
    expect(await screen.findByText(/Welcome, Sunrise Dental/)).toBeTruthy();
    expect(screen.getByText('Nothing to report yet')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Results' })?.textContent ?? '').not.toContain(
      '₹0',
    );
    expect(screen.queryByRole('region', { name: 'What to do next' })).toBeNull();
  });

  it('says that the numbers did not load, and loads them on Try again', async () => {
    const user = userEvent.setup();
    server.use(...mainDashboardHandlers({ dashboard: clinicDashboard }));
    server.use(
      http.get(
        '*/businesses/:id/dashboard',
        () =>
          HttpResponse.json(
            { error: { code: 'SERVICE_UNAVAILABLE', message: 'down', requestId: 'r' } },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    const { id, locale } = businessOf(db, CLINIC);
    renderInBusiness(
      db,
      CLINIC,
      <AiUsageProvider businessId={id} locale={locale}>
        <BusinessHome />
      </AiUsageProvider>,
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    // The setup steps are still there.
    expect(screen.getByText(/Welcome, Sunrise Dental/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Results' })).toBeTruthy();
  });
});
