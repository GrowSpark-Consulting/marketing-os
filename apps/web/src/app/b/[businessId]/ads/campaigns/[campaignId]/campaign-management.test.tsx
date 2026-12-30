/** A campaign that ran (Week 3 day 20): pause, resume, budget, its numbers and its paused start. */
import type { Campaign } from '@marketing-os/contracts';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMPAIGN_POLL_MS } from '@/components/ads/use-campaign';
import { getMockApprovals } from '@/mocks/approvals';
import {
  campaignPublishingHandlers,
  mockHold,
  setMockPublishing,
  type MockCampaign,
} from '@/mocks/campaign-publishing';
import { resetMockConnections } from '@/mocks/connections';
import { resetMockDb, uuidv7, type MockDb } from '@/mocks/db';
import { addMockCampaign, setMockLimit } from '@/test/mock-campaign';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { CampaignStatusPage } from './campaign-status-page';

vi.setConfig({ testTimeout: 20_000 });
vi.mock('next/navigation', () => ({ usePathname: () => '/b/x/ads/campaigns/y' }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...campaignPublishingHandlers);
type Sent = { method: string; path: string; key: string | null; search: string };
let sent: Sent[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    const { pathname, search } = new URL(request.url);
    sent.push({
      method: request.method,
      path: pathname.split('/').at(-1) ?? '',
      key: request.headers.get('Idempotency-Key'),
      search,
    });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
const LIVE = '2026-12-20T05:00:00.000Z';
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  businessId = businessOf(db, SUNRISE).id;
  sent = [];
});
const setup = () => userEvent.setup({ delay: null });
const add = (part: Partial<MockCampaign> = {}) =>
  addMockCampaign(db, businessId, { status: 'active', done: 6, activatedAt: LIVE, ...part });
const open = (id: string) => renderInBusiness(db, SUNRISE, <CampaignStatusPage campaignId={id} />);
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const noButton = (name: string | RegExp) => {
  expect(screen.queryByRole('button', { name })).toBeNull();
};
/** The details have a line with the same words. */
const badge = (label: string) => screen.queryByText(label, { selector: 'span' });
const dialog = () => screen.findByRole('dialog');
const writes = (path: string) =>
  sent.filter((request) => request.method !== 'GET' && request.path === path);
const refuse = (method: 'post' | 'put', path: string, reason: string, message: string) => {
  server.use(
    http[method](`*/${path}`, () =>
      HttpResponse.json(
        { error: { code: 'CONFLICT', message, details: { reason }, requestId: 'r' } },
        { status: 409 },
      ),
    ),
  );
};
/** Only the timers of the page run on the fake clock; the mock API answers in real time. */
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const facebookAnswers = async (row: MockCampaign) => {
  row.changeSince = 0;
  await pass(CAMPAIGN_POLL_MS);
};
const failed = (kind: 'pause' | 'resume' | 'budget'): NonNullable<Campaign['change']> => ({
  kind,
  status: 'failed',
  budget: null,
  message: 'Facebook did not answer.',
  nextStep: 'Check in Ads Manager that the campaign is off.',
});

