/** The Meta Ads dashboard and its Explain button (Week 3 day 21), against the mock API. */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai';
import { aiHandlers, getMockAi } from '@/mocks/ai';
import type { MockCampaign } from '@/mocks/campaign-publishing';
import { resetMockConnections } from '@/mocks/connections';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { getMockLeads } from '@/mocks/lead-forms';
import { metaDashboardHandlers } from '@/mocks/meta-dashboard';
import { addMockCampaign, setMockLimit } from '@/test/mock-campaign';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { DashboardPage } from './dashboard-page';

vi.setConfig({ testTimeout: 20_000 });
vi.mock('next/navigation', () => ({ usePathname: () => '/b/x/ads/dashboard' }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...aiHandlers, ...metaDashboardHandlers);
type Sent = { path: string; search: string; key: string | null; body: unknown };
let reads: Sent[] = [];
let explains: Sent[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    const { pathname, search } = new URL(request.url);
    const entry: Sent = {
      ...{ path: pathname, search },
      ...{ key: request.headers.get('Idempotency-Key'), body: null },
    };
    if (pathname.endsWith('/meta/dashboard')) reads.push(entry);
    if (!pathname.endsWith('/explain')) return;
    explains.push(entry);
    void request
      .clone()
      .json()
      .then((body: unknown) => {
        entry.body = body;
      });
  });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
const dayAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  businessId = businessOf(db, SUNRISE).id;
  reads = [];
  explains = [];
});
const setup = () => userEvent.setup({ delay: null });

/** Spent and leads in the last days, and in the 30 days before them. */
const numbers = (now: [number, number], then: [number, number] = [0, 0]) =>
  [
    { day: dayAgo(3), spentMinor: now[0], leads: now[1] },
    { day: dayAgo(40), spentMinor: then[0], leads: then[1] },
  ].map((day) => ({ ...day, impressions: day.spentMinor / 10, reach: 1_000, clicks: 50 }));
const add = (part: Partial<MockCampaign> = {}) =>
  addMockCampaign(db, businessId, {
    ...{ status: 'active', done: 6, activatedAt: '2026-12-01T05:00:00.000Z' },
    ...{ syncedAt: '2026-12-28T06:00:00.000Z', resultDays: numbers([100_000, 10], [80_000, 10]) },
    ...part,
  });
const DOLLARS: MockCampaign['adAccount'] = {
  ...{ externalId: '99', name: 'US ads', currency: 'USD', timezone: 'America/New_York' },
};
const open = () =>
  renderInBusiness(
    db,
    SUNRISE,
    <AiUsageProvider businessId={businessId} locale="en-IN">
      <DashboardPage />
    </AiUsageProvider>,
  );
const part = async (name: string | RegExp) => within(await screen.findByRole('region', { name }));
/** The box of one number. */
const tile = (area: Awaited<ReturnType<typeof part>>, label: string) => {
  const box = area.getByRole('group', { name: label });
  return { text: box.textContent, box: within(box) };
};
const refuse = (method: 'get' | 'post', path: string, status: number, message: string) => {
  const code = status === 409 ? 'CONFLICT' : 'SERVICE_UNAVAILABLE';
  server.use(
    http[method](path, () =>
      HttpResponse.json({ error: { code, message, requestId: 'r' } }, { status }),
    ),
  );
};

