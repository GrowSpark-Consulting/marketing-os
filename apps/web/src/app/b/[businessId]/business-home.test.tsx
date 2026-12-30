import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai/ai-usage-context';
import { BusinessProvider } from '@/components/business/business-context';
import { accountHandlers } from '@/mocks/accounts';
import { aiHandlers } from '@/mocks/ai';
import { brainHandlers } from '@/mocks/brain';
import { dashboardHandlers } from '@/mocks/dashboard';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { onboardingHandlers } from '@/mocks/onboarding';
import { mainDashboardHandlers } from './_dashboard/mock';
import { BusinessHome } from './business-home';

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const { getToken } = vi.hoisted(() => ({ getToken: () => Promise.resolve('mock-token') }));
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken, isSignedIn: true }),
}));

const server = setupServer(
  ...accountHandlers,
  ...aiHandlers,
  ...brainHandlers,
  ...onboardingHandlers,
  ...dashboardHandlers,
  // Nothing has happened in any of these businesses; the dashboard itself: _dashboard/main-dashboard.test.tsx.
  ...mainDashboardHandlers(),
);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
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
  router.replace.mockClear();
});

function renderHome(name: string): BusinessResponse {
  const business = db.businesses.find((b) => b.name === name);
  const membership = db.memberships.find(
    (m) => m.businessId === business?.id && m.userId === db.currentUserId,
  );
  if (!business || !membership) throw new Error(`No membership in ${name}`);
  const value = { ...business, role: membership.role };
  const me: MeResponse = {
    user: { id: db.currentUserId, email: 'you@example.com', name: 'You (mock)' },
    businesses: [],
  };
  render(
    <BusinessProvider value={{ business: value, me, reload: () => undefined }}>
      <AiUsageProvider businessId={value.id} locale={value.locale}>
        <BusinessHome />
      </AiUsageProvider>
    </BusinessProvider>,
  );
  return value;
}

describe('business home', () => {
  it('sends a member who can answer to the chat while onboarding is in progress', async () => {
    const business = renderHome('Green Leaf Café'); // Admin
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(`/b/${business.id}/onboarding`);
    });
  });

  it('also opens the chat when the summary loads only after Try again', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        '*/dashboard/summary',
        () =>
          HttpResponse.json(
            { error: { code: 'SERVICE_UNAVAILABLE', message: 'down', requestId: 'r1' } },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    const business = renderHome('Green Leaf Café');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith(`/b/${business.id}/onboarding`);
    });
  });

  it('shows a Viewer the dashboard with the steps left, without links', async () => {
    renderHome('Metro Fitness'); // Viewer, onboarding in progress
    expect(await screen.findByText('Finish setting up your business')).toBeTruthy();
    expect(screen.getByText(/Setting up this business is not finished yet/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Continue/ })).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('links the next steps the member can do, once onboarding is finished', async () => {
    const business = renderHome('Sunrise Dental'); // Owner, finished
    expect(await screen.findByText('Add your what makes you different')).toBeTruthy();
    const links = screen.getAllByRole('link', { name: /Add it/ });
    expect(links[0]?.getAttribute('href')).toBe(`/b/${business.id}/brain`);
    expect(screen.getByRole('link', { name: /Connect/ }).getAttribute('href')).toBe(
      `/b/${business.id}/settings/connections`,
    );
    expect(screen.getByText('Nothing to report yet')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
