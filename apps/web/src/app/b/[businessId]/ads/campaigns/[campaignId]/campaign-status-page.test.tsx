/** The status of a submitted campaign (Week 3 day 19): every status, polling, actions, payment. */
import { CAMPAIGN_STATUSES, type Campaign, type CampaignStatus } from '@marketing-os/contracts';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMPAIGN_POLL_MS } from '@/components/ads/use-campaign';
import { getMockApprovals } from '@/mocks/approvals';
import {
  campaignPublishingHandlers,
  getMockCampaigns,
  setMockPublishing,
  toMockCampaign,
  type MockCampaign,
} from '@/mocks/campaign-publishing';
import { getMockMetaAssets, resetMockConnections, setMockMetaAssets } from '@/mocks/connections';
import { resetMockDb, uuidv7, type MockDb } from '@/mocks/db';
import { addMockCampaign } from '@/test/mock-campaign';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { CampaignStatusPage } from './campaign-status-page';

vi.setConfig({ testTimeout: 20_000 });
vi.mock('next/navigation', () => ({ usePathname: () => '/b/x/ads/campaigns/y' }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...campaignPublishingHandlers);
type Sent = { method: string; path: string; key: string | null };
let sent: Sent[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    sent.push({
      method: request.method,
      path: new URL(request.url).pathname.split('/').at(-1) ?? '',
      key: request.headers.get('Idempotency-Key'),
    });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  businessId = businessOf(db, SUNRISE).id;
  sent = [];
});
const setup = () => userEvent.setup({ delay: null });
const add = (part: Partial<MockCampaign> = {}) => addMockCampaign(db, businessId, part);
const open = (id: string) => renderInBusiness(db, SUNRISE, <CampaignStatusPage campaignId={id} />);
const reads = () => sent.filter(({ method }) => method === 'GET').length;
const posts = (path: string) =>
  sent.filter((request) => request.method === 'POST' && request.path === path);
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const linkTo = async (name: string) =>
  (await screen.findByRole('link', { name })).getAttribute('href');
