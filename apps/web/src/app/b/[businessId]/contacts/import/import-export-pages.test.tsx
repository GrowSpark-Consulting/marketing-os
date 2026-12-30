import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import type * as UploadModule from '@/lib/api/upload';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessProvider } from '@/components/business/business-context';
import { createEndpoints } from '@/lib/api/endpoints';
import { accountHandlers } from '@/mocks/accounts';
import { contactImportHandlers } from '@/mocks/contact-imports';
import { contactHandlers } from '@/mocks/contacts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { ContactsPage } from '../contacts-page';
import { ContactImportPage } from './contact-import-page';

// Whole pages that poll every 2 seconds (the contract's rule), with real timers.
vi.setConfig({ testTimeout: 20_000 });
const SLOW = { timeout: 8_000 };

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
// jsdom's XMLHttpRequest cannot send a File through MSW; putSignedUpload has its own tests
// (upload.test.ts). Here the same PUT goes with fetch, so mock storage still checks type and size.
vi.mock('@/lib/api/upload', async (importOriginal) => ({
  ...(await importOriginal<typeof UploadModule>()),
  putSignedUpload: async (
    upload: { url: string; method: string; headers: Record<string, string> },
    file: Blob,
  ) => {
    const response = await fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: new Uint8Array(await file.arrayBuffer()),
    });
    if (!response.ok) throw new Error('upload refused');
  },
}));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
}));

const server = setupServer(...accountHandlers, ...contactImportHandlers, ...contactHandlers);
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
  router.push.mockClear();
  router.replace.mockClear();
});

const api = createEndpoints(() => Promise.resolve('mock-token'));

function signInAs(email: string): void {
  const user = db.users.find((u) => u.email === email);
  if (!user) throw new Error(`No seeded user ${email}`);
  db.currentUserId = user.id;
}

function businessOf(name: string): BusinessResponse {
  const business = db.businesses.find((b) => b.name === name);
  const membership = db.memberships.find(
    (m) => m.businessId === business?.id && m.userId === db.currentUserId,
  );
  if (!business || !membership) throw new Error(`No membership in ${name}`);
  return { ...business, role: membership.role };
}

function renderIn(name: string, page: ReactNode): BusinessResponse {
  const business = businessOf(name);
  const me: MeResponse = {
    user: { id: db.currentUserId, email: 'you@example.com', name: 'You (mock)' },
    businesses: [],
  };
  render(
    <BusinessProvider value={{ business, me, reload: () => undefined }}>{page}</BusinessProvider>,
  );
  return business;
}

