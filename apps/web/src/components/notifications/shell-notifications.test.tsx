/** Where a notification about a campaign leads (Week 3 days 19 and 20). */
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { getMockNotifications, notificationHandlers } from '@/mocks/notifications';
import { resetMockDb, uuidv7, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { ShellNotifications, safeNotificationLink } from './shell-notifications';

const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));
const server = setupServer(...notificationHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  router.push.mockClear();
});
afterAll(() => {
  server.close();
});

let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  businessId = businessOf(db, 'Sunrise Dental').id;
});

it.each([
  'campaign.needs_attention',
  'campaign.live',
  'campaign.pause_failed',
  'campaign.change_failed',
  'campaign.ad_rejected',
  'campaign.budget_nearly_spent',
])('%s opens the status of its campaign', async (type) => {
  const user = userEvent.setup({ delay: null });
  const campaignId = uuidv7();
  const link = `/b/${businessId}/ads/campaigns/${campaignId}`;
  getMockNotifications(db).push({
    id: uuidv7(),
    businessId,
    userId: db.currentUserId,
    type,
    title: 'About your campaign: Implants',
    body: 'Read more.',
    link,
    entity: { type: 'campaign', id: campaignId },
    readAt: null,
    createdAt: new Date().toISOString(),
  });
  renderInBusiness(
    db,
    'Sunrise Dental',
    <ToastProvider>
      <ShellNotifications businessId={businessId} />
    </ToastProvider>,
  );
  await user.click(await screen.findByRole('button', { name: /^Notifications/ }));
  await user.click(await screen.findByRole('button', { name: 'About your campaign: Implants' }));
  expect(router.push).toHaveBeenCalledExactlyOnceWith(link);
});

it('leads.none_received says which Page, what to check, and opens the lead forms', async () => {
  const user = userEvent.setup({ delay: null });
  // As packages/gateway/src/meta/no-leads.ts writes it.
  const title = 'No leads from Sunrise Dental in 24 hours — check the form and the connection';
  const body =
    'The campaign “Implants in Chennai” is running, but no lead has arrived. Send yourself a test lead from the form, and check in Settings that Facebook is still connected.';
  const link = `/b/${businessId}/ads/lead-forms`;
  getMockNotifications(db).push({
    id: uuidv7(),
    businessId,
    userId: db.currentUserId,
    type: 'leads.none_received',
    title,
    body,
    link,
    entity: { type: 'connected_asset', id: uuidv7() },
    readAt: null,
    createdAt: new Date().toISOString(),
  });
  renderInBusiness(
    db,
    'Sunrise Dental',
    <ToastProvider>
      <ShellNotifications businessId={businessId} />
    </ToastProvider>,
  );
  await user.click(await screen.findByRole('button', { name: /^Notifications/ }));
  expect(await screen.findByText(body)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: title }));
  expect(router.push).toHaveBeenCalledExactlyOnceWith(link);
});

describe('safeNotificationLink', () => {
  it.each([
    'https://evil.example/b/1/ads',
    '//evil.example',
    'javascript:alert(1)',
    '/b/2/ads/campaigns/3',
    '/b/12/ads',
    null,
  ])('does not follow %j', (link) => {
    expect(safeNotificationLink(link, '1')).toBeNull();
  });
});
