/** The list of submitted campaigns (Week 3 days 19 and 20). */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  campaignPublishingHandlers,
  mockHold,
  type MockCampaign,
} from '@/mocks/campaign-publishing';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { addMockCampaign, setMockLimit } from '@/test/mock-campaign';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { SubmittedCampaigns } from './submitted-campaigns';
import { CAMPAIGN_POLL_MS } from './use-campaign';

vi.setConfig({ testTimeout: 15_000 });
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));
const server = setupServer(...campaignPublishingHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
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
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  businessId = businessOf(db, SUNRISE).id;
});
const setup = () => userEvent.setup({ delay: null });
const add = (part: Partial<MockCampaign>) => addMockCampaign(db, businessId, part);
const open = () => renderInBusiness(db, SUNRISE, <SubmittedCampaigns businessId={businessId} />);
const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('link')
    .map(({ textContent }) => textContent);

it('lists them newest first, each with its status and a link to it', async () => {
  add({ name: 'Old', status: 'active', activatedAt: '2026-12-28T05:00:00.000Z', done: 6 });
  const row = add({ name: 'New', status: 'publishing_off' });
  open();
  const link = await screen.findByRole('link', { name: 'New' });
  expect(link.getAttribute('href')).toBe(`/b/${businessId}/ads/campaigns/${row.id}`);
  expect(names()).toEqual(['New', 'Old']);
  expect(screen.getByText('Publishing is switched off for this workspace.')).toBeTruthy();
  expect(screen.getAllByText('₹500.00 a day')).toHaveLength(2);
});

it('says when there is nothing, and when a filter finds nothing', async () => {
  const user = setup();
  open();
  expect(await screen.findByText('Nothing submitted yet')).toBeTruthy();
  await user.selectOptions(screen.getByLabelText('Status'), 'Scheduled');
  expect(await screen.findByText('No campaign has this status')).toBeTruthy();
});

it('asks the server for one status', async () => {
  const user = setup();
  add({ name: 'Stopped one', status: 'failed' });
  add({ name: 'Live one', status: 'active' });
  open();
  await screen.findByRole('link', { name: 'Live one' });
  await user.selectOptions(screen.getByLabelText('Status'), 'Stopped');
  await waitFor(() => {
    expect(names()).toEqual(['Stopped one']);
  });
  await user.selectOptions(screen.getByLabelText('Status'), 'All statuses');
  await waitFor(() => {
    expect(names()).toEqual(['Live one', 'Stopped one']);
  });
});

it('shows the next page after the first', async () => {
  const user = setup();
  for (let i = 1; i <= 23; i += 1) add({ name: `Campaign ${String(i)}` });
  open();
  await screen.findByRole('link', { name: 'Campaign 23' });
  expect(names()).toHaveLength(20);
  await user.click(screen.getByRole('button', { name: /Show more/ }));
  await waitFor(() => {
    expect(names()).toHaveLength(23);
  });
  expect(new Set(names()).size).toBe(23);
  expect(names().at(-1)).toBe('Campaign 1');
  expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
});

it('says why it could not load, and tries again', async () => {
  const user = setup();
  add({ name: 'New' });
  server.use(http.get('*/campaigns', () => HttpResponse.error()));
  open();
  expect(await screen.findByText(/Cannot reach Marketing OS/)).toBeTruthy();
  server.resetHandlers();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('link', { name: 'New' })).toBeTruthy();
});

it('shows a Viewer the list, and nobody another business’s campaigns', async () => {
  const other = db.businesses.find(({ name }) => name === 'Green Leaf Café');
  addMockCampaign(db, other?.id ?? '', { name: 'Secret menu' });
  add({ name: 'Ours' });
  signInAs(db, 'meera@example.com');
  open();
  expect(await screen.findByRole('link', { name: 'Ours' })).toBeTruthy();
  expect(screen.queryByText('Secret menu')).toBeNull();
});

const LIVE = { status: 'active', done: 6, activatedAt: '2026-12-20T05:00:00.000Z' } as const;
const cells = (name: string) =>
  within(screen.getByRole('row', { name: new RegExp(name) }))
    .getAllByRole('cell')
    .map(({ textContent }) => textContent);
const today = new Date().toISOString().slice(0, 10);

it('shows spend, leads and cost per lead, and dashes before the first numbers', async () => {
  add({ ...LIVE, name: 'New one' });
  add({
    ...LIVE,
    name: 'Old one',
    resultDays: [{ day: '2026-12-21', spentMinor: 90_000, leads: 3 }],
    syncedAt: '2026-12-21T06:00:00.000Z',
  });
  open();
  await screen.findByRole('link', { name: 'Old one' });
  expect(cells('Old one').slice(2, 5)).toEqual(['₹900.00', '3', '₹300.00']);
  expect(cells('Old one')[1]).toMatch(/Numbers from 21 Dec 2026/);
  expect(cells('New one')[1]).toMatch(/No numbers yet/);
  expect(cells('New one').slice(2, 5).join('')).not.toMatch(/\d/);
});

it('counts the chosen days, and lists the same campaigns', async () => {
  const user = setup();
  add({
    ...LIVE,
    name: 'Old one',
    resultDays: [{ day: '2026-12-21', spentMinor: 90_000, leads: 3 }],
    syncedAt: '2026-12-21T06:00:00.000Z',
  });
  open();
  await screen.findByRole('link', { name: 'Old one' });
  await user.type(screen.getByLabelText('Numbers from'), '2026-12-22');
  await waitFor(() => {
    expect(cells('Old one')[2]).toBe('₹0.00');
  });
});

