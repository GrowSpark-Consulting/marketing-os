import { render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { META_CONNECT_BUSINESS_STORAGE_KEY } from '@/app/b/[businessId]/settings/connections/connections-page';
import { MetaCallbackPage } from './callback-page';

const BUSINESS_ID = '01950000-0000-7000-8000-000000000001';
// Test values only.
const CODE = 'test-code-123';
const STATE = 'test-state-456';

const { complete, push, getToken } = vi.hoisted(() => ({
  complete: vi.fn(),
  push: vi.fn(),
  getToken: () => Promise.resolve('test-token'),
}));

vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/api/endpoints-connections', () => ({
  createConnectionsEndpoints: () => ({ completeMetaConnection: complete }),
}));

const CONNECTION = {
  provider: 'meta',
  status: 'active',
  reconnectReason: null,
  missingPermissions: [],
  portfolio: null,
  connectedBy: null,
  connectedAt: null,
  accessExpiresAt: null,
  lastCheckedAt: null,
  disconnectedAt: null,
  disconnectedBy: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', `/connections/meta/callback?code=${CODE}&state=${STATE}`);
});

describe('MetaCallbackPage', () => {
  it('sends only the code and state, once, for the remembered business, and cleans the address', async () => {
    window.sessionStorage.setItem(META_CONNECT_BUSINESS_STORAGE_KEY, BUSINESS_ID);
    complete.mockResolvedValue(CONNECTION);
    render(
      <StrictMode>
        <MetaCallbackPage />
      </StrictMode>,
    );
    expect(await screen.findByText(/Facebook is connected/)).toBeDefined();
    expect(complete.mock.calls).toEqual([[BUSINESS_ID, { code: CODE, state: STATE }]]);
    expect(window.location.search).toBe('');
    expect(window.sessionStorage.getItem(META_CONNECT_BUSINESS_STORAGE_KEY)).toBeNull();
  });

  it('asks to start again, and sends nothing, when the business is not known', async () => {
    render(<MetaCallbackPage />);
    expect(
      await screen.findByText(
        'Please start the connection again from Settings → Connected accounts.',
      ),
    ).toBeDefined();
    await waitFor(() => {
      expect(window.location.search).toBe('');
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('renders the same waiting text on the server, not an error', () => {
    const html = renderToString(<MetaCallbackPage />);
    expect(html).toContain('Finishing the connection');
    expect(html).not.toContain('nothing was connected');
  });
});