describe('the numbers', () => {
  it('come with what they were before, and what the change means', async () => {
    add();
    open();
    const results = await part('Results');
    const cost = tile(results, 'Cost per lead');
    expect(cost.text).toContain('₹100.00');
    expect(cost.text).toContain('₹80.00');
    // Dearer leads are bad news, however much it went up.
    expect(cost.box.getByText(/25% higher/).className).toContain('danger');
    expect(cost.text).toMatch(/worse/i);
    expect(tile(results, 'Leads').text).toContain('No change');
    expect(tile(results, 'Spent').box.getByText(/25% higher/).className).not.toMatch(
      /danger|success/,
    );
  });

  it('calls a lower cost per lead good news', async () => {
    add({ resultDays: numbers([50_000, 10], [100_000, 10]) });
    open();
    const cost = tile(await part('Results'), 'Cost per lead');
    expect(cost.box.getByText(/50% lower/).className).toContain('success');
    expect(cost.text).toMatch(/better/i);
  });

  it('call reach what it is: an average day', async () => {
    add();
    open();
    expect(tile(await part('Results'), 'Reach (daily average)').text).toContain('1,000');
    expect(screen.queryByText(/people reached/i)).toBeNull();
  });

  it('call the clicks what they are: link clicks', async () => {
    const user = setup();
    add();
    open();
    const results = await part('Results');
    expect(tile(results, 'Link clicks').text).toContain('50');
    expect(tile(results, 'Link CTR').text).toContain('0.5');
    const campaigns = within(results.getByRole('table', { name: /Campaigns/ }));
    expect(campaigns.getByRole('columnheader', { name: 'Link clicks' })).toBeTruthy();
    expect(campaigns.getByRole('columnheader', { name: 'Link CTR' })).toBeTruthy();
    await user.click(results.getByRole('button', { name: 'Show as table' }));
    const days = within(results.getByRole('table', { name: 'Numbers by day' }));
    expect(days.getByRole('columnheader', { name: 'Link clicks' })).toBeTruthy();
    // Nothing says "clicks" alone: that would be every click on the ad.
    expect(screen.queryByText(/^(Clicks|Click rate.*)$/)).toBeNull();
  });

  it('are a dash when there is nothing to divide by', async () => {
    add({ resultDays: numbers([100_000, 0]) });
    open();
    const cost = tile(await part('Results'), 'Cost per lead');
    expect(cost.text).toContain('—');
    expect(cost.text).not.toMatch(/₹0/);
  });

  it('say when they were read', async () => {
    add();
    open();
    expect(await screen.findByText(/Updated 28 Dec 2026/)).toBeTruthy();
  });

  it('are not shown as zeros before the first reading', async () => {
    add({ syncedAt: null, resultDays: [] });
    open();
    expect(await screen.findByText('No numbers yet')).toBeTruthy();
    expect(screen.queryByText('₹0.00')).toBeNull();
  });
});

describe('more than one currency', () => {
  const both = () => {
    add({ name: 'Rupees one' });
    add({ name: 'Rupees two' });
    add({
      name: 'Dollars',
      adAccount: DOLLARS,
      budget: { amountMinor: 1_000, currency: 'USD' },
      resultDays: numbers([7_000, 7]),
    });
  };

  it('has a part each, and adds nothing up between them', async () => {
    both();
    open();
    const rupees = await part('Results in INR');
    const dollars = await part('Results in USD');
    expect(tile(rupees, 'Spent').text).toContain('₹2,000.00');
    expect(tile(dollars, 'Spent').text).toContain('$70.00');
    expect(tile(rupees, 'Leads').text).toMatch(/^Leads20/);
    expect(tile(dollars, 'Leads').text).toMatch(/^Leads7/);
    expect(rupees.queryByRole('link', { name: 'Dollars' })).toBeNull();
    expect(dollars.getAllByRole('link', { name: 'Dollars' }).length).toBeGreaterThan(0);
  });

  it('tells Explain which one', async () => {
    const user = setup();
    both();
    open();
    const dollars = await part('Results in USD');
    await user.click(dollars.getByRole('button', { name: 'Explain Spent' }));
    await within(await screen.findByRole('dialog')).findByText(/Mock answer/);
    expect(explains[0]?.body).toMatchObject({ metric: 'spent', currency: 'USD' });
  });
});

describe('best and worst', () => {
  it('names both, each with a link', async () => {
    const cheap = add({ name: 'Cheap', resultDays: numbers([50_000, 10]) });
    add({ name: 'Dear', resultDays: numbers([90_000, 6]) });
    open();
    const box = within(await screen.findByRole('group', { name: 'Best and worst campaign' }));
    expect(box.getByRole('link', { name: 'Cheap' }).getAttribute('href')).toBe(
      `/b/${businessId}/ads/campaigns/${cheap.id}`,
    );
    expect(box.getByRole('link', { name: 'Dear' })).toBeTruthy();
  });

  it('says why nothing is named', async () => {
    add({ resultDays: numbers([50_000, 2]) });
    open();
    const box = within(await screen.findByRole('group', { name: 'Best and worst campaign' }));
    expect(box.getByText(/No campaign has 5 leads in this period yet/)).toBeTruthy();
    expect(box.queryByRole('link')).toBeNull();
  });

  it('names the only one, and says why there is no worst', async () => {
    add({ name: 'Only one' });
    open();
    const box = within(await screen.findByRole('group', { name: 'Best and worst campaign' }));
    expect(box.getByRole('link', { name: 'Only one' })).toBeTruthy();
    expect(box.getByText(/nothing to compare it with yet/)).toBeTruthy();
  });
});