const problem = (part: Partial<NonNullable<Campaign['problem']>> = {}) => ({
  step: 'ad_set' as const,
  code: 'meta_refused' as const,
  message: 'Facebook refused this step.',
  nextStep: 'Retry once.',
  ...part,
});
const NO_PAYMENT = problem({
  step: 'activate',
  code: 'no_payment_method',
  message: 'The ad account has no payment method on Facebook.',
  nextStep: 'Add a payment method on Facebook, then check again.',
});
/** Whatever the mock would say: the server's answer decides what is on screen. */
function answer(row: MockCampaign, part: Partial<Campaign>): void {
  server.use(
    http.get('*/campaigns/:id', () => HttpResponse.json({ ...toMockCampaign(db, row), ...part })),
  );
}
function refuse(path: string, reason: string, message: string, extra: object = {}): void {
  server.use(
    http.post(`*/${path}`, () =>
      HttpResponse.json(
        {
          error: { code: 'CONFLICT', message, details: { reason, ...extra }, requestId: 'r' },
        },
        { status: 409 },
      ),
    ),
  );
}
function setPaymentMethod(there: boolean): void {
  const all = getMockMetaAssets(businessId);
  setMockMetaAssets(businessId, {
    ...all,
    assets: all.assets.map((asset) =>
      asset.kind === 'ad_account' ? { ...asset, hasPaymentMethod: there } : asset,
    ),
  });
}
const adAccountId = () => {
  const account = getMockMetaAssets(businessId).assets.find(({ kind }) => kind === 'ad_account');
  if (account === undefined) throw new Error('No ad account');
  return account.externalId;
};
/** Only the timers of the page run on the fake clock; the mock API answers in real time. */
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('every status', () => {
  const NONE = { retry: false, deleteCreated: false, recheckPayment: false };

  it.each(CAMPAIGN_STATUSES)(
    '%s: shows the server’s words, and only its actions',
    async (status) => {
      const row = add({ status });
      const statusText = `The server says: ${status}.`;
      answer(row, { statusText, actions: NONE, inProgress: false, problem: problem() });
      open(row.id);
      expect(await screen.findByRole('heading', { name: statusText })).toBeTruthy();
      expect(screen.getByText('Facebook refused this step.')).toBeTruthy();
      expect(screen.getByText('Retry once.')).toBeTruthy();
      for (const name of [/^Retry/, /^Delete/, 'Check again', 'Add a payment method']) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
      cleanup();

      answer(row, {
        statusText,
        inProgress: false,
        actions: { retry: true, deleteCreated: true, recheckPayment: true },
      });
      open(row.id);
      for (const name of [/^Retry/, /^Delete/, 'Check again', 'Add a payment method']) {
        expect(await button(name)).toBeTruthy();
      }
    },
  );

  it('shows what was submitted', async () => {
    const row = add({
      startsAt: '2027-01-04T03:30:00.000Z',
      endsAt: '2027-01-31T14:30:00.000Z',
      reason: 'For the January offer.',
      destinationUrl: 'https://clinic-site.in/offer?utm_source=facebook',
    });
    open(row.id);
    expect(await screen.findByRole('heading', { level: 1, name: row.name })).toBeTruthy();
    for (const text of ['₹500.00 a day', /^4 Jan 2027.*9:00/, /^31 Jan 2027.*8:00/]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getByText('For the January offer.')).toBeTruthy();
    // Text, not a link: the address came from the campaign.
    expect(screen.getByText(/utm_source=facebook/).closest('a')).toBeNull();
    expect(await linkTo('See what was submitted')).toBe(`/b/${businessId}/ads/${row.draftId}`);
  });

  it('waiting_for_approval leads to the approval', async () => {
    const approvalId = uuidv7();
    const row = add({ status: 'waiting_for_approval', approvalId, approvedAt: null });
    getMockApprovals(db).push({
      id: approvalId,
      businessId,
      actionType: 'meta.campaign.publish',
      status: 'pending',
      title: 'Publish campaign',
      summary: 'Publish this campaign.',
      details: [],
      requestedBy: row.requestedBy,
      reason: null,
      createdAt: row.createdAt,
      expiresAt: '2030-01-01T00:00:00.000Z',
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      jobId: null,
    });
    open(row.id);
    expect(await linkTo('Open the approval')).toBe(
      `/b/${businessId}/approvals?approvalId=${approvalId}`,
    );
    expect(screen.getByText(/An Owner or Admin decides/)).toBeTruthy();
    expect(screen.getByText('Waiting for a decision')).toBeTruthy();
  });

  it.each(['not_approved', 'deleted'] as const)('%s leads back to the draft', async (status) => {
    const row = add({ status });
    open(row.id);
    expect(await linkTo('Open the draft')).toBe(`/b/${businessId}/ads/${row.draftId}`);
    expect(screen.queryByRole('list', { name: 'Publishing steps' })).toBeNull();
  });

  it('publishing_off never says that something is on Facebook', async () => {
    const user = setup();
    const row = add({
      problem: problem({ step: 'images', code: 'publishing_switched_off', message: 'Off.' }),
    });
    open(row.id);
    expect(await screen.findByText(/do not go to Facebook at the moment/)).toBeTruthy();
    expect(screen.queryByText('Campaign ID on Facebook')).toBeNull();
    await user.click(await button('Delete campaign'));
    expect(screen.getByText(/Nothing was created on Facebook. Your draft stays/)).toBeTruthy();
  });

  it('failed shows the step it stopped at', async () => {
    const row = add({ status: 'failed', done: 2, problem: problem() });
    open(row.id);
    const steps = await screen.findByRole('list', { name: 'Publishing steps' });
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((step) => step.lastElementChild?.textContent),
    ).toEqual(['Done', 'Done', 'Stopped here', 'Waiting', 'Waiting', 'Waiting']);
    expect(screen.getByText('2 of 6 steps done.')).toBeTruthy();
  });

  it('scheduled shows its start, and can be deleted', async () => {
    const row = add({
      status: 'scheduled',
      done: 5,
      startsAt: '2030-01-04T03:30:00.000Z',
      scheduledTaskId: uuidv7(),
    });
    open(row.id);
    expect(await screen.findByText(/Start: 4 Jan 2030.*one of the Scheduled Tasks/)).toBeTruthy();
    expect(await button('Delete what was created')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('active says what Facebook does with it, not that people see it', async () => {
    const row = add({
      status: 'active',
      done: 6,
      activatedAt: '2026-12-28T05:00:00.000Z',
      delivery: { status: 'in_review', checkedAt: '2026-12-28T05:00:00.000Z' },
    });
    open(row.id);
    expect(await screen.findByText(/Facebook is reviewing the ad/)).toBeTruthy();
    expect(screen.getByText(/does not always mean that people see the ad/)).toBeTruthy();
    expect(screen.getByText(/Checked 28 Dec 2026/)).toBeTruthy();
    expect(screen.queryByText(/is showing the ad/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });
});

describe('reading it again', () => {
  it('reads every few seconds while work goes on, and stops when it is done', async () => {
    fakeTimers();
    const row = add({ status: 'publishing', done: 1 });
    open(row.id);
    expect(await screen.findByText('1 of 6 steps done.')).toBeTruthy();
    expect(screen.getByText('This page updates by itself.')).toBeTruthy();
    expect(reads()).toBe(1);

    row.done = 3;
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText('3 of 6 steps done.')).toBeTruthy();
    expect(reads()).toBe(2);

    Object.assign(row, { status: 'failed', problem: problem() });
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText('Publishing stopped. Nothing is running.')).toBeTruthy();
    const after = reads();
    await pass(CAMPAIGN_POLL_MS * 3);
    expect(reads()).toBe(after);
  });

  it('does not read a campaign that waits for a person', async () => {
    fakeTimers();
    open(add({ status: 'publishing_off' }).id);
    await button('Retry');
    await pass(CAMPAIGN_POLL_MS * 3);
    expect(reads()).toBe(1);
  });

  it('waits for a slow answer before it asks again', async () => {
    fakeTimers();
    const row = add({ status: 'publishing' });
    open(row.id);
    await screen.findByText('0 of 6 steps done.');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get('*/campaigns/:id', async () => {
        await held;
        return HttpResponse.json({
          ...toMockCampaign(db, { ...row, done: 4 }),
        });
      }),
    );
    await pass(CAMPAIGN_POLL_MS * 4);
    expect(reads()).toBe(2);
    release();
    expect(await screen.findByText('4 of 6 steps done.')).toBeTruthy();
  });

  it('goes on after a short outage, and says so', async () => {
    fakeTimers();
    const row = add({ status: 'publishing' });
    open(row.id);
    await screen.findByText('0 of 6 steps done.');
    server.use(http.get('*/campaigns/:id', () => HttpResponse.error()));
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText(/Trying again…/)).toBeTruthy();
    server.resetHandlers();
    row.done = 2;
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText('2 of 6 steps done.')).toBeTruthy();
    expect(screen.getByText('This page updates by itself.')).toBeTruthy();
  });

  it('stops for good when the campaign is gone, until someone refreshes', async () => {
    fakeTimers();
    const user = setup();
    const row = add({ status: 'publishing' });
    open(row.id);
    await screen.findByText('0 of 6 steps done.');
    getMockCampaigns(db).length = 0;
    await pass(CAMPAIGN_POLL_MS);
    expect(await screen.findByText(/This page stopped updating/)).toBeTruthy();
    const after = reads();
    await pass(CAMPAIGN_POLL_MS * 3);
    expect(reads()).toBe(after);
    getMockCampaigns(db).push({ ...row, status: 'failed', problem: problem() });
    await user.click(await button('Refresh'));
    expect(await screen.findByText('Publishing stopped. Nothing is running.')).toBeTruthy();
    expect(screen.queryByText(/This page stopped updating/)).toBeNull();
  });

  it('stops when the page is left', async () => {
    fakeTimers();
    open(add({ status: 'publishing' }).id);
    await screen.findByText('0 of 6 steps done.');
    cleanup();
    await pass(CAMPAIGN_POLL_MS * 3);
    expect(reads()).toBe(1);
  });
});