describe('pause', () => {
  it('sends it at once, and says paused only when Facebook has said yes', async () => {
    fakeTimers();
    const user = setup();
    const row = add();
    open(row.id);
    await user.dblClick(await button('Pause'));
    expect(await screen.findByText('Being paused on Facebook.')).toBeTruthy();
    expect(writes('pause')).toHaveLength(1);
    expect(writes('pause')[0]?.key).toBeTruthy();
    // The badge still says what is true on Facebook.
    expect(badge('Switched on')).toBeTruthy();
    expect(badge('Paused')).toBeNull();
    noButton('Pause');

    await facebookAnswers(row);
    expect(await screen.findByText('Paused.')).toBeTruthy();
    expect(await button('Resume')).toBeTruthy();
    noButton('Pause');
  });

  it('is loud when it did not work: the campaign may still spend', async () => {
    open(add({ change: failed('pause') }).id);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/still/i);
    expect(within(alert).getByText('Facebook did not answer.')).toBeTruthy();
    expect(within(alert).getByText(/Check in Ads Manager/)).toBeTruthy();
    expect(await button('Pause')).toBeTruthy();
  });

  it('is possible while a new budget is on its way', async () => {
    const user = setup();
    const budget = { amountMinor: 55_000, currency: 'INR' };
    const row = add({
      change: { kind: 'budget', status: 'in_progress', budget, message: null, nextStep: null },
    });
    open(row.id);
    expect(await screen.findByText(/New budget: ₹550.00/)).toBeTruthy();
    noButton('Change the budget');
    await user.click(await button('Pause'));
    expect(await screen.findByText('Being paused on Facebook.')).toBeTruthy();
  });

  it('keeps the button and gives the reason when the request does not get through', async () => {
    const user = setup();
    open(add().id);
    server.use(http.post('*/pause', () => HttpResponse.error()));
    await user.click(await button('Pause'));
    expect(await screen.findByText(/Cannot reach Marketing OS/)).toBeTruthy();
    // The same press again is the same request.
    await user.click(await button('Pause'));
    await waitFor(() => {
      expect(writes('pause')).toHaveLength(2);
    });
    expect(writes('pause')[0]?.key).toBe(writes('pause')[1]?.key);
  });
});