it('says what else happened to a campaign', async () => {
  const change = { budget: null, message: 'No answer.', nextStep: 'Look in Ads Manager.' };
  add({ ...LIVE, name: 'Not paused', change: { ...change, kind: 'pause', status: 'failed' } });
  add({ ...LIVE, name: 'Waits', pendingApproval: { id: businessId, change: 'budget' } });
  add({
    ...LIVE,
    name: 'Renamed',
    outsideChange: { at: '2026-12-21T06:00:00.000Z', fields: ['name'] },
  });
  open();
  await screen.findByRole('link', { name: 'Renamed' });
  expect(cells('Not paused')[1]).toMatch(/still/i);
  expect(cells('Waits')[1]).toMatch(/A change waits for approval/);
  expect(cells('Renamed')[1]).toMatch(/Changed outside Marketing OS/);
});

it('warns above the list when the monthly limit is near or reached', async () => {
  const row = add({
    ...LIVE,
    name: 'Old one',
    resultDays: [{ day: today, spentMinor: 85_000, leads: 1 }],
    syncedAt: new Date().toISOString(),
  });
  setMockLimit(db, businessId, 100_000);
  open();
  const warnings = await screen.findByRole('list', { name: 'Warnings' });
  expect(warnings.textContent).toMatch(/has spent ₹850.00 of its ₹1,000.00 monthly limit/);
  expect(within(warnings).getByRole('link')).toBeTruthy();
  cleanup();
  row.resultDays = [{ day: today, spentMinor: 100_000, leads: 1 }];
  open();
  expect(await screen.findByText(/Its campaigns are paused/)).toBeTruthy();
});

describe('pause all', () => {
  const pauseAll = async (user: ReturnType<typeof setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Pause all campaigns' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Pause every running campaign on Facebook?')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Pause all' }));
  };

  it('asks first, then pauses what runs, stops what is published and holds the starts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const user = setup();
    const live = add({ ...LIVE, name: 'Live one' });
    const publishing = add({ name: 'On its way', status: 'publishing' });
    const later = add({ name: 'Later', status: 'scheduled', startsAt: '2030-01-04T03:30:00.000Z' });
    add({ name: 'Stopped', status: 'failed' });
    open();
    await pauseAll(user);
    expect(await screen.findByText(/3 campaigns are being paused/)).toBeTruthy();
    await waitFor(() => {
      expect(cells('Live one')[1]).toMatch(/Being paused on Facebook/);
    });
    expect(publishing.problem?.code).toBe('stopped_by_pause');
    expect(later.startPaused).toBe(true);
    // The list goes on reading until Facebook has said yes.
    live.changeSince = 0;
    await act(() => vi.advanceTimersByTimeAsync(CAMPAIGN_POLL_MS));
    await waitFor(() => {
      expect(cells('Live one')[1]).toMatch(/^PausedPaused\./);
    });
  });

  it('says when nothing was running', async () => {
    const user = setup();
    add({ name: 'Stopped', status: 'failed' });
    open();
    await pauseAll(user);
    expect(await screen.findByText('Nothing was running.')).toBeTruthy();
  });

  it('does not look done when it did not work', async () => {
    const user = setup();
    add({ ...LIVE, name: 'Live one' });
    open();
    server.use(http.post('*/pause-all', () => HttpResponse.error()));
    await pauseAll(user);
    const alert = await within(await screen.findByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toMatch(/campaigns may still be running/);
  });

  it('is there while the list cannot be read', async () => {
    server.use(http.get('*/campaigns', () => HttpResponse.error()));
    open();
    await screen.findByText(/Cannot reach Marketing OS/);
    expect(screen.getByRole('button', { name: 'Pause all campaigns' })).toBeTruthy();
  });

  it.each([
    ['priya@example.com', true],
    ['arjun@example.com', false],
    ['meera@example.com', false],
  ])('is for Owners and Admins: %s', async (email, there) => {
    add({ ...LIVE, name: 'Live one' });
    signInAs(db, email);
    open();
    await screen.findByRole('link', { name: 'Live one' });
    expect(screen.queryByRole('button', { name: 'Pause all campaigns' }) !== null).toBe(there);
  });
});

it('marks what is on hold, whatever its status', async () => {
  add({ ...LIVE, name: 'Held one', status: 'paused', hold: mockHold('pause_all') });
  add({ ...LIVE, name: 'Free one' });
  open();
  await screen.findByRole('link', { name: 'Held one' });
  expect(cells('Held one')[1]).toMatch(/^Paused.*On hold/);
  expect(cells('Free one')[1]).not.toMatch(/On hold/);
});

it('puts what "Pause all" stops on hold', async () => {
  const user = setup();
  const row = add({ ...LIVE, name: 'Live one' });
  const own = add({ ...LIVE, name: 'Paused before', status: 'paused' });
  open();
  await screen.findByRole('link', { name: 'Live one' });
  await user.click(screen.getByRole('button', { name: 'Pause all campaigns' }));
  expect(screen.getByRole('dialog').textContent).toMatch(
    /An Owner or Admin has to resume each one/,
  );
  await user.click(screen.getByRole('button', { name: 'Pause all' }));
  await waitFor(() => {
    expect(cells('Live one')[1]).toMatch(/On hold/);
  });
  expect(row.hold?.kind).toBe('pause_all');
  expect(own.hold ?? null).toBeNull();
});
