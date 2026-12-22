import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import {
  MetaConnectionCard,
  type MetaConnectionCardProps,
  type MetaConnectionState,
} from './meta-connection-card';
import { NOT_CONNECTED, type MetaConnection } from './meta-model';

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' };

// Test fixtures only.
const CONNECTED: MetaConnection = {
  status: 'active',
  portfolioName: 'Smile Dental Portfolio',
  connectedByName: 'Priya Raman',
  connectedAt: '2026-12-17T05:00:00.000Z',
  expiresAt: null,
  lastCheckedAt: '2026-12-17T06:00:00.000Z',
  reconnectReason: null,
  missingPermissions: [],
  disconnectedAt: null,
  disconnectedByName: null,
};

const ready = (connection: MetaConnection): MetaConnectionState => ({
  status: 'ready',
  connection,
});

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function renderCard(props: Partial<MetaConnectionCardProps> = {}) {
  const callbacks = {
    onConnect: vi.fn(() => Promise.resolve()),
    onDisconnect: vi.fn(() => Promise.resolve()),
  };
  const view = render(
    <MetaConnectionCard
      state={ready(NOT_CONNECTED)}
      canManage
      business={BUSINESS}
      {...callbacks}
      {...props}
    />,
  );
  return { ...callbacks, ...view };
}

describe('MetaConnectionCard', () => {
  it('shows loading, then a load error with a retry', async () => {
    const user = userEvent.setup();
    const { rerender } = renderCard({ state: { status: 'loading' } });
    expect(screen.getByText('Loading the Facebook connection…')).toBeTruthy();

    const onRetry = vi.fn();
    rerender(
      <MetaConnectionCard
        state={{ status: 'error', message: 'Could not load.', onRetry }}
        canManage
        business={BUSINESS}
        onConnect={vi.fn()}
        onDisconnect={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('Could not load.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('starts connecting once, shows it is opening, and never claims a connection', async () => {
    const user = userEvent.setup();
    const pending = deferred();
    const onConnect = vi.fn(() => pending.promise);
    renderCard({ onConnect });
    expect(screen.getByText('Not connected')).toBeTruthy();

    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Connect with Facebook' });
    await user.click(button);
    await user.click(button);
    expect(onConnect).toHaveBeenCalledOnce();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Opening Facebook…' }).disabled,
    ).toBe(true);

    pending.resolve();
    // The browser is on its way to Facebook; the status still comes only from the parent.
    expect(await screen.findByRole('button', { name: 'Connect with Facebook' })).toBeTruthy();
    expect(screen.getByText('Not connected')).toBeTruthy();
    expect(screen.queryByText('Connected')).toBeNull();
  });

  it('shows a failed start and lets the Owner try again', async () => {
    const user = userEvent.setup();
    const onConnect = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiRequestError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Meta is down',
          requestId: 'r1',
        }),
      )
      .mockResolvedValueOnce(undefined);
    renderCard({ onConnect });
    await user.click(screen.getByRole('button', { name: 'Connect with Facebook' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Marketing OS is temporarily unavailable. Please try again shortly.',
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onConnect).toHaveBeenCalledTimes(2);
  });

  it('asks to confirm identity when the re-login is cancelled', async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn(() =>
      Promise.reject(Object.assign(new Error('Cancelled'), { code: 'reverification_cancelled' })),
    );
    renderCard({ onConnect });
    await user.click(screen.getByRole('button', { name: 'Connect with Facebook' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Please confirm it is you to continue.',
    );
  });

  it('shows the connected portfolio details', () => {
    renderCard({ state: ready(CONNECTED) });
    expect(screen.getByText('Connected')).toBeTruthy();
    const details = screen.getByText('Business portfolio').closest('dl');
    expect(details?.textContent).toContain('Smile Dental Portfolio');
    expect(details?.textContent).toContain('Connected on');
    expect(details?.textContent).toContain('Last checked');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('warns before access ends', () => {
    renderCard({
      state: ready({ ...CONNECTED, status: 'expiring', expiresAt: '2026-12-24T05:00:00.000Z' }),
    });
    expect(screen.getByText('Reconnect soon')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Facebook access ends on .*Reconnect/);
  });

  it('lists missing permissions in plain words for a reconnect', () => {
    renderCard({
      state: ready({
        ...CONNECTED,
        status: 'needs_reconnect',
        reconnectReason: 'missing_permissions',
        missingPermissions: ['leads_retrieval', 'pages_manage_ads'],
      }),
    });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Collect leads from your lead forms')).toBeTruthy();
    expect(within(alert).getByText('Run ads for your Pages')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('explains a connection Facebook no longer accepts', () => {
    renderCard({
      state: ready({ ...CONNECTED, status: 'needs_reconnect', reconnectReason: 'token_invalid' }),
    });
    expect(screen.getByRole('alert').textContent).toContain('no longer accepts this connection');
  });

  it('explains token_expired and access_removed reconnect reasons', () => {
    const { rerender } = renderCard({
      state: ready({ ...CONNECTED, status: 'needs_reconnect', reconnectReason: 'token_expired' }),
    });
    expect(screen.getByRole('alert').textContent).toContain('Facebook access expired');

    rerender(
      <MetaConnectionCard
        state={ready({
          ...CONNECTED,
          status: 'needs_reconnect',
          reconnectReason: 'access_removed',
        })}
        canManage
        business={BUSINESS}
        onConnect={vi.fn()}
        onDisconnect={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Access was removed on Facebook');
  });

  it('offers to connect again after a disconnect', () => {
    renderCard({
      state: ready({
        ...NOT_CONNECTED,
        status: 'disconnected',
        disconnectedAt: '2026-12-17T07:00:00.000Z',
      }),
    });
    expect(screen.getByText(/Nothing was deleted on Facebook/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  });

  it('disconnects only after confirmation, and keeps the dialog on failure', async () => {
    const user = userEvent.setup();
    const onDisconnect = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiRequestError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'down',
          requestId: 'r2',
        }),
      )
      .mockResolvedValueOnce(undefined);
    renderCard({ state: ready(CONNECTED), onDisconnect });

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Nothing is deleted on Facebook/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Keep connected' }));
    expect(onDisconnect).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }),
    );
    expect((await within(screen.getByRole('dialog')).findByRole('alert')).textContent).toContain(
      'temporarily unavailable',
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Disconnect' }),
    );
    expect(onDisconnect).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is read-only below Owner', () => {
    renderCard({ state: ready(CONNECTED), canManage: false });
    expect(screen.getByText('Only an Owner can connect or change Facebook.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  });
});
