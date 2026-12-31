import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessProvider } from '@/components/business/business-context';
import { createEndpoints } from '@/lib/api/endpoints';
import { accountHandlers } from '@/mocks/accounts';
import { aiHandlers } from '@/mocks/ai';
import { contactHandlers } from '@/mocks/contacts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { ContactPage } from './[contactId]/contact-page';
import { ContactsPage } from './contacts-page';
import { DuplicatesPage } from './duplicates/duplicates-page';
import { ContactFieldsPage } from './fields/contact-fields-page';

// Whole pages with the seeded list (22 contacts) render slowly when the full suite runs in parallel.
vi.setConfig({ testTimeout: 15_000 });

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
// One function, as Clerk gives: a new one per render would load the page again each time.
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const server = setupServer(...accountHandlers, ...aiHandlers, ...contactHandlers);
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

async function contactIdNamed(businessId: string, name: string): Promise<string> {
  const [contact] = (await api.listContacts(businessId, { q: name })).data;
  if (!contact) throw new Error(`No contact ${name}`);
  return contact.id;
}

describe('contacts list page', () => {
  it('lists contacts, filters by tag and shows the duplicate count', async () => {
    const user = userEvent.setup({ delay: null });
    renderIn('Sunrise Dental', <ContactsPage />);
    expect(await screen.findByText('Ananya Krishnan')).toBeTruthy();
    expect(screen.getByText(/1 possible duplicate/i)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tag' }), 'Braces');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => {
      expect(screen.queryByText('Rohit Menon')).toBeNull();
    });
    // Wait for the filtered page itself: the list is empty while it loads.
    expect(await screen.findByText('Ananya Krishnan')).toBeTruthy(); // tagged Braces
  });

  it('opens filtered by ?leadStatus= (the dashboard links there)', async () => {
    renderIn('Sunrise Dental', <ContactsPage initialLeadStatus="customer" />);
    const status = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Lead status',
    });
    expect(status.value).toBe('customer');
  });

  it('adds a contact and opens it; shows the server’s phone error on the field', async () => {
    const user = userEvent.setup({ delay: null });
    const business = renderIn('Sunrise Dental', <ContactsPage />);
    await user.click(await screen.findByRole('button', { name: 'Add contact' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'New Patient');
    await user.type(within(dialog).getByLabelText(/Phone/), '+1 23');
    await user.click(within(dialog).getByRole('button', { name: 'Save contact' }));
    expect(await within(dialog).findByText(/Enter a phone number such as/)).toBeTruthy();

    await user.clear(within(dialog).getByLabelText(/Phone/));
    await user.type(within(dialog).getByLabelText(/Phone/), '98400 77777');
    await user.click(within(dialog).getByRole('button', { name: 'Save contact' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^/b/${business.id}/contacts/[0-9a-f-]{36}$`)),
      );
    });
  });

  it('offers Undo after a delete and restores the contact', async () => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    await api.deleteContact(business.id, id);
    renderIn('Sunrise Dental', <ContactsPage deletedContactId={id} />);
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/b/${business.id}/contacts/${id}`);
    });
    expect((await api.getContact(business.id, id)).id).toBe(id);
  });

  it('hides Add contact from a Viewer', async () => {
    renderIn('Metro Fitness', <ContactsPage />);
    expect(await screen.findByText('Neha Joshi')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add contact' })).toBeNull();
  });
});

describe('contact page', () => {
  it('records consent and a note, and shows them after the server confirms', async () => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Rohit Menon' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Record consent' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Channel' }), 'email');
    await user.type(screen.getByLabelText(/How and when/), 'Agreed on a call, 18 Dec');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const email = await screen.findByRole('listitem', { name: 'Email consent' });
    await waitFor(() => {
      expect(within(email).getByText('Consent given')).toBeTruthy();
    });

    await user.type(screen.getByLabelText('Add a note'), 'Prefers evening calls.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText('Prefers evening calls.')).toBeTruthy();
    expect(screen.getByText('Email consent given')).toBeTruthy();
  });

  it('deletes as an Admin and goes back to the list with Undo', async () => {
    const user = userEvent.setup({ delay: null });
    signInAs('priya@example.com'); // Admin of Sunrise Dental
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete contact' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/b/${business.id}/contacts?deleted=${id}`);
    });
  });

  it('shows Not found for another business’s contact', async () => {
    const lotus = db.businesses.find((b) => b.name === 'Lotus Yoga Studio');
    const owner = db.users.find((u) => u.email === 'anita@example.com');
    if (!lotus || !owner) throw new Error('Seed changed');
    const you = db.currentUserId;
    db.currentUserId = owner.id;
    const [foreign] = (await api.listContacts(lotus.id)).data;
    db.currentUserId = you;
    renderIn('Sunrise Dental', <ContactPage contactId={foreign?.id ?? ''} />);
    expect(await screen.findByText('Contact not found')).toBeTruthy();
  });

  it('gives an Editor edits but no Delete or Erase', async () => {
    signInAs('arjun@example.com'); // Editor
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    expect(await screen.findByRole('button', { name: 'Record consent' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erase permanently' })).toBeNull();
  });

  it('allows an Owner to permanently erase a contact and hides it immediately', async () => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);

    await user.click(await screen.findByRole('button', { name: 'Erase permanently' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Erase permanently' }));

    expect(await screen.findByText(/Erasing contact|Contact permanently erased/)).toBeTruthy();
    await expect(api.getContact(business.id, id)).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ['failed', 'Could not finish erasing'],
    ['gone', 'The erase is not confirmed yet'],
  ])('never calls a %s erase done', async (outcome, title) => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    server.use(
      http.get('*/api/v1/businesses/:businessId/jobs/:jobId', ({ params }) =>
        outcome === 'failed'
          ? HttpResponse.json({
              id: params.jobId,
              name: 'contacts.erase',
              state: 'failed',
              attempts: 5,
              createdAt: '2026-12-24T09:00:00.000Z',
              finishedAt: '2026-12-24T09:01:00.000Z',
              failureCode: 'INTERNAL',
              result: null,
            })
          : HttpResponse.json(
              { error: { code: 'NOT_FOUND', message: 'Not found.', requestId: 'r' } },
              { status: 404 },
            ),
      ),
    );
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    await user.click(await screen.findByRole('button', { name: 'Erase permanently' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Erase permanently' }),
    );
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText(/quote this reference/)).toBeTruthy();
    expect(screen.queryByText('Contact permanently erased')).toBeNull();
  });

  it('does not report a saved note as failed when only the reload fails', async () => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    const note = await screen.findByLabelText('Add a note');
    server.use(
      http.get('*/api/v1/businesses/:businessId/contacts/:contactId/timeline', () =>
        HttpResponse.json(
          { error: { code: 'SERVICE_UNAVAILABLE', message: 'Down.', requestId: 'r' } },
          { status: 503 },
        ),
      ),
    );
    await user.type(note, 'Called back');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Your change is saved');
    // The form is empty again: nothing invites a second, identical note.
    expect((note as HTMLTextAreaElement).value).toBe('');
  });
});

describe('consent history', () => {
  it('lists every record, and the new one after recording consent', async () => {
    const user = userEvent.setup({ delay: null });
    const business = businessOf('Sunrise Dental');
    const id = await contactIdNamed(business.id, 'Rohit');
    renderIn('Sunrise Dental', <ContactPage contactId={id} />);
    await user.click(await screen.findByRole('button', { name: 'Show consent history' }));
    const history = await screen.findByRole('region', { name: 'Consent history' });
    const before = await within(history)
      .findAllByRole('listitem')
      .catch(() => []);

    await user.click(screen.getByRole('button', { name: 'Record consent' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Channel' }), 'email');
    await user.type(screen.getByLabelText(/How and when/), 'Agreed on a call, 22 Dec');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(within(history).getAllByRole('listitem')).toHaveLength(before.length + 1);
    });
    expect(within(history).getByText('“Agreed on a call, 22 Dec”')).toBeTruthy();
  });
});

describe('tags and custom fields page', () => {
  it('renames and deletes a tag as the Owner', async () => {
    const user = userEvent.setup({ delay: null });
    const business = renderIn('Sunrise Dental', <ContactFieldsPage />);
    await user.click(await screen.findByRole('button', { name: 'Rename Braces' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'New name' });
    await user.clear(input);
    await user.type(input, 'Orthodontics');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('listitem', { name: 'Orthodontics' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete Orthodontics' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete tag' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('listitem', { name: 'Orthodontics' })).toBeNull();
    });
    const tags = await api.listContactTags(business.id);
    expect(tags.data.some((tag) => tag.name === 'Orthodontics')).toBe(false);
  });

  it('renames a field’s choice and moves a field', async () => {
    const user = userEvent.setup({ delay: null });
    const business = renderIn('Sunrise Dental', <ContactFieldsPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Preferred time' }));
    const dialog = screen.getByRole('dialog');
    const first = within(dialog).getByRole('textbox', { name: 'Choice 1' });
    await user.clear(first);
    await user.type(first, 'Early morning');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const field = (await api.listCustomFields(business.id)).data.find(
      (item) => item.label === 'Preferred time',
    );
    expect(field?.choices.map((choice) => choice.label)).toEqual(['Early morning', 'Evening']);

    await user.click(screen.getByRole('button', { name: 'Move Last visit up' }));
    await waitFor(async () => {
      const labels = (await api.listCustomFields(business.id)).data.map((item) => item.label);
      expect(labels.indexOf('Last visit')).toBeLessThan(labels.indexOf('Preferred time'));
    });
  });

  it('shows a Viewer the lists without changes', async () => {
    renderIn('Metro Fitness', <ContactFieldsPage />);
    expect(await screen.findByText(/custom fields used/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Rename|Edit|Delete|Move/ })).toBeNull();
  });
});

describe('duplicates page', () => {
  it('dismisses a pair as not a duplicate', async () => {
    const user = userEvent.setup({ delay: null });
    const business = renderIn('Sunrise Dental', <DuplicatesPage />);
    await user.click(await screen.findByRole('button', { name: 'Not a duplicate' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Not a duplicate' })).toBeNull();
    });
    expect((await api.getDuplicateCount(business.id)).open).toBe(0);
  });
});
