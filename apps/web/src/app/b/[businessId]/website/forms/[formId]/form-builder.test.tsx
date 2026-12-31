import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { createWebsiteEndpoints } from '@/lib/api/endpoints-website';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { resetMockWebsite, seedMockFormSubmissions, websiteHandlers } from '@/mocks/website';
import { renderInBusiness, signInAs } from '@/test/mock-business';
import { STARTER_FORM, WebsiteForms } from '../website-forms';
import { FormBuilder, draftProblems, newFieldId, type FormDraft } from './form-builder';

vi.setConfig({ testTimeout: 15_000 });

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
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
  push.mockReset();
});

const api = createWebsiteEndpoints(mockGetToken);
const dentalId = () => db.businesses.find((b) => b.name === 'Sunrise Dental')?.id ?? '';

function render(node: React.ReactNode) {
  renderInBusiness(db, 'Sunrise Dental', <ToastProvider>{node}</ToastProvider>);
}

describe('forms list', () => {
  it('makes a starter form and opens it', async () => {
    const user = userEvent.setup();
    render(<WebsiteForms />);
    expect(await screen.findByText('No forms yet')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'New form' })[0] as HTMLElement);
    await waitFor(() => {
      expect(push).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^/b/${dentalId()}/website/forms/[0-9a-f-]+$`)),
      );
    });
  });
});

describe('form builder', () => {
  it('adds a question, turns on WhatsApp consent with our wording, and saves', async () => {
    const form = await api.createForm(dentalId(), STARTER_FORM, crypto.randomUUID());
    const user = userEvent.setup();
    render(<FormBuilder formId={form.id} />);
    expect(await screen.findByRole('heading', { name: 'Contact us' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Add a question' }));
    const third = screen.getByLabelText('Question 3');
    await user.clear(third);
    await user.type(third, 'Preferred time');
    const answerTypes = screen.getAllByLabelText('Answer type');
    await user.selectOptions(answerTypes[2] as HTMLElement, 'choice');
    const options = screen.getByLabelText('Options, one per line');
    await user.clear(options);
    await user.type(options, 'Morning{enter}Evening');

    await user.click(screen.getByLabelText('Ask for consent to send WhatsApp messages'));
    expect(screen.getByText(/Sunrise Dental may send me updates and offers on WhatsApp/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Save form' }));
    await waitFor(async () => {
      const saved = await api.getForm(dentalId(), form.id);
      expect(saved.version).toBe(2);
      expect(saved.fields.map((f) => f.label)).toEqual(['Your name', 'Phone number', 'Preferred time']);
      expect(saved.fields[2]).toMatchObject({ type: 'choice', options: ['Morning', 'Evening'] });
      expect(saved.consents.map((c) => c.channel)).toEqual(['whatsapp']);
    });
  });

  it('says what to fix before saving a form without phone or email', async () => {
    const form = await api.createForm(dentalId(), STARTER_FORM, crypto.randomUUID());
    const user = userEvent.setup();
    render(<FormBuilder formId={form.id} />);
    const saveAs = (await screen.findAllByLabelText('Save the answer as'))[1] as HTMLElement;
    await user.selectOptions(saveAs, 'none');
    await user.click(screen.getByRole('button', { name: 'Save form' }));
    expect(
      within(screen.getByRole('alert')).getByText(
        'Ask for a phone number or an email address, or no contact can be made.',
      ),
    ).toBeTruthy();
    expect((await api.getForm(dentalId(), form.id)).version).toBe(1);
  });

  it('shows submissions with their source and result', async () => {
    const form = await api.createForm(dentalId(), STARTER_FORM, crypto.randomUUID());
    seedMockFormSubmissions(dentalId(), [
      {
        id: crypto.randomUUID(),
        formId: form.id,
        siteId: crypto.randomUUID(),
        pagePath: '/offers/check-up',
        answers: [{ fieldId: 'name', label: 'Your name', value: 'Asha Rao' }],
        consents: ['whatsapp'],
        outcome: 'created',
        contactId: crypto.randomUUID(),
        spamReason: null,
        utm: { source: 'facebook', medium: 'paid', campaign: 'winter', content: null, term: null },
        createdAt: new Date().toISOString(),
      },
    ]);
    render(<FormBuilder formId={form.id} />);
    expect(await screen.findByText('Asha Rao')).toBeTruthy();
    expect(screen.getByText('facebook · paid · winter')).toBeTruthy();
    expect(screen.getByText('New contact')).toBeTruthy();
    expect(screen.getByText('Consent: WhatsApp')).toBeTruthy();
  });

  it('lets a Viewer read the form without editing', async () => {
    const form = await api.createForm(dentalId(), STARTER_FORM, crypto.randomUUID());
    signInAs(db, 'meera@example.com');
    render(<FormBuilder formId={form.id} />);
    expect(await screen.findByRole('heading', { name: 'Contact us' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save form' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a question' })).toBeNull();
  });

  it('makes keys and finds problems like the server', () => {
    expect(newFieldId('Your e-mail?', ['your_e_mail'])).toBe('your_e_mail_2');
    expect(newFieldId('123', [])).toBe('question');
    const draft: FormDraft = {
      name: ' ',
      fields: [
        { id: 'a', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
        { id: 'b', label: 'Phone again', type: 'phone', required: false, contactField: 'phone' },
        { id: 'c', label: 'Pick', type: 'choice', required: false, options: [' '], contactField: null },
      ],
      consentChannels: [],
      submitLabel: 'Send',
      successMessage: 'Thanks',
      continueOnWhatsapp: null,
    };
    expect(draftProblems(draft)).toEqual([
      'Give the form a name.',
      'A "Choose one" question needs at least one option.',
      'Two questions go to the same contact field.',
    ]);
  });
});
