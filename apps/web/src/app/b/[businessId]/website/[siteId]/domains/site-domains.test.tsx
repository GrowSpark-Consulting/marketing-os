import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteDomain } from '@marketing-os/contracts';
import { ToastProvider } from '@/components/ui';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { resetMockWebsite, websiteHandlers } from '@/mocks/website';
import { renderInBusiness, signInAs } from '@/test/mock-business';
import { domainStatusText, orderedModes, SiteDomains } from './site-domains';

vi.setConfig({ testTimeout: 15_000 });

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...websiteHandlers);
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
});

const api = createWebsiteEndpoints(mockGetToken);
const dentalId = () => db.businesses.find((b) => b.name === 'Sunrise Dental')?.id ?? '';

async function publishedSite() {
  const site = await api.createSite(dentalId(), { name: 'Sunrise Dental' }, crypto.randomUUID());
  try {
    await api.publishSite(
      dentalId(),
      site.id,
      { draftVersion: site.draftVersion },
      crypto.randomUUID(),
    );
  } catch (error) {
    const summary = (error as { details?: { summary?: { version: string } } }).details?.summary;
    if (summary === undefined) throw error;
    await api.publishSite(
      dentalId(),
      site.id,
      { draftVersion: site.draftVersion, confirm: true, summaryVersion: summary.version },
      crypto.randomUUID(),
    );
  }
  return site;
}

function render(siteId: string) {
  renderInBusiness(
    db,
    'Sunrise Dental',
    <ToastProvider>
      <SiteDomains siteId={siteId} />
    </ToastProvider>,
  );
}

describe('domain screen', () => {
  it('adds a domain, shows its DNS records, checks it and puts it live after the summary', async () => {
    const site = await publishedSite();
    const user = userEvent.setup();
    render(site.id);
    await user.click(await screen.findByRole('button', { name: 'Add a domain' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Domain'), 'sunrisedental.in');
    expect(
      within(dialog).getByRole('radio', { name: /We host the whole website \(suggested/ }),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));

    expect(await screen.findByRole('heading', { name: 'sunrisedental.in' })).toBeTruthy();
    expect(screen.getByText('76.76.21.21')).toBeTruthy();
    expect(screen.getAllByText('Not found yet').length).toBe(2);
    expect(screen.queryByRole('button', { name: 'Go live' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => {
      expect(screen.getAllByText('Found').length).toBe(2);
    });
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    await user.click(await screen.findByRole('button', { name: 'Go live' }));

    const confirm = await screen.findByRole('dialog', { name: 'Put sunrisedental.in live?' });
    expect(within(confirm).getByText(/We host the whole website/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Go live' }));
    expect(await screen.findByText('Live. Visitors see your website on this domain.')).toBeTruthy();
  });

  it('shows the rewrite rules for mode 3 and refuses a private own server for mode 2', async () => {
    const site = await publishedSite();
    const user = userEvent.setup();
    render(site.id);
    await user.click(await screen.findByRole('button', { name: 'Add a domain' }));
    let dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Domain'), 'www.sunrisedental.in');
    await user.click(within(dialog).getByRole('radio', { name: /Keep your website, point/ }));
    await user.type(
      within(dialog).getByLabelText("Address of your current website's server"),
      'web.intranet.example.com',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    expect(await within(dialog).findByText(/Use a public address/)).toBeTruthy();

    await user.clear(within(dialog).getByLabelText('Domain'));
    await user.type(within(dialog).getByLabelText('Domain'), 'sunrisedental.in');
    await user.click(within(dialog).getByRole('radio', { name: /add a rewrite rule/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add domain' }));
    expect(await screen.findByText('Rewrite rule for your web developer')).toBeTruthy();
    expect(screen.getByText(/proxy_pass https:\/\/fwd--/)).toBeTruthy();
    dialog = screen.getByRole('combobox', { name: 'Your server' });
    await user.selectOptions(dialog, 'apache');
    expect(screen.getByText(/ProxyPass "\/blog"/)).toBeTruthy();
  });

  it('lets a Viewer see the domains without buttons', async () => {
    const site = await publishedSite();
    await api.addDomain(
      dentalId(),
      site.id,
      { domain: 'sunrisedental.in', mode: 'subdomain' },
      crypto.randomUUID(),
    );
    signInAs(db, 'meera@example.com');
    render(site.id);
    expect(await screen.findByRole('heading', { name: 'sunrisedental.in' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a domain' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('orders the suggested modes first and words each state', () => {
    expect(orderedModes(['folder_rewrite', 'subdomain'])).toEqual([
      'folder_rewrite',
      'subdomain',
      'full_site',
      'folder_proxy',
    ]);
    const base = { live: 'not_live', notReadyReason: null, pendingChange: null } as Pick<
      SiteDomain,
      'live' | 'notReadyReason' | 'pendingChange'
    >;
    expect(domainStatusText(base as SiteDomain)).toBe('Ready to go live.');
    expect(domainStatusText({ ...base, live: 'waiting_approval' } as SiteDomain)).toMatch(
      /approval/,
    );
  });
});
