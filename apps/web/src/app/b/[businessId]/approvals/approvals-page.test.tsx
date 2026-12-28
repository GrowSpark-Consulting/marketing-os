/** A campaign in the Approvals inbox, and the link that leads to it (Week 3 day 19). */
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { approvalHandlers, getMockApprovals } from '@/mocks/approvals';
import { resetMockDb, uuidv7, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { ApprovalsPage } from './approvals-page';

vi.setConfig({ testTimeout: 15_000 });
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));
const server = setupServer(...approvalHandlers);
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
const TITLE = 'Publish campaign: Implants';
let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  businessId = businessOf(db, SUNRISE).id;
});
/** Older than every other one, so it is last in the list. */
function addCampaignApproval(): string {
  const id = uuidv7();
  getMockApprovals(db).push({
    id,
    businessId,
    actionType: 'meta.campaign.publish',
    status: 'pending',
    title: TITLE,
    summary: 'Publish this campaign on Facebook and spend ₹500.00 a day.',
    details: [{ label: 'Budget', value: '₹500.00 a day' }],
    requestedBy: { type: 'user', userId: db.currentUserId, name: 'Arjun' },
    reason: 'For the January offer.',
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2030-01-01T00:00:00.000Z',
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    jobId: null,
  });
  return id;
}
const open = (approvalId: string | null = null) =>
  renderInBusiness(
    db,
    SUNRISE,
    <ToastProvider>
      <ApprovalsPage approvalId={approvalId} />
    </ToastProvider>,
  );
const titles = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const itemOf = async (title: string) => {
  const item = (await screen.findByRole('heading', { name: title })).closest('li');
  if (item === null) throw new Error(`${title} is not in the list`);
  return within(item);
};

it('shows and approves a campaign like any other item', async () => {
  const user = userEvent.setup({ delay: null });
  addCampaignApproval();
  open();
  const item = await itemOf(TITLE);
  expect(item.getByText('Reason: For the January offer.')).toBeTruthy();
  await user.click(item.getByRole('button', { name: 'Approve' }));
  expect(await item.findByText('Approved')).toBeTruthy();
});

it('puts the linked approval first, once', async () => {
  const id = addCampaignApproval();
  open(id);
  await itemOf(TITLE);
  expect(titles()[0]).toBe(TITLE);
  expect(titles().filter((title) => title === TITLE)).toHaveLength(1);
});

it('shows it when it is on a later page of the list, and what it became', async () => {
  const user = userEvent.setup({ delay: null });
  const id = addCampaignApproval();
  server.use(http.get('*/approvals', () => HttpResponse.json({ data: [], nextCursor: null })));
  open(id);
  const item = await itemOf(TITLE);
  await user.click(item.getByRole('button', { name: 'Approve' }));
  expect(await item.findByText('Approved')).toBeTruthy();
});

it('says when the linked approval cannot be shown, and lists the others', async () => {
  open(uuidv7());
  expect(await screen.findByText(/The approval of this link cannot be shown/)).toBeTruthy();
  expect(titles().length).toBeGreaterThan(0);
});

it('shows one whose campaign changed as that, not as cancelled', async () => {
  const id = addCampaignApproval();
  const approval = getMockApprovals(db).find((item) => item.id === id);
  Object.assign(approval ?? {}, { status: 'cancelled', stale: true });
  open(id);
  const item = await itemOf(TITLE);
  expect(item.getByText('Changed since it was sent')).toBeTruthy();
  expect(item.queryByText('Cancelled')).toBeNull();
});

it('still calls a request that someone cancelled "Cancelled"', async () => {
  const id = addCampaignApproval();
  const approval = getMockApprovals(db).find((item) => item.id === id);
  Object.assign(approval ?? {}, { status: 'cancelled', stale: false });
  open(id);
  expect((await itemOf(TITLE)).getByText('Cancelled')).toBeTruthy();
});

it('shows the server’s message and the closed request when the campaign changed', async () => {
  const user = userEvent.setup({ delay: null });
  const message =
    'This campaign changed since it was sent for approval, so the request was closed.';
  const id = addCampaignApproval();
  server.use(
    http.post('*/approve', () => {
      const approval = getMockApprovals(db).find((item) => item.id === id);
      Object.assign(approval ?? {}, { status: 'cancelled', stale: true });
      const details = { reason: 'draft_changed', status: 'cancelled' };
      return HttpResponse.json(
        { error: { code: 'CONFLICT', message, details, requestId: 'r' } },
        { status: 409 },
      );
    }),
  );
  open();
  const item = await itemOf(TITLE);
  await user.click(item.getByRole('button', { name: 'Approve' }));
  expect((await item.findByRole('alert')).textContent).toBe(message);
  expect(await item.findByText('Changed since it was sent')).toBeTruthy();
  expect(item.queryByRole('button', { name: 'Approve' })).toBeNull();
});

it.each(['monthly_spend_limit_exceeded', 'checklist_not_ready', 'campaign_on_hold'])(
  'shows the server’s message when approving is refused: %s',
  async (reason) => {
    const user = userEvent.setup({ delay: null });
    const message = 'This would exceed your ₹5,000.00 monthly limit by ₹10,500.00.';
    addCampaignApproval();
    server.use(
      http.post('*/approve', () =>
        HttpResponse.json(
          { error: { code: 'CONFLICT', message, details: { reason }, requestId: 'r' } },
          { status: 409 },
        ),
      ),
    );
    open();
    const item = await itemOf(TITLE);
    await user.click(item.getByRole('button', { name: 'Approve' }));
    expect((await item.findByRole('alert')).textContent).toBe(message);
    expect(item.getByText('Pending')).toBeTruthy();
  },
);