describe('contact import page', () => {
  it('uploads, maps, asks for consent with its note, imports and offers the error report', async () => {
    const user = userEvent.setup({ delay: null });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const business = renderIn('Sunrise Dental', <ContactImportPage />);

    const file = new File(['Full name,Mobile no.\nRahul,9840012345\n'], 'patients.csv', {
      type: 'text/csv',
    });
    await user.upload(screen.getByLabelText('Choose a contacts file'), file);
    expect(await screen.findByText(/Reading patients\.csv/)).toBeTruthy();
    expect(router.replace).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`/b/${business.id}/contacts/import\\?import=`)),
    );

    expect(await screen.findByText('Match the columns', {}, SLOW)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    const whatsapp = screen.getByRole('group', { name: 'WhatsApp' });
    await user.click(
      within(whatsapp).getByLabelText('Yes, they agreed, and I can show proof if asked'),
    );
    // What is saved as proof, with this business's name.
    expect(
      within(whatsapp).getByText(
        'I confirm these contacts agreed to receive WhatsApp messages from Sunrise Dental, and I can provide proof on request.',
      ),
    ).toBeTruthy();
    await user.type(
      within(whatsapp).getByLabelText('How and when did they agree?'),
      'Signed our paper form, 2026',
    );
    await user.click(
      within(screen.getByRole('group', { name: 'Email' })).getByLabelText(
        "No / not sure: don't send them marketing messages",
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Import 6 rows' }));

    expect(await screen.findByText('Import finished', {}, SLOW)).toBeTruthy();
    const counts = screen.getByText('New contacts').parentElement;
    expect(counts?.textContent).toContain('3');
    await user.click(screen.getByRole('button', { name: 'Download error report' }));
    await waitFor(() => {
      expect(click).toHaveBeenCalledTimes(1);
    });
    // The link carries the import's tag, and the list opens filtered by it.
    const seen = screen.getByRole('link', { name: 'See your contacts' }).getAttribute('href') ?? '';
    const tag = new URL(seen, 'http://localhost').searchParams.get('tag') ?? '';
    expect(tag).toMatch(/^Import \d+ \w+ \d{4}$/);
    click.mockRestore();

    const names = (
      await api.listContacts(business.id, { source: ['import'], limit: 100 })
    ).data.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Rahul Verma', 'Sneha Iyer', 'Vikram Rao']));

    cleanup();
    renderIn('Sunrise Dental', <ContactsPage initialTag={tag} />);
    expect(await screen.findByText('Rahul Verma')).toBeTruthy();
    expect(screen.queryByText('Rohit Menon')).toBeNull(); // Not imported.
  });

  it('tells a Viewer who can import', () => {
    signInAs('meera@example.com'); // Viewer of Sunrise Dental
    renderIn('Sunrise Dental', <ContactImportPage />);
    expect(screen.getByText('Ask an Owner, Admin or Editor to import contacts.')).toBeTruthy();
    expect(screen.queryByLabelText('Choose a contacts file')).toBeNull();
  });

  it("shows Not found for another business's import", async () => {
    const me = db.currentUserId;
    const lotus = db.businesses.find((b) => b.name === 'Lotus Yoga Studio');
    const member = db.memberships.find((m) => m.businessId === lotus?.id && m.userId !== me);
    if (!lotus || !member) throw new Error('No Lotus member');
    db.currentUserId = member.userId;
    const created = await api.createContactImport(
      lotus.id,
      { fileName: 'lotus.csv', contentType: 'text/csv', sizeBytes: 10 },
      'lotus-import',
    );
    db.currentUserId = me;
    renderIn('Sunrise Dental', <ContactImportPage importId={created.import.id} />);
    // The same 404 as a missing import: nothing about the other business is shown.
    expect((await screen.findByRole('alert')).textContent).toMatch(/not found|no longer/i);
    expect(screen.queryByText('lotus.csv')).toBeNull();
  });
});

describe('contact export', () => {
  it('exports the list for an Owner and shows the download link', async () => {
    const user = userEvent.setup({ delay: null });
    renderIn('Sunrise Dental', <ContactsPage />);
    expect(await screen.findByRole('link', { name: 'Import contacts' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    const link = await screen.findByRole('link', { name: /^Download contacts-.*\.csv$/ }, SLOW);
    expect(link.getAttribute('href')).toMatch(/__mock-downloads\//);
  });

  it('keeps following the export through a moment without the API', async () => {
    const user = userEvent.setup({ delay: null });
    server.use(
      http.get(
        '*/api/v1/businesses/:businessId/contacts/exports/:exportId',
        () =>
          HttpResponse.json(
            { error: { code: 'SERVICE_UNAVAILABLE', message: 'Down.', requestId: 'req-503' } },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    renderIn('Sunrise Dental', <ContactsPage />);
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByRole('link', { name: /^Download contacts-/ }, SLOW)).toBeTruthy();
  });

  it('gives an Editor Import but not Export', async () => {
    signInAs('arjun@example.com'); // Editor of Sunrise Dental
    renderIn('Sunrise Dental', <ContactsPage />);
    expect(await screen.findByRole('link', { name: 'Import contacts' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
  });

  it('shows 503 SERVICE_UNAVAILABLE when storage is not configured on export or import', async () => {
    const user = userEvent.setup({ delay: null });
    server.use(
      http.post('*/api/v1/businesses/:businessId/contacts/exports', () =>
        HttpResponse.json(
          {
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Storage is not configured.',
              requestId: 'req-503',
            },
          },
          { status: 503 },
        ),
      ),
    );
    renderIn('Sunrise Dental', <ContactsPage />);
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect((await screen.findByRole('alert')).textContent).toContain('temporarily unavailable');
  });

  it('lists import and export history via GET /imports and GET /exports', async () => {
    const business = businessOf('Sunrise Dental');
    const created = await api.createContactImport(
      business.id,
      { fileName: 'history.csv', contentType: 'text/csv', sizeBytes: 12 },
      'history-import',
    );
    const importsList = await api.listContactImports(business.id);
    expect(importsList.data.some((i) => i.id === created.import.id && i.preview === null)).toBe(
      true,
    );

    const exp = await api.createContactExport(business.id, {}, 'history-export');
    const exportsList = await api.listContactExports(business.id);
    expect(exportsList.data.some((e) => e.id === exp.id)).toBe(true);
  });
});
