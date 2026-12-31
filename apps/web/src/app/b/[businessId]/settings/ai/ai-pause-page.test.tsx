/** The Owner's AI switch (D41) against the mock API. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { accountHandlers } from '@/mocks/accounts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { businessOf, renderInBusiness } from '@/test/mock-business';
import { AiPausePage } from './ai-pause-page';
import { aiControlHandlers, mockAiControl } from './mock';

vi.setConfig({ testTimeout: 20_000 });
const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({ useAuth: () => ({ getToken, isSignedIn: true }) }));

const server = setupServer(...accountHandlers, ...aiControlHandlers);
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
const OWNED = 'Sunrise Dental';
const VIEWED = 'Metro Fitness';
const open = (name: string) =>
  renderInBusiness(
    db,
    name,
    <ToastProvider>
      <AiPausePage />
    </ToastProvider>,
  );
const button = (name: string) => screen.findByRole('button', { name });

describe('pause AI', () => {
  it('the Owner pauses after a confirm step that says what goes on, and starts it again', async () => {
    const user = userEvent.setup();
    const { id } = open(OWNED);
    await user.click(await button('Pause all AI'));
    const dialog = within(screen.getByRole('dialog', { name: 'Pause all AI?' }));
    expect(dialog.getByText('Automations that are already on')).toBeTruthy();
    expect(dialog.getByText(/keep spending/)).toBeTruthy();
    expect(mockAiControl(db, id).pause).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Pause all AI' }));
    expect(await screen.findByText(/^Paused since .+, by /)).toBeTruthy();
    expect(mockAiControl(db, id).pause).not.toBeNull();
    await user.click(await button('Start AI again'));
    await button('Pause all AI');
    expect(mockAiControl(db, id).pause).toBeNull();
  });

  it('keeping AI on changes nothing', async () => {
    const user = userEvent.setup();
    const { id } = open(OWNED);
    await user.click(await button('Pause all AI'));
    await user.click(await button('Keep AI on'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockAiControl(db, id).pause).toBeNull();
  });

  it.each([VIEWED, 'Green Leaf Café'])('%s: not an Owner, so it only reads', async (name) => {
    mockAiControl(db, businessOf(db, name).id).pause = {
      since: '2026-12-30T06:30:00.000Z',
      by: { userId: db.currentUserId, name: 'Asha' },
    };
    open(name);
    expect(await screen.findByText(/by Asha/)).toBeTruthy();
    expect(screen.getByText('Only an Owner can pause AI or start it again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /AI/ })).toBeNull();
  });

  it('shows our own pause apart from the switch', async () => {
    mockAiControl(db, businessOf(db, OWNED).id).platform = true;
    open(OWNED);
    expect(await screen.findByText('AI is paused, our team has been notified')).toBeTruthy();
    expect(screen.getByText('On')).toBeTruthy();
    expect(await button('Pause all AI')).toBeTruthy();
  });

  it('a failed load can be tried again; a failed change says so', async () => {
    const user = userEvent.setup();
    const broken = () => HttpResponse.json({}, { status: 500 });
    server.use(http.get('*/ai/pause', broken, { once: true }), http.put('*/ai/pause', broken));
    open(OWNED);
    await user.click(await button('Try again'));
    await user.click(await button('Pause all AI'));
    const dialog = within(screen.getByRole('dialog', { name: 'Pause all AI?' }));
    await user.click(dialog.getByRole('button', { name: 'Pause all AI' }));
    expect(await screen.findByText('AI was not paused')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText('On')).toBeTruthy();
    });
  });
});
