/** The list of submitted campaigns (Week 3 day 19). */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { campaignPublishingHandlers, type MockCampaign } from '@/mocks/campaign-publishing';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { addMockCampaign } from '@/test/mock-campaign';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { SubmittedCampaigns } from './submitted-campaigns';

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
  // Numbers such as spend and leads come with day 20.
  expect(screen.queryByText(/spend|cost per lead/i)).toBeNull();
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