describe('resume', () => {
  it('asks first, with the budget it spends again', async () => {
    fakeTimers();
    const user = setup();
    setMockLimit(db, businessId, 5_000_000);
    const row = add({ status: 'paused', pausedReason: 'person' });
    open(row.id);
    await user.click(await button('Resume'));
    expect(within(await dialog()).getByText(/spends money again: ₹500.00 a day/)).toBeTruthy();
    await user.click(await button('Keep it paused'));
    expect(writes('resume')).toHaveLength(0);

    await user.click(await button('Resume'));
    await user.click(within(await dialog()).getByRole('button', { name: 'Resume' }));
    expect(await screen.findByText('Checked again, then switched on.')).toBeTruthy();
    expect(badge('Paused')).toBeTruthy();
    expect(badge('Switched on')).toBeNull();
    expect(writes('resume')).toHaveLength(1);
    await facebookAnswers(row);
    await waitFor(() => {
      expect(badge('Switched on')).toBeTruthy();
    });
  });

  it('shows why the server refuses, with the way to the limit', async () => {
    const user = setup();
    open(add({ status: 'paused', pausedReason: 'monthly_limit' }).id);
    expect(await screen.findByText(/reached its monthly spend limit/)).toBeTruthy();
    const message = 'This would exceed your ₹10,000.00 monthly limit by ₹5,500.00.';
    refuse('post', 'resume', 'monthly_spend_limit_exceeded', message);
    await user.click(await button('Resume'));
    await user.click(within(await dialog()).getByRole('button', { name: 'Resume' }));
    const refused = await within(await dialog()).findByRole('alert');
    expect(refused.textContent).toContain(message);
    expect(within(refused).getByRole('link')).toBeTruthy();
  });

  it.each([
    ['person', 'Paused.'],
    ['ai', /the AI asked for it/],
    ['outside', 'Paused in Meta Ads Manager.'],
  ] as const)('says who paused it: %s', async (pausedReason, words) => {
    open(add({ status: 'paused', pausedReason }).id);
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('is not offered for a campaign that ended', async () => {
    open(add({ status: 'ended' }).id);
    expect(await screen.findByText('Ended.')).toBeTruthy();
    for (const name of ['Pause', 'Resume', 'Change the budget']) noButton(name);
  });
});

describe('the budget', () => {
  const change = async (user: ReturnType<typeof setup>, amount: string) => {
    const field = await screen.findByLabelText(/^New budget/);
    await user.clear(field);
    await user.type(field, `${amount}{Enter}`);
  };

  it('is checked before it is sent', async () => {
    const user = setup();
    open(add().id);
    await user.click(await button('Change the budget'));
    for (const [amount, words] of [
      ['0', 'Set a budget above zero.'],
      ['500', 'This is the budget it has now.'],
    ] as const) {
      await change(user, amount);
      expect(await screen.findByText(words)).toBeTruthy();
    }
    expect(writes('budget')).toHaveLength(0);
  });

  it('stays the old one until Facebook has the new one', async () => {
    fakeTimers();
    const user = setup();
    setMockLimit(db, businessId, 5_000_000);
    const row = add();
    open(row.id);
    await user.click(await button('Change the budget'));
    await change(user, '800');
    expect(await screen.findByText('The new budget is on its way to Facebook.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('₹500.00 a day')).toBeTruthy();
    await facebookAnswers(row);
    expect(await screen.findByText('₹800.00 a day')).toBeTruthy();
    expect(getMockApprovals(db).some(({ actionType }) => /campaign/.test(actionType))).toBe(false);
  });

  it('of an Editor waits for approval when the raise is large', async () => {
    const user = setup();
    setMockLimit(db, businessId, 5_000_000);
    signInAs(db, 'arjun@example.com');
    const row = add();
    open(row.id);
    await user.click(await button('Change the budget'));
    expect(
      screen.getByText('A large raise waits until an Owner or Admin approves it.'),
    ).toBeTruthy();
    await change(user, '900');
    const link = await screen.findByRole('link', { name: 'Open the approval' });
    expect(link.getAttribute('href')).toBe(
      `/b/${businessId}/approvals?approvalId=${row.pendingApproval?.id ?? 'none'}`,
    );
    expect(screen.getByText('₹500.00 a day')).toBeTruthy();
    noButton('Change the budget');
    expect(await button('Pause')).toBeTruthy();
  });

  it.each([
    ['budget_changed', 'The budget was changed meanwhile.'],
    ['change_in_progress', 'Another change of this campaign is under way. Wait a moment.'],
    ['change_pending', 'Another change of this campaign waits for approval.'],
  ])('shows a refusal in the server’s words, and reads again: %s', async (reason, message) => {
    const user = setup();
    open(add().id);
    refuse('put', 'budget', reason, message);
    await user.click(await button('Change the budget'));
    const before = sent.filter(({ method }) => method === 'GET').length;
    await change(user, '550');
    expect(await within(await dialog()).findByText(message)).toBeTruthy();
    expect(sent.filter(({ method }) => method === 'GET').length).toBeGreaterThan(before);
  });
});

it('shows a Viewer the campaign without a button that changes it', async () => {
  signInAs(db, 'meera@example.com');
  for (const status of ['active', 'paused'] as const) {
    open(add({ status }).id);
    await screen.findByRole('heading', { name: 'Results' });
    for (const name of ['Pause', 'Resume', 'Change the budget']) noButton(name);
    cleanup();
  }
});

it('says what was changed in Ads Manager', async () => {
  open(add({ outsideChange: { at: LIVE, fields: ['budget', 'name'] } }).id);
  expect(await screen.findByText('Changed outside Marketing OS')).toBeTruthy();
  expect(screen.getByText(/Changed in Meta Ads Manager \(.*budget.*name.*\)/)).toBeTruthy();
});

describe('the results', () => {
  const resultDays = [
    { day: '2026-12-21', spentMinor: 40_000, leads: 2 },
    { day: '2026-12-22', spentMinor: 60_000, leads: 0 },
  ];
  const whole = () => {
    const row = screen.getByRole('row', { name: /^Whole campaign/ });
    return within(row)
      .getAllByRole('cell')
      .slice(1, 4)
      .map(({ textContent }) => textContent);
  };

  it('never shows zero as a fact before the first numbers', async () => {
    open(add().id);
    expect(await screen.findByText(/No numbers yet/)).toBeTruthy();
    expect(screen.queryByText('₹0.00')).toBeNull();
  });

  it('counts the chosen days', async () => {
    const user = setup();
    open(add({ resultDays, syncedAt: '2026-12-22T06:00:00.000Z' }).id);
    expect(await screen.findByText(/Updated 22 Dec 2026/)).toBeTruthy();
    expect(whole()).toEqual(['₹1,000.00', '2', '₹500.00']);
    await user.type(screen.getByLabelText('Numbers from'), '2026-12-22');
    await waitFor(() => {
      expect(whole().slice(0, 2)).toEqual(['₹600.00', '0']);
    });
    // Nothing divided by zero leads.
    expect(whole()[2]).not.toMatch(/₹/);
    expect(sent.at(-1)?.search).toBe('?from=2026-12-22');

    const before = sent.length;
    await user.type(screen.getByLabelText('Numbers to'), '2026-12-20');
    expect(await screen.findByText('Choose a day after the first one.')).toBeTruthy();
    expect(sent.slice(before).some(({ search }) => search.includes('to='))).toBe(false);
    await user.click(await button('Show everything so far'));
    expect(whole()).toEqual(['₹1,000.00', '2', '₹500.00']);
  });

  it('are not there for a campaign that never ran', async () => {
    open(add({ status: 'failed', activatedAt: null, done: 2 }).id);
    await button('Retry');
    expect(screen.queryByRole('heading', { name: 'Results' })).toBeNull();
  });
});

describe('a start that was paused in Scheduled Tasks', () => {
  const waiting = (part: Partial<MockCampaign> = {}) =>
    add({
      status: 'scheduled',
      done: 5,
      activatedAt: null,
      startsAt: '2030-01-04T03:30:00.000Z',
      scheduledTaskId: uuidv7(),
      startPaused: true,
      ...part,
    });

  it('can go on from here', async () => {
    const user = setup();
    const row = waiting();
    open(row.id);
    expect(await screen.findByText(/This start is paused/)).toBeTruthy();
    await user.click(await button('Resume the start'));
    expect(await screen.findByText(/It starts by itself on its start date/)).toBeTruthy();
    expect(row.startPaused).toBe(false);
    await waitFor(() => {
      noButton('Resume the start');
    });
  });

  it('has no button for a Viewer', async () => {
    signInAs(db, 'meera@example.com');
    open(waiting().id);
    expect(await screen.findByText(/This start is paused/)).toBeTruthy();
    noButton('Resume the start');
  });

  it('is not let go on from there while the campaign is on hold: Resume lifts both', async () => {
    fakeTimers();
    const user = setup();
    setMockLimit(db, businessId, 5_000_000);
    setMockPublishing(db, true);
    const row = waiting({ hold: mockHold('pause_all') });
    open(row.id);
    expect(await screen.findByText(/This start is paused/)).toBeTruthy();
    noButton('Resume the start');
    await user.click(await button('Resume'));
    await user.click(within(await dialog()).getByRole('button', { name: 'Resume' }));
    await waitFor(() => {
      expect(row.status).toBe('publishing');
    });
    if (row.working) row.working.since = 0;
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText(/It starts by itself on its start date/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'On hold' })).toBeNull();
    expect(writes('resume').map(({ path }) => path)).toEqual(['resume']);
  });

  it('shows the refusal of a hold that came meanwhile, with a link to the campaign', async () => {
    const user = setup();
    const row = waiting();
    const message = 'This campaign is on hold. An Owner or Admin has to resume it.';
    refuse('post', 'resume', 'campaign_on_hold', message);
    open(row.id);
    await user.click(await button('Resume the start'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(
      within(alert).getByRole('link', { name: 'Open the campaign' }).getAttribute('href'),
    ).toBe(`/b/${businessId}/ads/campaigns/${row.id}`);
  });

  it('shows the hold itself once the server has it', async () => {
    const user = setup();
    const row = waiting();
    open(row.id);
    await button('Resume the start');
    row.hold = mockHold('pause_all');
    row.updatedAt = '2030-01-01T00:00:00.000Z';
    await user.click(await button('Resume the start'));
    expect(await screen.findByRole('heading', { name: 'On hold' })).toBeTruthy();
    expect(row.startPaused).toBe(true);
    noButton('Resume the start');
  });
});

describe('on hold', () => {
  const priya = { type: 'user', userId: uuidv7(), name: 'Priya Sharma' } as const;
  const held = (part: Partial<MockCampaign> = {}) =>
    add({ status: 'paused', hold: mockHold('pause_all', priya), ...part });
  const notice = async () => {
    const box = (await screen.findByRole('heading', { name: 'On hold' })).parentElement;
    if (box === null) throw new Error('The hold has no box');
    return box;
  };

  it('says why, when and who, in the server’s words', async () => {
    open(held({ hold: { ...mockHold('pause_all', priya), at: '2026-12-28T04:30:00.000Z' } }).id);
    const box = await notice();
    expect(within(box).getByText(/"Pause all campaigns" stopped it\./)).toBeTruthy();
    expect(box.textContent).toMatch(/28 Dec 2026/);
    expect(box.textContent).toMatch(/Priya Sharma/);
    // The campaign has no status for it.
    expect(badge('Paused')).toBeTruthy();
  });

  it('is shown on an active campaign too, which can be paused and resumed', async () => {
    open(held({ status: 'active' }).id);
    await notice();
    expect(badge('Switched on')).toBeTruthy();
    expect(screen.getByText(/On hold here, but it may be running on Facebook/)).toBeTruthy();
    expect(await button('Pause')).toBeTruthy();
    expect(await button('Resume')).toBeTruthy();
  });

  it.each(['active', 'paused', 'blocked', 'failed'] as const)(
    'has no Resume for an Editor, who reads who has to do it: %s',
    async (status) => {
      signInAs(db, 'arjun@example.com');
      open(held({ status, activatedAt: null }).id);
      const box = await notice();
      expect(box.textContent).toMatch(/An Owner or Admin has to resume/);
      for (const name of ['Resume', 'Retry']) noButton(name);
    },
  );

  it('leaves an Editor what stays possible, and Resume where nothing is on hold', async () => {
    signInAs(db, 'arjun@example.com');
    open(held().id);
    expect(await button('Change the budget')).toBeTruthy();
    cleanup();
    open(add({ status: 'paused' }).id);
    expect(await button('Resume')).toBeTruthy();
  });

  it('has no button for a Viewer', async () => {
    signInAs(db, 'meera@example.com');
    open(held().id);
    await notice();
    for (const name of ['Pause', 'Resume', 'Retry', 'Change the budget']) noButton(name);
  });

  it.each(['you@example.com', 'priya@example.com'])(
    'is lifted by an Owner or Admin, and only once it runs: %s',
    async (email) => {
      fakeTimers();
      const user = setup();
      signInAs(db, email);
      setMockLimit(db, businessId, 5_000_000);
      const row = held();
      open(row.id);
      await user.click(await button('Resume'));
      await user.click(within(await dialog()).getByRole('button', { name: 'Resume' }));
      expect(await screen.findByText('Checked again, then switched on.')).toBeTruthy();
      await notice();
      await facebookAnswers(row);
      await waitFor(() => {
        expect(badge('Switched on')).toBeTruthy();
      });
      expect(screen.queryByRole('heading', { name: 'On hold' })).toBeNull();
    },
  );

  it('is lifted on a campaign that was stopped while it was being made', async () => {
    const user = setup();
    setMockLimit(db, businessId, 5_000_000);
    const row = held({ status: 'blocked', activatedAt: null, done: 3 });
    open(row.id);
    await user.click(await button('Resume'));
    const asked = await dialog();
    // It never ran: nothing is switched on "again".
    expect(within(asked).getByRole('heading').textContent).not.toMatch(/again/);
    await user.click(within(asked).getByRole('button', { name: 'Resume' }));
    await waitFor(() => {
      expect(row.status).toBe('publishing');
    });
    expect(writes('retry')).toHaveLength(0);
  });

  it('of the monthly limit leads to the limit, and is refused until it is raised', async () => {
    const user = setup();
    setMockLimit(db, businessId, 100_000);
    const day = `${new Date().toISOString().slice(0, 7)}-01`;
    const row = held({
      hold: mockHold('monthly_limit'),
      pausedReason: 'monthly_limit',
      resultDays: [{ day, spentMinor: 100_000, leads: 1 }],
      syncedAt: new Date().toISOString(),
    });
    open(row.id);
    const box = await notice();
    expect(within(box).getByRole('link', { name: 'Open the monthly spend limit' })).toBeTruthy();
    await user.click(await button('Resume'));
    await user.click(within(await dialog()).getByRole('button', { name: 'Resume' }));
    const alert = await within(await dialog()).findByRole('alert');
    expect(alert.textContent).toContain(
      'This campaign is on hold. The ad account reached its monthly spend limit.',
    );
    expect(within(alert).getByRole('link', { name: 'Open the monthly spend limit' })).toBeTruthy();
    expect(row.status).toBe('paused');
  });
});
