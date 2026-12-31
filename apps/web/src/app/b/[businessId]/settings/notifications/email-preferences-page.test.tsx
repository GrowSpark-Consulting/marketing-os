/** My email choices (D41) against the mock API. */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { accountHandlers } from '@/mocks/accounts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { renderInBusiness } from '@/test/mock-business';
import { EmailPreferencesPage } from './email-preferences-page';
import { mockEmailPreferences, notificationPreferenceHandlers } from './mock';

const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ getToken, isSignedIn: true }) }));

const server = setupServer(...accountHandlers, ...notificationPreferenceHandlers);
beforeAll(() => {
  server.listen();
});
afterAll(() => {
  server.close();
});
afterEach(() => {
  server.resetHandlers();
});
let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
});
const open = (name: string) =>
  renderInBusiness(
    db,
    name,
    <ToastProvider>
      <EmailPreferencesPage />
    </ToastProvider>,
  );
const box = (name: RegExp) => screen.findByRole<HTMLInputElement>('checkbox', { name });
const APPROVALS = /^Something waits for approval/;
const FAILURES = /^Something could not be sent/;
const ACCOUNTS = /^A connected account/;

describe('my notifications', () => {
  it('an Owner switches each email; the one about accounts stays on', async () => {
    const user = userEvent.setup();
    const { id } = open('Sunrise Dental');
    expect((await box(APPROVALS)).checked).toBe(true);
    expect((await box(FAILURES)).checked).toBe(false);
    const accounts = await box(ACCOUNTS);
    expect([accounts.checked, accounts.disabled]).toEqual([true, true]);
    expect(screen.getByText(/^Nothing can be approved by email/)).toBeTruthy();
    await user.click(await box(APPROVALS));
    await screen.findByText('Your choice is saved');
    await user.click(await box(FAILURES));
    await waitFor(() => {
      expect(mockEmailPreferences(db, id)).toEqual({ approvalsPending: false, failures: true });
    });
  });

  it('a Viewer has their own choice too, but no approval email', async () => {
    const user = userEvent.setup();
    const { id } = open('Metro Fitness');
    const approvals = await box(APPROVALS);
    expect([approvals.checked, approvals.disabled]).toEqual([false, true]);
    expect(screen.queryByRole('checkbox', { name: ACCOUNTS })).toBeNull();
    await user.click(await box(FAILURES));
    await waitFor(() => {
      expect(mockEmailPreferences(db, id).failures).toBe(true);
    });
  });

  it('puts a choice back that was not saved; a failed load can be tried again', async () => {
    const user = userEvent.setup();
    const broken = () => HttpResponse.json({}, { status: 500 });
    server.use(
      http.get('*/preferences', broken, { once: true }),
      http.patch('*/preferences', broken),
    );
    open('Sunrise Dental');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await user.click(await box(FAILURES));
    expect(await screen.findByText('Your choice was not saved')).toBeTruthy();
    expect((await box(FAILURES)).checked).toBe(false);
  });
});