describe('the campaigns', () => {
  it('show the pace and the warning of an ad that people saw too often', async () => {
    const inr = (amountMinor: number) => ({ amountMinor, currency: 'INR' });
    add({
      onDashboard: {
        pacing: {
          ...{ budget: inr(50_000), budgetType: 'daily', spent: inr(100_000) },
          ...{ expected: inr(200_000), percent: 50, pace: 'slow' },
        },
        frequencyLast7Days: 4.2,
        fatigue: {
          ...{ frequency: 4.2, ctr: 0.9, previousCtr: 1.2, ctrDropPercent: 25 },
          message: 'People have seen this ad 4.2 times each in the last 7 days.',
          nextStep: 'Try a new image or text, or show the ad to more people.',
        },
      },
    });
    open();
    const table = within(await screen.findByRole('table', { name: /Campaigns/ }));
    expect(table.getByText('Slower than planned')).toBeTruthy();
    expect(table.getByText(/₹1,000.00 of ₹2,000.00/)).toBeTruthy();
    expect(table.getByText(/seen this ad 4.2 times/)).toBeTruthy();
    expect(table.getByText(/Try a new image or text/)).toBeTruthy();
  });
});

describe('the month of the ad account', () => {
  const thisMonth = `${new Date().toISOString().slice(0, 7)}-01`;

  it('goes against the limit, and says that it counts everything', async () => {
    setMockLimit(db, businessId, 100_000);
    add({ resultDays: [{ day: thisMonth, spentMinor: 85_000, leads: 1 }] });
    open();
    const card = await part('This month');
    // The spent line only: on a month's last day the forecast is the same amount.
    expect(card.getByText(/₹850.00 spent of/)).toBeTruthy();
    expect(card.getByRole('meter').getAttribute('aria-valuenow')).toBe('85');
    expect(card.getByText(/also campaigns made in Ads Manager/)).toBeTruthy();
  });

  it('is loud when the limit is reached', async () => {
    setMockLimit(db, businessId, 80_000);
    add({ resultDays: [{ day: thisMonth, spentMinor: 85_000, leads: 1 }] });
    open();
    const card = await part('This month');
    expect(card.getByText(/monthly limit is reached/i)).toBeTruthy();
    expect(card.getByRole('link', { name: 'Open the monthly spend limit' })).toBeTruthy();
  });

  it('has no bar without a limit', async () => {
    add();
    open();
    const card = await part('This month');
    expect(card.getByText(/No monthly limit is set/)).toBeTruthy();
    expect(card.queryByRole('meter')).toBeNull();
  });
});

it('lists the newest leads, each with a link to it and without phone or email', async () => {
  add();
  const [lead] = getMockLeads(db, businessId);
  open();
  const leads = await part('Latest leads');
  const link = leads.getByRole('link', { name: lead?.contact?.name ?? 'none' });
  expect(link.getAttribute('href')).toBe(`/b/${businessId}/leads?leadId=${lead?.id ?? ''}`);
  expect(leads.queryByText(new RegExp(lead?.contact?.phone?.slice(1) ?? 'none'))).toBeNull();
});

describe('the days', () => {
  it('are the server’s until someone chooses, and then only when they make sense', async () => {
    const user = setup();
    add();
    open();
    const from = await screen.findByLabelText<HTMLInputElement>('From');
    await waitFor(() => {
      expect(from.value).toBe(dayAgo(29));
    });
    expect(reads[0]?.search).toBe('');
    const last = reads.length;
    await user.clear(from);
    expect(await screen.findByText('Choose both days.')).toBeTruthy();
    await user.type(from, '2099-01-01');
    expect(await screen.findByText(/not before the first one/)).toBeTruthy();
    expect(reads).toHaveLength(last);

    await user.clear(from);
    await user.type(from, dayAgo(6));
    await waitFor(() => {
      expect(reads.at(-1)?.search).toBe(`?from=${dayAgo(6)}&to=${dayAgo(0)}`);
    });
    await user.click(await screen.findByRole('button', { name: 'Show the last 30 days' }));
    await waitFor(() => {
      expect(from.value).toBe(dayAgo(29));
    });
  });

  it('have their year in the chart when they are of two years', async () => {
    const user = setup();
    add();
    open();
    await part('Results');
    const from = await screen.findByLabelText<HTMLInputElement>('From');
    await user.clear(from);
    await user.type(from, dayAgo(365));
    const results = await part('Results');
    const year = dayAgo(365).slice(0, 4);
    const chart = await results.findByRole('img', { name: new RegExp(`Spent by week.*${year}`) });
    expect(chart.getAttribute('aria-label')).toContain(dayAgo(0).slice(0, 4));
  });

  it('can all be read in a table', async () => {
    const user = setup();
    add();
    open();
    const results = await part('Results');
    await user.click(results.getByRole('button', { name: 'Show as table' }));
    const table = within(results.getByRole('table', { name: 'Numbers by day' }));
    expect(table.getAllByRole('row')).toHaveLength(31);
  });
});

