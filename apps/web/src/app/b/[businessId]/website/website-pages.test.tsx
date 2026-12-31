import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { aiHandlers } from '@/mocks/ai';
import { mediaHandlers, resetMockMedia } from '@/mocks/media';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { MOCK_GENERATION_TIMING, resetMockWebsite, websiteHandlers } from '@/mocks/website';
import { renderInBusiness, signInAs } from '@/test/mock-business';
import { PageEditor } from './[siteId]/pages/[pageId]/page-editor';
import { SitePages } from './[siteId]/site-pages';
import { WebsiteHome } from './website-home';

vi.setConfig({ testTimeout: 15_000 });

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...websiteHandlers, ...mediaHandlers, ...aiHandlers);
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

let db: MockDb;
beforeEach(() => {
  db = resetMockDb();
  resetMockWebsite();
  resetMockMedia();
  router.push.mockClear();
});

const api = createWebsiteEndpoints(mockGetToken);
const dentalId = () => db.businesses.find((b) => b.name === 'Sunrise Dental')?.id ?? '';

async function siteWithHome() {
  const site = await api.createSite(dentalId(), { name: 'Sunrise Dental' }, crypto.randomUUID());
  const home = (await api.listPages(dentalId(), site.id)).data[0];
  if (home === undefined) throw new Error('no home page');
  return { site, home };
}

describe('website screens', () => {
  it('makes a first site and opens it', async () => {
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <WebsiteHome />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Make a website' }));
    await user.type(screen.getByLabelText('Name'), 'Sunrise Dental');
    await user.click(screen.getByRole('button', { name: 'Make site' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(expect.stringMatching(/\/website\/[0-9a-f-]{36}$/));
    });
  });

  it('adds a page that goes into the menu', async () => {
    const { site } = await siteWithHome();
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <SitePages siteId={site.id} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Add a page' }));
    await user.type(screen.getByLabelText('Title'), 'About us');
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe('/about-us');
    await user.click(screen.getByRole('button', { name: 'Add page' }));
    const menu = await screen.findByRole('region', { name: 'Menu' });
    expect(await within(menu).findByText('About us')).toBeTruthy();
  });

  it('adds a banner, edits its heading and moves it below a template', async () => {
    const { site, home } = await siteWithHome();
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <PageEditor siteId={site.id} pageId={home.id} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Add a section' }));
    await user.click(screen.getByRole('button', { name: 'Banner' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const heading = screen.getByLabelText('Heading');
    await user.clear(heading);
    await user.type(heading, 'Smiles for everyone');
    await user.click(screen.getByRole('button', { name: 'Save section' }));
    expect(await screen.findByText('Smiles for everyone')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Add a section here' }));
    await user.click(screen.getByRole('button', { name: /Questions people ask/ }));
    await waitFor(async () => {
      const page = await api.getPage(dentalId(), site.id, home.id);
      expect(page.sections.map((s) => s.content.type)).toEqual(['hero', 'faq']);
    });
    await user.click(screen.getByRole('button', { name: 'Move Banner down' }));
    await waitFor(async () => {
      const page = await api.getPage(dentalId(), site.id, home.id);
      expect(page.sections.map((s) => s.content.type)).toEqual(['faq', 'hero']);
    });
  });

  it('shows a Viewer the sections without edit buttons', async () => {
    const { site, home } = await siteWithHome();
    await api.addSection(
      dentalId(),
      site.id,
      home.id,
      { draftVersion: 1, content: { type: 'hero', version: 1, heading: 'Hello' } },
      crypto.randomUUID(),
    );
    signInAs(db, 'meera@example.com');
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <PageEditor siteId={site.id} pageId={home.id} />
      </ToastProvider>,
    );
    expect(await screen.findByText('Hello')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('writes the site with AI after the credit notice', async () => {
    MOCK_GENERATION_TIMING.perPageMs = 0;
    const { site } = await siteWithHome();
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <SitePages siteId={site.id} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    await user.click(screen.getByRole('button', { name: 'Write pages' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('link', { name: 'About us' })).toBeTruthy();
    MOCK_GENERATION_TIMING.perPageMs = 800;
  });

  it('rewrites a section with AI and saves it only on Use it', async () => {
    const { site, home } = await siteWithHome();
    await api.addSection(
      dentalId(),
      site.id,
      home.id,
      { draftVersion: 1, content: { type: 'hero', version: 1, heading: 'Hello' } },
      crypto.randomUUID(),
    );
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <PageEditor siteId={site.id} pageId={home.id} />
      </ToastProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Write with AI' }));
    await user.type(screen.getByLabelText('What should change?'), 'warmer');
    await user.click(screen.getByRole('button', { name: 'Write it' }));
    await user.click(await screen.findByRole('button', { name: 'Use it' }));
    expect(await screen.findByText('Hello (warmer)')).toBeTruthy();
    const saved = await api.getPage(dentalId(), site.id, home.id);
    expect(saved.sections[0]?.content).toMatchObject({ heading: 'Hello (warmer)' });
  });

  it('publishes the site after the Owner sees what goes live', async () => {
    const { site } = await siteWithHome();
    const user = userEvent.setup();
    renderInBusiness(
      db,
      'Sunrise Dental',
      <ToastProvider>
        <SitePages siteId={site.id} />
      </ToastProvider>,
    );
    expect(await screen.findByText('Not published yet.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Put your website live?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Go live' }));
    expect(await screen.findByText('Version 1 is live.')).toBeTruthy();
  });
});
