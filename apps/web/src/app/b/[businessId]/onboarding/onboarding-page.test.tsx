import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessProvider } from '@/components/business/business-context';
import { createEndpoints } from '@/lib/api/endpoints';
import { accountHandlers } from '@/mocks/accounts';
import { aiHandlers, MOCK_JOB_TIMING } from '@/mocks/ai';
import { brainHandlers } from '@/mocks/brain';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { onboardingHandlers } from '@/mocks/onboarding';
import { OnboardingPage } from './onboarding-page';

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
);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterAll(() => {
  server.close();
});

let db: MockDb;
const timing = { ...MOCK_JOB_TIMING };
beforeEach(() => {
  db = resetMockDb();
  Object.assign(MOCK_JOB_TIMING, { queuedMs: 0, runningMs: 0 });
  router.push.mockClear();
});
afterEach(() => {
  server.resetHandlers();
  Object.assign(MOCK_JOB_TIMING, timing);
});

const api = createEndpoints(() => Promise.resolve('mock-token'));
let keyCount = 0;
const key = () => `page-key-${String((keyCount += 1))}`;

function businessOf(name: string): BusinessResponse {
  const business = db.businesses.find((b) => b.name === name);
  const membership = db.memberships.find(
    (m) => m.businessId === business?.id && m.userId === db.currentUserId,
  );
  if (!business || !membership) throw new Error(`No membership in ${name}`);
  return { ...business, role: membership.role };
}

function renderPage(name: string) {
  const business = businessOf(name);
  const me: MeResponse = {
    user: { id: db.currentUserId, email: 'you@example.com', name: 'You (mock)' },
    businesses: [],
  };
  render(
    <BusinessProvider value={{ business, me, reload: () => undefined }}>
      <OnboardingPage />
    </BusinessProvider>,
  );
  return business;
}

describe('onboarding page', () => {
  it('asks the current question, offers suggestions and moves on after an answer', async () => {
    const user = userEvent.setup();
    renderPage('Green Leaf Café');
    expect(
      await screen.findByText('How would you describe your business to a new customer?'),
    ).toBeTruthy();
    // Suggestions for a describing question (from the mock AI).
    expect(
      await screen.findByText(/Green Leaf Café is a local business in Bengaluru/),
    ).toBeTruthy();

    await user.type(
      screen.getByLabelText('Description'),
      'A vegetarian café in Indiranagar with fresh breakfasts and good coffee.',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByLabelText('What you sell')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('6');
  });

  it('shows the website scan and its confirm card under the website answer', async () => {
    const business = businessOf('Green Leaf Café');
    await api.answerOnboarding(
      business.id,
      { questionId: 'website', value: 'greenleaf.example.in', given: 'typed' },
      key(),
    );
    renderPage('Green Leaf Café');
    expect(await screen.findByText('Found on greenleaf.example.in')).toBeTruthy();
    expect(screen.getByText(/We finished reading greenleaf.example.in/)).toBeTruthy();
  });

  it('says why the website could not be read again', async () => {
    const user = userEvent.setup();
    const business = businessOf('Green Leaf Café');
    await api.answerOnboarding(
      business.id,
      { questionId: 'website', value: 'greenleaf.example.in', given: 'typed' },
      key(),
    );
    const scan = {
      ...(await api.getWebsiteScan(business.id)).scan,
      state: 'failed',
      canRetry: true,
    };
    server.use(
      http.get('*/onboarding/scan', () => HttpResponse.json({ scan, found: null })),
      http.post('*/onboarding/scan/retry', () =>
        HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message: 'no',
              details: { reason: 'scan_retry_not_allowed' },
              requestId: 'r1',
            },
          },
          { status: 409 },
        ),
      ),
    );
    renderPage('Green Leaf Café');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('The website cannot be read again right now.')).toBeTruthy();
  });

  it('stops reading a scan that will not load, and reads it again on request', async () => {
    const user = userEvent.setup();
    const business = businessOf('Green Leaf Café');
    await api.answerOnboarding(
      business.id,
      { questionId: 'website', value: 'greenleaf.example.in', given: 'typed' },
      key(),
    );
    server.use(
      http.get(
        '*/onboarding/scan',
        () =>
          HttpResponse.json(
            { error: { code: 'NOT_FOUND', message: 'gone', requestId: 'r1' } },
            { status: 404 },
          ),
        { once: true },
      ),
    );
    renderPage('Green Leaf Café');
    await user.click(await screen.findByRole('button', { name: 'Check the website again' }));
    expect(await screen.findByText('Found on greenleaf.example.in')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check the website again' })).toBeNull();
  });

  it('finishes from the summary card and offers to connect accounts', async () => {
    const user = userEvent.setup();
    const business = businessOf('Green Leaf Café');
    let state = await api.getOnboarding(business.id);
    while (state.currentQuestionId !== null) {
      const id = state.currentQuestionId;
      state =
        id === 'description'
          ? await api.answerOnboarding(
              business.id,
              { questionId: id, value: 'A vegetarian café with fresh breakfasts.', given: 'typed' },
              key(),
            )
          : id === 'main_goal'
            ? await api.answerOnboarding(
                business.id,
                { questionId: id, value: 'more_leads', given: 'chip' },
                key(),
              )
            : await api.skipOnboardingQuestion(business.id, id, key());
    }
    renderPage('Green Leaf Café');
    await user.click(await screen.findByRole('button', { name: 'Confirm and finish' }));
    await user.click(await screen.findByRole('button', { name: 'Go to dashboard' }));
    expect(router.push).toHaveBeenCalledWith(`/b/${business.id}`);
  });

  it('shows the chat read-only to a Viewer', async () => {
    renderPage('Metro Fitness');
    expect(await screen.findByText("What's the name of your business?")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('says onboarding is finished and links to the Brain', async () => {
    renderPage('Sunrise Dental');
    expect(await screen.findByText('Onboarding is finished')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the Business Brain' })).toBeTruthy();
  });
});
