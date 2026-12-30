import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusinessNav } from '@/components/business/business-nav';
import { PageLeadsCard } from '@/components/meta';
import { createLeadFormsEndpoints } from '@/lib/api/endpoints-lead-forms';
import { brainHandlers } from '@/mocks/brain';
import { connectionHandlers, getMockMetaAssets, resetMockConnections } from '@/mocks/connections';
import { contactHandlers } from '@/mocks/contacts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { leadFormHandlers } from '@/mocks/lead-forms';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { LeadFormsPage } from '../ads/lead-forms/lead-forms-page';
import { NewLeadFormPage } from '../ads/lead-forms/new/new-lead-form-page';
import { LeadsPage } from './leads-page';

vi.setConfig({ testTimeout: 15_000 });

const router = { push: vi.fn() };
const toast = { show: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/b/x/leads' }));
vi.mock('@/components/shell/sidebar', () => ({ useSidebar: () => ({ collapsed: false }) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => toast }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const server = setupServer(
  ...brainHandlers,
  ...connectionHandlers,
  ...contactHandlers,
  ...leadFormHandlers,
);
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
  resetMockConnections();
  router.push.mockClear();
  toast.show.mockClear();
});
const api = createLeadFormsEndpoints(mockGetToken);
const SUNRISE = 'Sunrise Dental';
const setup = () => userEvent.setup({ delay: null });

describe('leads inbox', () => {
  it('lists leads, filters them and opens one with its answers and contact', async () => {
    const user = setup();
    const business = renderInBusiness(db, SUNRISE, <LeadsPage initialLeadId={null} />);
    const table = await screen.findByRole('table', { name: 'Leads' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Contact' }), 'New contact');
    await waitFor(() => {
      expect(screen.getAllByRole('row')).toHaveLength(2);
    });
    const [lead] = (await api.listLeads(business.id, { contactOutcome: 'created' })).data;
    await user.click(screen.getByRole('button', { name: lead?.contact?.name ?? '' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('WhatsApp')).toBeTruthy();
    expect(within(dialog).getByText('Full name')).toBeTruthy();
    expect(
      within(dialog).getByRole('link', { name: 'Open the contact' }).getAttribute('href'),
    ).toBe(`/b/${business.id}/contacts/${lead?.contact?.id ?? ''}`);
  });

  it('opens the lead a notification links to, also without a contact or answers', async () => {
    const business = businessOf(db, SUNRISE);
    const [lead] = (await api.listLeads(business.id, { contactOutcome: 'no_contact' })).data;
    renderInBusiness(db, SUNRISE, <LeadsPage initialLeadId={lead?.id ?? ''} />);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/No contact was made/)).toBeTruthy();
    expect(within(dialog).getByText(/kept for 30 days/)).toBeTruthy();
    expect(within(dialog).queryByRole('link')).toBeNull();
  });

  it('says so when a linked lead does not exist', async () => {
    renderInBusiness(
      db,
      SUNRISE,
      <LeadsPage initialLeadId="01950000-0000-7000-8000-00000000ffff" />,
    );
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).not.toBe('');
  });
});

it('marks Meta Ads as the current menu item on the leads page', () => {
  render(<BusinessNav businessId="x" />);
  const current = screen.getAllByRole('link').filter((link) => link.hasAttribute('aria-current'));
  expect(current.map((link) => link.textContent)).toEqual(['Meta Ads']);
});

describe('lead forms', () => {
  it('gets the forms made on Facebook', async () => {
    const user = setup();
    renderInBusiness(db, SUNRISE, <LeadFormsPage />);
    expect(await screen.findByText('Free dental check-up')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Get forms from Facebook' }));
    await user.click(await screen.findByRole('button', { name: 'Get forms' }));
    expect(await screen.findByText('Enquiry form (made on Facebook)')).toBeTruthy();
    expect(screen.getByText(/never records consent/)).toBeTruthy();
  });

  it('lets a Viewer look, but not make a form', async () => {
    signInAs(db, 'meera@example.com');
    renderInBusiness(db, SUNRISE, <LeadFormsPage />);
    expect(await screen.findByText('Free dental check-up')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New lead form' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get forms from Facebook' })).toBeNull();
  });

  it('shows what is missing, then creates the form with the approved wording', async () => {
    const user = setup();
    const business = renderInBusiness(db, SUNRISE, <NewLeadFormPage />);
    const create = await screen.findByRole('button', { name: 'Create form on Facebook' });
    await user.click(create);
    expect(screen.getByText(/Give the form a name/)).toBeTruthy();
    expect(screen.getByText(/Write a title/)).toBeTruthy();

    await user.type(screen.getByLabelText(/Form name/), 'Implants');
    await user.type(screen.getByLabelText(/^Title/), 'Thank you');
    const privacy = screen.getByLabelText(/Link to your privacy policy/);
    await user.clear(privacy);
    await user.type(privacy, 'https://example.com/privacy');
    const boxes = ['Ask to send WhatsApp messages', 'Ask to send emails'].map((name) =>
      screen.getByRole<HTMLInputElement>('checkbox', { name: new RegExp(name) }),
    );
    expect(boxes.map(({ checked }) => checked)).toEqual([false, false]);
    for (const box of boxes) await user.click(box);
    await user.click(create);
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith(`/b/${business.id}/ads/lead-forms`);
    });
    const [form] = (await api.listLeadForms(business.id)).data;
    expect(form).toMatchObject({
      name: 'Implants',
      consent: {
        whatsapp: {
          text: 'Yes, Sunrise Dental may send me updates and offers on WhatsApp. I can stop anytime by replying STOP.',
        },
        email: {
          text: 'Yes, Sunrise Dental may email me updates and offers. I can unsubscribe anytime.',
        },
      },
    });
  });

  it('keeps everything typed and the same key when Facebook is not reachable', async () => {
    const user = setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post('*/lead-forms', ({ request }) => {
        keys.push(request.headers.get('Idempotency-Key'));
        return HttpResponse.json(
          { error: { code: 'SERVICE_UNAVAILABLE', message: 'Down', requestId: 'r' } },
          { status: 503 },
        );
      }),
    );
    renderInBusiness(db, SUNRISE, <NewLeadFormPage />);
    const create = await screen.findByRole('button', { name: 'Create form on Facebook' });
    await user.type(screen.getByLabelText(/Form name/), 'Implants');
    await user.type(screen.getByLabelText(/^Title/), 'Thank you');
    await user.click(create);
    expect(await screen.findByText(/The form was not created/)).toBeTruthy();
    await user.click(create);
    await waitFor(() => {
      expect(keys).toHaveLength(2);
    });
    expect(keys[0]).not.toBeNull();
    expect(keys[1]).toBe(keys[0]);
    expect(screen.getByLabelText<HTMLInputElement>(/Form name/).value).toBe('Implants');
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('leads switch of a Page', () => {
  const pages = (part: object) =>
    getMockMetaAssets('any').assets.map((asset) =>
      asset.kind === 'page' ? { ...asset, ...part } : asset,
    );

  it('explains a failure and tries again', async () => {
    const user = setup();
    const onChange = vi.fn(() => Promise.resolve());
    render(
      <PageLeadsCard
        assets={pages({ leadWebhookStatus: 'failed', leadWebhookFailure: 'page_token_missing' })}
        canEdit
        connectionUsable
        onChange={onChange}
      />,
    );
    expect(screen.getByText(/no access to this Page yet/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onChange).toHaveBeenCalledWith('01950000-0000-7000-8000-000000002001', true);
  });

  it('asks before turning leads off, and is read-only for others', async () => {
    const user = setup();
    const onChange = vi.fn(() => Promise.resolve());
    const props = {
      assets: pages({ leadWebhookStatus: 'subscribed' }),
      connectionUsable: true,
      onChange,
    };
    const { rerender } = render(<PageLeadsCard {...props} canEdit />);
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Turn off' }));
    expect(onChange).toHaveBeenCalledWith('01950000-0000-7000-8000-000000002001', false);

    rerender(<PageLeadsCard {...props} canEdit={false} />);
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(screen.getByText(/Only an Owner or Admin/)).toBeTruthy();
  });
});
