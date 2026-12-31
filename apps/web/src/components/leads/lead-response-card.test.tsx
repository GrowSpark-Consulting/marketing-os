/** How new leads are answered (Week 8, D44) against the mock API. */
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { getMockLeadResponse, leadResponseHandlers } from '@/mocks/lead-response';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { LeadResponseCard } from './lead-response-card';

vi.setConfig({ testTimeout: 15_000 });
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));
const server = setupServer(...leadResponseHandlers);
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

const OWNED = 'Sunrise Dental'; // Owner
const VIEWED = 'Metro Fitness'; // Viewer
let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
});

function open(name: string, canChange: boolean) {
  const { id } = businessOf(db, name);
  renderInBusiness(
    db,
    name,
    <ToastProvider>
      <LeadResponseCard businessId={id} canChange={canChange} />
    </ToastProvider>,
  );
  return id;
}

it('shows the settings and saves only what changed', async () => {
  const user = userEvent.setup({ delay: null });
  const id = open(OWNED, true);
  const hours = await screen.findByRole<HTMLInputElement>('spinbutton', {
    name: 'Hours between instant replies to the same person',
  });
  expect(hours.value).toBe('24');
  const remind = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Remind after (hours)' });
  expect(remind.value).toBe('2');

  await user.clear(hours);
  await user.type(hours, '48');
  await user.click(screen.getByRole('checkbox', { name: /Hold reminders until you open/ }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => {
    expect(getMockLeadResponse(db, id)).toEqual({
      replyAgainAfterHours: 48,
      remindAfterHours: 2,
      quietHours: false,
    });
  });
});

it('turns the reminder off, and refuses hours out of range', async () => {
  const user = userEvent.setup({ delay: null });
  const id = open(OWNED, true);
  const hours = await screen.findByRole('spinbutton', {
    name: 'Hours between instant replies to the same person',
  });
  await user.clear(hours);
  await user.type(hours, '0');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Enter whole hours from 1 to 720.')).toBeTruthy();

  await user.clear(hours);
  await user.type(hours, '24');
  await user.click(screen.getByRole('checkbox', { name: /still New/ }));
  expect(screen.queryByRole('spinbutton', { name: 'Remind after (hours)' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => {
    expect(getMockLeadResponse(db, id).remindAfterHours).toBeNull();
  });
});

it('only shows the settings to a member who cannot change them', async () => {
  open(VIEWED, false);
  const hours = await screen.findByRole<HTMLInputElement>('spinbutton', {
    name: 'Hours between instant replies to the same person',
  });
  expect(hours.disabled).toBe(true);
  expect(screen.getByText('Only Owners and Admins can change these settings.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
});