describe('retry and delete', () => {
  it('retries once per press, with a key, and shows the answer', async () => {
    const user = setup();
    const row = add({ status: 'failed', done: 2, problem: problem() });
    open(row.id);
    await user.dblClick(await button('Retry'));
    expect(await screen.findByText(/Being created on Facebook/)).toBeTruthy();
    expect(posts('retry')).toHaveLength(1);
    expect(posts('retry')[0]?.key).toBeTruthy();
    expect(screen.queryByText('Retry once.')).toBeNull();
  });

  it('presses again with the same key when the answer was lost', async () => {
    const user = setup();
    const row = add({ status: 'failed', problem: problem() });
    open(row.id);
    server.use(http.post('*/retry', () => HttpResponse.error()));
    await user.click(await button('Retry'));
    expect(await screen.findByText(/Cannot reach Marketing OS/)).toBeTruthy();
    server.resetHandlers();
    await user.click(await button('Retry'));
    expect(await screen.findByText(/Being created on Facebook/)).toBeTruthy();
    const [first, second] = posts('retry');
    expect(second?.key).toBe(first?.key);
  });

  it('reads the campaign again when its status changed meanwhile', async () => {
    const user = setup();
    const row = add({ status: 'failed', problem: problem() });
    open(row.id);
    const retry = await button('Retry');
    Object.assign(row, { status: 'deleted', problem: null });
    await user.click(retry);
    expect(
      await screen.findByText('There is nothing to try again for this campaign now.'),
    ).toBeTruthy();
    expect(await linkTo('Open the draft')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it.each(['monthly_spend_limit_exceeded', 'monthly_spend_limit_not_set'])(
    'shows the server’s message for %s, and where the limit is',
    async (reason) => {
      const user = setup();
      const message = 'This would exceed your ₹5,000.00 monthly limit by ₹10,500.00.';
      open(add({ status: 'failed', problem: problem() }).id);
      refuse('retry', reason, message);
      await user.click(await button('Retry'));
      expect(await screen.findByText(message)).toBeTruthy();
      expect(await linkTo('Open the monthly spend limit')).toBe(
        `/b/${businessId}/settings/connections`,
      );
    },
  );

  it('deletes only after a question, and leads to the draft when it is done', async () => {
    fakeTimers();
    const user = userEvent.setup({ delay: null, advanceTimers: vi.advanceTimersByTime });
    const row = add({ status: 'failed', done: 3, problem: problem() });
    open(row.id);
    await user.click(await button('Delete what was created'));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText('The paused campaign is deleted on Facebook. Your draft stays.'),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(posts('delete-created')).toHaveLength(0);

    await user.click(await button('Delete what was created'));
    await user.dblClick(await button('Delete'));
    expect(await screen.findByText('Being deleted on Facebook.')).toBeTruthy();
    expect(posts('delete-created')).toHaveLength(1);
    expect(posts('delete-created')[0]?.key).toBeTruthy();
    // Nothing to press while it is being deleted.
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
    if (row.working !== null) row.working.since -= 60_000;
    await pass(CAMPAIGN_POLL_MS);
    expect(await linkTo('Open the draft')).toBe(`/b/${businessId}/ads/${row.draftId}`);
  });

  it('keeps the question open with the reason when deleting fails', async () => {
    const user = setup();
    open(add({ status: 'failed', done: 3, problem: problem() }).id);
    await user.click(await button('Delete what was created'));
    server.use(http.post('*/delete-created', () => HttpResponse.error()));
    await user.click(await button('Delete'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/Cannot reach Marketing OS/)).toBeTruthy();
  });
});

describe('the payment method', () => {
  const waiting = () =>
    add({
      status: 'needs_payment_method',
      done: 5,
      problem: NO_PAYMENT,
      adAccount: {
        externalId: adAccountId(),
        name: 'Sunrise Dental ads',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
      },
    });

  it('opens Meta’s page, and checks once when the person comes back', async () => {
    const user = setup();
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    setPaymentMethod(false);
    const row = waiting();
    open(row.id);
    await user.click(await button('Add a payment method'));
    const [url, , features] = opened.mock.calls[0] ?? [];
    const address = new URL(String(url));
    expect(address.origin).toBe('https://www.facebook.com');
    expect(address.searchParams.get('act')).toBe(row.adAccount.externalId);
    expect(features).toContain('noopener');
    // Opening it proves nothing.
    expect(posts('recheck-payment')).toHaveLength(0);

    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByText(/does not show a payment method yet/)).toBeTruthy();
    expect(posts('recheck-payment')).toHaveLength(1);
  });

  it('goes on publishing when the check finds one', async () => {
    const user = setup();
    setPaymentMethod(false);
    open(waiting().id);
    await user.click(await button('Check again'));
    expect(await screen.findByText(/does not show a payment method yet/)).toBeTruthy();
    setPaymentMethod(true);
    await user.click(await button('Check again'));
    expect(await screen.findByText(/last checks before it is switched on/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a payment method' })).toBeNull();
  });

  it('never asks for card details', async () => {
    open(waiting().id);
    await button('Add a payment method');
    expect(document.querySelectorAll('input, textarea, form, iframe')).toHaveLength(0);
  });
});

describe('who sees what', () => {
  it('shows a Viewer everything, without a button that changes something', async () => {
    const statuses: CampaignStatus[] = ['failed', 'needs_payment_method', 'publishing_off'];
    signInAs(db, 'meera@example.com');
    for (const status of statuses) {
      open(add({ status, problem: problem() }).id);
      expect(await screen.findByText('Facebook refused this step.')).toBeTruthy();
      expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
        'Refresh',
      ]);
      cleanup();
    }
  });

  it('lets an Editor retry', async () => {
    signInAs(db, 'arjun@example.com');
    open(add({ status: 'failed', problem: problem() }).id);
    expect(await button('Retry')).toBeTruthy();
  });

  it('knows nothing of another business’s campaign', async () => {
    const other = db.businesses.find(({ name }) => name === 'Green Leaf Café');
    const row = addMockCampaign(db, other?.id ?? '', { name: 'Secret menu' });
    open(row.id);
    expect(await screen.findByText(/This was not found/)).toBeTruthy();
    expect(screen.queryByText('Secret menu')).toBeNull();
  });
});

it('plays the whole publish when the mock is switched on', async () => {
  fakeTimers();
  setMockPublishing(db, true);
  const row = add({ status: 'publishing', working: { since: Date.now() - 4_000, from: 0 } });
  open(row.id);
  expect(await screen.findByText('2 of 6 steps done.')).toBeTruthy();
  if (row.working !== null) row.working.since -= 60_000;
  await pass(CAMPAIGN_POLL_MS);
  expect(await screen.findByText(/Switched on. Facebook reviews the ad first/)).toBeTruthy();
});
