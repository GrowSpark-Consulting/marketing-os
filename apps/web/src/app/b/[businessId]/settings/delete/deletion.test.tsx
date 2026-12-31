/** Deleting a business (D36) against the mock API: the warning, the typed name, signing in again, the locked state, Cancel. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aScreenHandlers } from '@/app/b/[businessId]/_a-screens/mock';
import { BusinessDeletionPage } from '@/app/businesses/[businessId]/deletion/business-deletion-page';
import { isBusinessLocked } from '@/app/businesses/[businessId]/deletion/business-locked';
import { createEndpoints } from '@/lib/api/endpoints';
import { accountHandlers } from '@/mocks/accounts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { DeleteBusinessPage } from './delete-business-page';
import { mockDeletions } from './mock';

vi.setConfig({ testTimeout: 20_000 });
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

/** The session: minutes since the last sign-in, and what the person does when asked to sign in again. */
const { session, getToken } = vi.hoisted(() => {
  const session = { minutes: 1, onAsk: 'confirm' as 'confirm' | 'cancel', asked: 0 };
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
  const getToken = () =>
    Promise.resolve(
      `${encode({ alg: 'none' })}.${encode({ iat: Math.floor(Date.now() / 1000), fva: [session.minutes, -1] })}.x`,
    );
  return { session, getToken };
});
vi.mock('@clerk/nextjs', () => ({
  UserButton: () => null,
  useAuth: () => ({ getToken, isSignedIn: true }),
  // As Clerk does: the hint opens its dialog; after it the same call goes out again.
  useReverification:
    (call: (...args: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) => {
      const result = await call(...args);
      if (typeof result !== 'object' || result === null || !('clerk_error' in result)) return result;
      session.asked += 1;
      if (session.onAsk === 'cancel') {
        throw Object.assign(new Error('cancelled'), { code: 'reverification_cancelled' });
      }
      session.minutes = 0;
      return call(...args);
    },
}));

const server = setupServer(...aScreenHandlers, ...accountHandlers);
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
  router.push.mockClear();
  Object.assign(session, { minutes: 1, onAsk: 'confirm', asked: 0 });
});
const OWNED = 'Sunrise Dental';
const VIEWED = 'Metro Fitness';
const idOf = (name: string) => businessOf(db, name).id;
const lock = (name: string, deleting = false) => {
  mockDeletions(db)[idOf(name)] = {
    ...{ requestedAt: '2026-12-31T06:00:00.000Z', dueAt: '2027-01-07T06:00:00.000Z', deleting },
  };
};
const deleteButton = () =>
  screen.findByRole<HTMLButtonElement>('button', { name: 'Delete in 7 days' });
const nameField = () => screen.getByRole('textbox', { name: /^Type the name/ });

describe('asking for it', () => {
  it('warns, needs the exact name, and goes to the locked page', async () => {
    const user = userEvent.setup();
    const { id } = renderInBusiness(db, OWNED, <DeleteBusinessPage />);
    expect((await deleteButton()).disabled).toBe(true);
    expect(screen.getByText('All ads will be paused and Facebook disconnected')).toBeTruthy();
    expect(screen.getByText(/check Ads Manager yourself/)).toBeTruthy();
    await user.type(nameField(), 'sunrise dental');
    expect((await deleteButton()).disabled).toBe(true);
    await user.clear(nameField());
    await user.type(nameField(), 'Sunrise Dental');
    await user.click(await deleteButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/businesses/${id}/deletion`);
    });
    expect(mockDeletions(db)[id]).toMatchObject({ deleting: false });
    expect(session.asked).toBe(0);
  });

  it('asks to sign in again when that was a while ago, then goes on', async () => {
    session.minutes = 45;
    const user = userEvent.setup();
    const { id } = renderInBusiness(db, OWNED, <DeleteBusinessPage />);
    await deleteButton();
    await user.type(nameField(), OWNED);
    await user.click(await deleteButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalled();
    });
    expect([session.asked, id in mockDeletions(db)]).toEqual([1, true]);
  });

  it('deletes nothing when that is cancelled', async () => {
    Object.assign(session, { minutes: 45, onAsk: 'cancel' });
    const user = userEvent.setup();
    renderInBusiness(db, OWNED, <DeleteBusinessPage />);
    await deleteButton();
    await user.type(nameField(), OWNED);
    await user.click(await deleteButton());
    expect(await screen.findByText(/^Nothing was deleted/)).toBeTruthy();
    expect(mockDeletions(db)).toEqual({});
    expect(router.push).not.toHaveBeenCalled();
  });

  it.each(['Green Leaf Café', VIEWED])('%s: not an Owner, so there is no button', (name) => {
    renderInBusiness(db, name, <DeleteBusinessPage />);
    expect(screen.getByText(/^Only an Owner can delete a business/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a failed load can be tried again', async () => {
    const user = userEvent.setup();
    server.use(http.get('*/deletion', () => HttpResponse.json({}, { status: 500 }), { once: true }));
    renderInBusiness(db, OWNED, <DeleteBusinessPage />);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await deleteButton()).toBeTruthy();
  });
});

describe('the locked business', () => {
  it('the frame can tell it from other refusals', async () => {
    const api = createEndpoints(getToken);
    lock(OWNED);
    const refusal: unknown = await api.getBusiness(idOf(OWNED)).catch((error: unknown) => error);
    expect(isBusinessLocked(refusal)).toBe(true);
    const notMine: unknown = await api
      .updateBusiness(idOf(VIEWED), { name: 'x' })
      .catch((error: unknown) => error);
    expect(isBusinessLocked(notMine)).toBe(false);
  });

  it('an Owner sees until when, and cancels', async () => {
    const user = userEvent.setup();
    lock(OWNED);
    session.minutes = 45;
    render(<BusinessDeletionPage businessId={idOf(OWNED)} />);
    expect(await screen.findByText('Deletion scheduled')).toBeTruthy();
    expect(screen.getByText(/deleted for good on .*2027/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: OWNED })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel the deletion' }));
    expect(await screen.findByText('The deletion is cancelled')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connect Facebook again' })).toBeTruthy();
    expect([session.asked, mockDeletions(db)]).toEqual([1, {}]);
  });

  it('stays scheduled when signing in again is cancelled', async () => {
    const user = userEvent.setup();
    lock(OWNED);
    Object.assign(session, { minutes: 45, onAsk: 'cancel' });
    render(<BusinessDeletionPage businessId={idOf(OWNED)} />);
    await user.click(await screen.findByRole('button', { name: 'Cancel the deletion' }));
    expect(await screen.findByText(/^The deletion is still scheduled/)).toBeTruthy();
  });

  it('another member reads it and cannot cancel', async () => {
    lock(VIEWED);
    render(<BusinessDeletionPage businessId={idOf(VIEWED)} />);
    expect(await screen.findByText(/^Only an Owner can cancel this/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('once it has begun there is no Cancel', async () => {
    lock(OWNED, true);
    render(<BusinessDeletionPage businessId={idOf(OWNED)} />);
    expect(await screen.findByText('This business is being deleted now')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('nothing scheduled, and a business that is not mine', async () => {
    const { unmount } = render(<BusinessDeletionPage businessId={idOf(OWNED)} />);
    expect(await screen.findByText('This business is not being deleted.')).toBeTruthy();
    unmount();
    render(<BusinessDeletionPage businessId="01942f00-0000-7000-8000-000000000099" />);
    expect(await screen.findByText('You do not have access to this business')).toBeTruthy();
  });
});