describe('Explain', () => {
  it('asks nothing until it is pressed, and then once', async () => {
    const user = setup();
    add();
    open();
    const results = await part('Results');
    expect(explains).toHaveLength(0);
    await user.dblClick(results.getByRole('button', { name: 'Explain Cost per lead' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(/25 % higher than in the days before/)).toBeTruthy();
    expect(dialog.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'Compare your campaigns in the list.',
      'Look again when a week has passed.',
    ]);
    // Text to read: nothing to press but closing it.
    expect(dialog.queryByRole('link')).toBeNull();
    expect(dialog.getByText(/4 credits/)).toBeTruthy();
    expect(explains).toHaveLength(1);
    expect(explains[0]?.key).toBeTruthy();
    // One currency: none is named. The days are the ones on the screen.
    expect(explains[0]?.body).toEqual({
      metric: 'costPerLead',
      from: dayAgo(29),
      to: dayAgo(0),
    });
  });

  it('says that it is working', async () => {
    const user = setup();
    add();
    open();
    let answer: (response: Response) => void = () => undefined;
    server.use(
      http.post(
        '*/explain',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    const results = await part('Results');
    await user.click(results.getByRole('button', { name: 'Explain Leads' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('status').textContent).toMatch(/up to 20 seconds/);
    await waitFor(() => {
      expect(explains).toHaveLength(1);
    });
    answer(HttpResponse.error());
    expect(await dialog.findByRole('alert')).toBeTruthy();
  });

  it('says that a repeated answer was free', async () => {
    const user = setup();
    add();
    open();
    const results = await part('Results');
    for (const words of [/4 credits/, /No credits used/]) {
      await user.click(results.getByRole('button', { name: 'Explain Leads' }));
      expect(await within(await screen.findByRole('dialog')).findByText(words)).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Done' }));
    }
  });

  it.each([
    [409, 'There are no numbers in this period yet, so nothing to explain.'],
    [
      503,
      'AI gave no usable answer. Try again, or compare the numbers of your campaigns yourself.',
    ],
  ])('shows the server’s message for a %s, and the dashboard stays', async (status, message) => {
    const user = setup();
    add();
    open();
    refuse('post', '*/explain', status, message);
    const results = await part('Results');
    await user.click(results.getByRole('button', { name: 'Explain Leads' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect((await dialog.findByRole('alert')).textContent).toBe(message);
    expect(tile(results, 'Spent').text).toContain('₹1,000.00');
    server.resetHandlers();
    await user.click(dialog.getByRole('button', { name: 'Try again' }));
    expect(await dialog.findByText(/Mock answer/)).toBeTruthy();
    // Pressed again on purpose: a request of its own.
    expect(explains[1]?.key).not.toBe(explains[0]?.key);
  });

  it('says so when AI is paused', async () => {
    const user = setup();
    add();
    open();
    const results = await part('Results');
    getMockAi(db).paused = true;
    await user.click(results.getByRole('button', { name: 'Explain Leads' }));
    expect(
      await within(await screen.findByRole('dialog')).findByText(/compare the numbers/),
    ).toBeTruthy();
  });

  it('is not there for a Viewer, who sees every number', async () => {
    signInAs(db, 'meera@example.com');
    add();
    open();
    const results = await part('Results');
    expect(tile(results, 'Spent').text).toContain('₹1,000.00');
    expect(screen.queryByRole('button', { name: /Explain/ })).toBeNull();
  });

  it('is there for an Editor', async () => {
    signInAs(db, 'arjun@example.com');
    add();
    open();
    expect((await part('Results')).getAllByRole('button', { name: /^Explain/ })).toHaveLength(9);
  });
});

describe('when it cannot be read', () => {
  it.each([409, 503])('shows the server’s message for a %s, and tries again', async (status) => {
    const user = setup();
    add();
    const message = 'The numbers are being moved. Try again in a few minutes.';
    refuse('get', '*/meta/dashboard', status, message);
    open();
    expect(await screen.findByText(message)).toBeTruthy();
    server.resetHandlers();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await part('Results');
  });

  it('never shows the technical text of a gateway', async () => {
    server.use(http.get('*/meta/dashboard', () => new HttpResponse('Bad', { status: 503 })));
    open();
    expect(await screen.findByText(/temporarily unavailable/)).toBeTruthy();
  });
});
