/** The wizard's steps 3 and 4, its AI help, the checklist and the monthly spend limit (Week 3 day 18). */
import type { CampaignDraft } from '@marketing-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenStep } from '@/components/ads/campaign-model';
import { AiUsageProvider } from '@/components/ai';
import { createCampaignsEndpoints, type CampaignStepBodies } from '@/lib/api/endpoints-campaigns';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { aiHandlers, getMockAi } from '@/mocks/ai';
import { brainHandlers } from '@/mocks/brain';
import { actorFor, getMockBrain, setFieldValue } from '@/mocks/brain-state';
import { campaignHandlers, mockCampaignDrafts, type MockCampaignDraft } from '@/mocks/campaigns';
import {
  connectionHandlers,
  getMockMetaAssets,
  resetMockConnections,
  setMockMetaAssets,
} from '@/mocks/connections';
import { contactHandlers } from '@/mocks/contacts';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { getMockLeadForms, leadFormHandlers } from '@/mocks/lead-forms';
import { MOCK_IMAGES, mediaHandlers, resetMockMedia, setMockMedia } from '@/mocks/media';
import { spendLimitHandlers } from '@/mocks/spend-limits';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { CampaignDraftPage } from './[draftId]/campaign-draft-page';

vi.setConfig({ testTimeout: 20_000 });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/b/x/ads',
}));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const server = setupServer(
  ...aiHandlers,
  ...brainHandlers,
  ...contactHandlers,
  ...connectionHandlers,
  ...spendLimitHandlers,
  ...leadFormHandlers,
  ...mediaHandlers,
  ...campaignHandlers,
  // Step 4 offers the website's landing pages (day 27); none unless a test gives some.
  http.get('*/api/v1/businesses/:businessId/published-pages', () =>
    HttpResponse.json({ data: [], nextCursor: null }),
  ),
);
type Sent = { method: string; path: string; key: string | null; body: unknown };
/** Every request that changes or asks for something, as sent. */
let sent: Sent[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET') return;
    const path = new URL(request.url).pathname.split('/').slice(-2).join('/');
    const entry: Sent = {
      method: request.method,
      path,
      key: request.headers.get('Idempotency-Key'),
      body: null,
    };
    sent.push(entry);
    void request
      .clone()
      .text()
      .then((text) => {
        entry.body = text === '' ? null : (JSON.parse(text) as unknown);
      });
  });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
const AD_ACCOUNT = '01950000-0000-7000-8000-000000001001';
const { banner, clinic, logo, smile } = MOCK_IMAGES;
const api = createCampaignsEndpoints(mockGetToken);
const connections = createConnectionsEndpoints(mockGetToken);
const setup = () => userEvent.setup({ delay: null });

let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  resetMockMedia();
  businessId = businessOf(db, SUNRISE).id;
  sent = [];
});

const FULL_AD: CampaignStepBodies['ad'] = {
  format: 'single_image',
  cards: [{ mediaId: clinic }],
  primaryText: 'Gentle dental care for your family.',
  headline: 'Book a check-up',
  callToAction: 'sign_up',
};

async function newDraft(steps: Partial<CampaignStepBodies> = {}): Promise<string> {
  const { id } = await api.createDraft(businessId, {}, crypto.randomUUID());
  if (steps.campaign) await api.saveStep(businessId, id, 'campaign', steps.campaign);
  if (steps.ad_set) await api.saveStep(businessId, id, 'ad_set', steps.ad_set);
  if (steps.ad) await api.saveStep(businessId, id, 'ad', steps.ad);
  if (steps.lead_collection) {
    await api.saveStep(businessId, id, 'lead_collection', steps.lead_collection);
  }
  sent = [];
  return id;
}
function open(id: string, step: OpenStep): void {
  renderInBusiness(
    db,
    SUNRISE,
    <AiUsageProvider businessId={businessId} locale="en-IN">
      <CampaignDraftPage draftId={id} initialStep={step} />
    </AiUsageProvider>,
  );
}
function rowOf(id: string): MockCampaignDraft {
  const row = mockCampaignDrafts(db).find((draft) => draft.id === id);
  if (row === undefined) throw new Error('No such draft');
  return row;
}
const requests = (path: string) => sent.filter((request) => request.path === path);
const click = async (user: ReturnType<typeof setup>, name: string | RegExp) => {
  await user.click(await screen.findByRole('button', { name }));
};
const valueOf = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>(label).value;
const stepTab = (name: RegExp) =>
  within(screen.getByRole('navigation', { name: 'Campaign steps' })).getByRole('button', { name });

describe('step 3, the ad', () => {
  it('saves one image by its ID with only the changed fields', async () => {
    const user = setup();
    const id = await newDraft();
    open(id, 'ad');
    await user.click(await screen.findByRole('radio', { name: 'One image' }));
    await click(user, 'Choose an image');
    // Only ready JPG and PNG images are offered; the WebP is counted, not shown.
    expect(await screen.findByRole('button', { name: 'clinic.jpg' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'poster.webp' })).toBeNull();
    expect(screen.getByText(/1 image is not shown/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'clinic.jpg' }));
    await user.type(screen.getByLabelText(/Main text/), 'Gentle care.');
    await user.type(screen.getByLabelText(/^Headline/), 'Book now');
    await user.selectOptions(screen.getByLabelText(/^Button/), 'Sign up');
    const preview = screen.getByRole('group', { name: 'Ad preview' });
    for (const text of ['Gentle care.', 'Book now', 'Sign up', SUNRISE]) {
      expect(within(preview).getByText(text)).toBeTruthy();
    }
    await click(user, 'Save');
    await waitFor(() => {
      expect(within(stepTab(/3\. Ad/)).getByText('Done')).toBeTruthy();
    });
    expect(requests('steps/ad').map(({ body }) => body)).toEqual([
      {
        format: 'single_image',
        cards: [{ mediaId: clinic, headline: null, description: null }],
        primaryText: 'Gentle care.',
        headline: 'Book now',
        callToAction: 'sign_up',
      },
    ]);
    await user.type(screen.getByLabelText(/Description \(optional\)/), 'Chennai');
    await click(user, 'Save');
    await waitFor(() => {
      expect(requests('steps/ad')[1]?.body).toEqual({ description: 'Chennai' });
    });
  });

  it('builds a carousel, reorders it and keeps each image’s own texts', async () => {
    const user = setup();
    const id = await newDraft({ ad: { ...FULL_AD, format: 'carousel', cards: [] } });
    open(id, 'ad');
    await click(user, 'Add images');
    await user.click(await screen.findByRole('button', { name: 'clinic.jpg' }));
    await user.click(screen.getByRole('button', { name: 'smile.png' }));
    await click(user, 'Add 2 images');
    await user.type(screen.getByLabelText('Headline for image 1'), 'Our clinic');
    await click(user, 'Move image 1 down');
    expect(valueOf('Headline for image 2')).toBe('Our clinic');
    await click(user, 'Save');
    await waitFor(() => {
      // Always the whole list, in the order shown, and nothing else.
      expect(requests('steps/ad')[0]?.body).toEqual({
        cards: [
          { mediaId: smile, headline: null, description: null },
          { mediaId: clinic, headline: 'Our clinic', description: null },
        ],
      });
    });
    await click(user, 'Remove image 2');
    await click(user, 'Next');
    expect(await screen.findByText(/A carousel needs at least 2 images/)).toBeTruthy();
  });

  it('puts a problem at the image it is about', async () => {
    const id = await newDraft({
      ad: { ...FULL_AD, format: 'carousel', cards: [{ mediaId: clinic }, { mediaId: logo }] },
    });
    open(id, 'ad');
    const rows = within(await screen.findByRole('list', { name: 'Images of the ad' }));
    const [first, second] = rows.getAllByRole('listitem');
    if (first === undefined || second === undefined) throw new Error('Two images expected');
    expect(within(second).getByRole('alert').textContent).toContain('This image is too small');
    expect(within(first).queryByRole('alert')).toBeNull();
    // It is not on its way to Facebook, so it does not say so.
    expect(within(second).queryByText('Being sent to Facebook')).toBeNull();
  });

  it('says when an image left the library, and saves nothing', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    open(id, 'ad');
    await user.type(await screen.findByLabelText(/^Headline/), '!');
    server.use(
      http.patch('*/steps/ad', () =>
        HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Invalid.',
              details: {
                issues: [{ path: 'cards.0.mediaId', code: 'unknown_media', message: 'x' }],
              },
              requestId: 'r',
            },
          },
          { status: 400 },
        ),
      ),
    );
    await click(user, 'Save');
    expect(await screen.findByText(/no longer in your Media Library/)).toBeTruthy();
    expect(valueOf(/^Headline/)).toBe('Book a check-up!');
  });

  it('does not wait for an image on its way to Facebook', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    rowOf(id).images = { [clinic]: 'waiting' };
    open(id, 'ad');
    expect(await screen.findByText('Being sent to Facebook')).toBeTruthy();
    await click(user, 'Next');
    expect(await screen.findByText('How do people reach you?')).toBeTruthy();
  });

  it('explains a refused image and sends it again', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    rowOf(id).images = { [clinic]: 'refused' };
    open(id, 'ad');
    expect(await screen.findByText('Refused by Facebook')).toBeTruthy();
    expect(screen.getByText(/Facebook did not accept this image/)).toBeTruthy();
    await click(user, 'Send this image again');
    expect(await screen.findByText('Being sent to Facebook')).toBeTruthy();
    expect(requests('steps/ad')[0]?.body).toEqual({
      cards: [{ mediaId: clinic, headline: null, description: null }],
    });
  });

  it('warns about a long text without stopping anyone', async () => {
    const user = setup();
    const id = await newDraft({ ad: { ...FULL_AD, primaryText: 'a'.repeat(126) } });
    open(id, 'ad');
    expect(await screen.findByText(/126 characters\. Facebook may cut it off/)).toBeTruthy();
    expect(within(stepTab(/3\. Ad/)).getByText('Done')).toBeTruthy();
    await click(user, 'Next');
    expect(await screen.findByText('How do people reach you?')).toBeTruthy();
  });

  it('offers the buttons the server lists, and marks one step 4 no longer allows', async () => {
    const [form] = getMockLeadForms(db, businessId);
    const id = await newDraft({
      ad: { ...FULL_AD, callToAction: 'book_now' },
      lead_collection: { method: 'instant_form', leadFormId: form?.id ?? null },
    });
    open(id, 'ad');
    const select = await screen.findByLabelText<HTMLSelectElement>(/^Button/);
    expect(screen.getByText(/Facebook does not allow this button/)).toBeTruthy();
    expect(select.value).toBe('book_now');
    const labels = [...select.options].map(({ text }) => text);
    expect(labels).toContain('Get quote');
    expect(labels).not.toContain('Contact us');
    expect(within(stepTab(/3\. Ad/)).getByText('Needs a change')).toBeTruthy();
  });
});

describe('AI help', () => {
  it('shows three texts and fills the fields without saving', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    open(id, 'ad');
    await user.selectOptions(await screen.findByLabelText('Language'), 'Tamil');
    await user.type(screen.getByLabelText(/What should the ad say/), 'Free first visit');
    await user.dblClick(screen.getByRole('button', { name: 'Write three texts' }));
    const texts = await screen.findByRole('list', { name: 'Texts from AI' });
    expect(within(texts).getAllByRole('listitem')).toHaveLength(3);
    expect(within(texts).getAllByText('Why:')).toHaveLength(3);
    // A double click asks once.
    expect(requests(`${id}/ad-copy`)).toHaveLength(1);
    expect(requests(`${id}/ad-copy`)[0]?.body).toEqual({
      language: 'ta',
      wish: 'Free first visit',
    });

    await click(user, 'Use text 2');
    expect(valueOf(/^Headline/)).toBe('Check-up in 30 minutes');
    expect(screen.getByLabelText<HTMLSelectElement>(/^Button/).value).toBe('learn_more');
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    expect(requests('steps/ad')).toHaveLength(0);

    await click(user, 'Write three new texts');
    await waitFor(() => {
      expect(requests(`${id}/ad-copy`)).toHaveLength(2);
    });
    const [one, two] = requests(`${id}/ad-copy`);
    expect(one?.key).toBeTruthy();
    expect(two?.key).not.toBe(one?.key);
  });

  it('keeps everything usable when AI is not available', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    open(id, 'ad');
    const unavailable = (reason: string) =>
      http.post('*/ad-copy', () =>
        HttpResponse.json(
          {
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'x',
              details: { reason },
              requestId: 'r',
            },
          },
          { status: 503 },
        ),
      );
    server.use(unavailable('ai_answer_unusable'));
    await click(user, 'Write three texts');
    expect(await screen.findByText(/no usable answer this time/)).toBeTruthy();
    server.use(unavailable('ai_unavailable'));
    await click(user, 'Write three texts');
    expect(await screen.findByText(/AI is not available right now/)).toBeTruthy();
    expect(valueOf(/^Headline/)).toBe('Book a check-up');

    server.resetHandlers();
    getMockAi(db).paused = true;
    await click(user, 'Write three texts');
    expect(await screen.findByText('AI is paused, our team has been notified.')).toBeTruthy();
    getMockAi(db).paused = false;
    await click(user, 'Write three texts');
    expect(await screen.findByRole('list', { name: 'Texts from AI' })).toBeTruthy();
  });

  it('leads to the Business Brain when that is empty', async () => {
    const user = setup();
    const id = await newDraft();
    const brain = getMockBrain(db, businessId);
    setFieldValue(brain, 'profile.description', null, 'person', actorFor(db, db.currentUserId));
    open(id, 'ad');
    await click(user, 'Write three texts');
    const link = await screen.findByRole('link', { name: 'Open the Business Brain' });
    expect(link.getAttribute('href')).toBe(`/b/${businessId}/brain`);
  });

  it('sends an accepted audience exactly as it came', async () => {
    const user = setup();
    const id = await newDraft({
      ad_set: {
        locations: [{ type: 'country', key: 'IN' }],
        budget: { amountMinor: 50_000, currency: 'INR' },
      },
    });
    open(id, 'ad_set');
    await click(user, 'Suggest audiences');
    const list = await screen.findByRole('list', { name: 'Suggested audiences' });
    expect(within(list).getByText(/Your clinic treats families/)).toBeTruthy();
    expect(within(list).getByText(/does not know “Besant Nagar”/)).toBeTruthy();
    await user.type(screen.getByLabelText(/Budget per day/), '9');
    await click(user, 'Use Parents in Chennai');
    expect(await screen.findByText(/is now the audience of this campaign/)).toBeTruthy();
    expect(requests('steps/ad_set')[0]?.body).toEqual({
      locations: [{ type: 'city', key: '1018395', radiusKm: 25 }],
      ageMin: 28,
      ageMax: 50,
      gender: 'all',
      interests: [{ id: '6003107902433' }],
      savedAudience: null,
    });
    const places = screen.getByRole('list', { name: 'Chosen places' });
    expect(within(places).getByText('Chennai')).toBeTruthy();
    expect(within(places).queryByText('India')).toBeNull();
    // What was typed elsewhere is still there, unsaved.
    expect(screen.getByText('Not saved yet')).toBeTruthy();
  });

  it('checks the saved texts, and forgets the result when they change', async () => {
    const user = setup();
    const id = await newDraft({ ad: FULL_AD });
    open(id, 'ad');
    await user.type(await screen.findByLabelText(/Main text/), ' Guaranteed results.');
    await click(user, 'Save and check the texts');
    const found = await screen.findByRole('list', { name: 'What the check found' });
    expect(within(found).getByText('“Guaranteed”')).toBeTruthy();
    expect(within(found).getByText('Main text')).toBeTruthy();
    expect(within(found).getByText(/gentle treatment/)).toBeTruthy();
    expect(sent.map(({ path }) => path)).toEqual(['steps/ad', `${id}/policy-check`]);
    // Advice only.
    expect(within(stepTab(/3\. Ad/)).getByText('Done')).toBeTruthy();
    await user.type(screen.getByLabelText(/^Headline/), '!');
    expect(screen.queryByRole('list', { name: 'What the check found' })).toBeNull();
    expect(screen.getByText('The texts changed since the last check.')).toBeTruthy();
  });

  it('asks for a text before a policy check', async () => {
    const user = setup();
    const id = await newDraft();
    open(id, 'ad');
    await click(user, 'Check the texts');
    expect(await screen.findByText('Write and save the text of the ad first.')).toBeTruthy();
  });
});

describe('step 4, lead collection', () => {
  it('saves a form by its ID; WhatsApp cannot be chosen', async () => {
    const user = setup();
    const [form] = getMockLeadForms(db, businessId);
    const id = await newDraft();
    open(id, 'lead_collection');
    const whatsapp = await screen.findByRole<HTMLInputElement>('radio', { name: /WhatsApp/ });
    expect(whatsapp.disabled).toBe(true);
    await user.click(screen.getByRole('radio', { name: /form inside Facebook/ }));
    await screen.findByRole('option', { name: 'Free dental check-up' });
    await user.selectOptions(screen.getByLabelText(/^Form/), 'Free dental check-up');
    await click(user, 'Next');
    expect(await screen.findByRole('list', { name: 'Checklist' })).toBeTruthy();
    expect(requests('steps/lead_collection')[0]?.body).toEqual({
      method: 'instant_form',
      leadFormId: form?.id,
    });
  });

  it('makes a new form beside the wizard and chooses it', async () => {
    const user = setup();
    const id = await newDraft({ lead_collection: { method: 'instant_form' } });
    open(id, 'lead_collection');
    await click(user, 'Make a new form');
    const builder = await screen.findByRole('form', { name: 'New lead form' });
    // A form inside a form does not work in a browser.
    expect(builder.parentElement?.closest('form')).toBeNull();
    await user.type(within(builder).getByLabelText(/Form name/), 'Implant enquiry');
    const privacy = within(builder).getByLabelText(/Link to your privacy policy/);
    await user.type(privacy, 'https://sunrisedental.example.in/privacy');
    await user.type(within(builder).getByLabelText(/^Title/), 'Thank you');
    await user.click(within(builder).getByRole('button', { name: 'Create form on Facebook' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'New lead form' })).toBeNull();
    });
    const chosen = screen.getByLabelText<HTMLSelectElement>(/^Form/);
    expect(chosen.selectedOptions[0]?.text).toBe('Implant enquiry');
    expect(requests('steps/lead_collection')).toHaveLength(0);
    expect(screen.getByText('Not saved yet')).toBeTruthy();
  });

  it('offers the landing pages of the live website and fills the address', async () => {
    server.use(
      http.get('*/api/v1/businesses/:businessId/published-pages', () =>
        HttpResponse.json({
          data: [
            {
              siteId: '019b7400-0000-7000-8000-0000000000a1',
              siteName: 'Sunrise Dental',
              path: '/offers/check-up',
              title: 'Free check-up',
              kind: 'landing',
              url: 'https://sunrisedental.in/offers/check-up',
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    const user = setup();
    const id = await newDraft({ lead_collection: { method: 'landing_page' } });
    open(id, 'lead_collection');
    const pick = await screen.findByLabelText(/A landing page of your website/);
    await user.selectOptions(pick, 'https://sunrisedental.in/offers/check-up');
    expect(valueOf(/Address of the page/)).toBe('https://sunrisedental.in/offers/check-up');
  });

  it('refuses an address nobody can open, before sending it', async () => {
    const user = setup();
    const id = await newDraft({ lead_collection: { method: 'landing_page' } });
    open(id, 'lead_collection');
    const address = await screen.findByLabelText(/Address of the page/);
    for (const url of ['mysite.com/offer', 'http://localhost/offer', 'ftp://mysite.com']) {
      await user.clear(address);
      await user.type(address, url);
      await click(user, 'Save');
      expect(await screen.findByText(/Use the full address of a page/)).toBeTruthy();
    }
    expect(requests('steps/lead_collection')).toHaveLength(0);
  });

  it('waits visibly for a slow page and says that it did not open', async () => {
    const user = setup();
    const id = await newDraft({ lead_collection: { method: 'landing_page' } });
    open(id, 'lead_collection');
    await user.type(
      await screen.findByLabelText(/Address of the page/),
      'https://slow.clinic-site.in/offer',
    );
    await click(user, 'Save');
    expect(await screen.findByText(/opening your page to see that it works/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true);
    // Saved, but never called fine.
    expect(
      await screen.findByText(/Your landing page did not open/, undefined, { timeout: 8_000 }),
    ).toBeTruthy();
    expect(screen.queryByText(/Your landing page opens/)).toBeNull();
  });

  it('keeps the form and the address when the way changes', async () => {
    const user = setup();
    const [form] = getMockLeadForms(db, businessId);
    const id = await newDraft({
      lead_collection: {
        method: 'instant_form',
        leadFormId: form?.id ?? null,
        landingPageUrl: 'https://clinic-site.in/offer',
      },
    });
    open(id, 'lead_collection');
    await user.click(await screen.findByRole('radio', { name: /page on your website/ }));
    expect(valueOf(/Address of the page/)).toBe('https://clinic-site.in/offer');
    await click(user, 'Save');
    await waitFor(() => {
      expect(requests('steps/lead_collection')[0]?.body).toEqual({ method: 'landing_page' });
    });
    await user.click(screen.getByRole('radio', { name: /form inside Facebook/ }));
    expect(screen.getByLabelText<HTMLSelectElement>(/^Form/).selectedOptions[0]?.text).toBe(
      'Free dental check-up',
    );
  });
});

const FULL_CAMPAIGN: CampaignStepBodies['campaign'] = {
  name: 'Implants',
  goal: 'leads',
  specialAdCategories: ['none'],
  budgetType: 'daily',
};
/** A draft with nothing missing, except what a test takes away. */
async function fullDraft(part: Partial<CampaignStepBodies> = {}): Promise<string> {
  const id = await newDraft({
    campaign: FULL_CAMPAIGN,
    ad_set: {
      locations: [{ type: 'country', key: 'IN' }],
      budget: { amountMinor: 50_000, currency: 'INR' },
    },
    ad: FULL_AD,
    lead_collection: {
      method: 'instant_form',
      leadFormId: getMockLeadForms(db, businessId)[0]?.id ?? null,
    },
    ...part,
  });
  await connections.setSpendLimit(businessId, AD_ACCOUNT, {
    limit: { amountMinor: 5_000_000, currency: 'INR' },
  });
  sent = [];
  return id;
}
const item = (name: string) =>
  within(within(screen.getByRole('list', { name: 'Checklist' })).getByRole('listitem', { name }));

describe('the checklist', () => {
  it('lists what the server found, in its order, and leads to each place', async () => {
    const user = setup();
    const id = await newDraft({ campaign: FULL_CAMPAIGN });
    const draft = await api.getDraft(businessId, id);
    open(id, 'review');
    const list = await screen.findByRole('list', { name: 'Checklist' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((row) => row.getAttribute('aria-label')),
    ).toEqual(draft.checklist?.items.map(({ label }) => label));
    expect(item('Special ad category').getByText('OK')).toBeTruthy();
    expect(item('Images').getByText('Must be fixed')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Submit' }).disabled).toBe(true);

    await user.click(item('Images').getByRole('button'));
    expect(await screen.findByText('What does the ad show?')).toBeTruthy();
    await user.click(stepTab(/6\. Review/));
    await screen.findByRole('list', { name: 'Checklist' });
    await user.click(item('Monthly spend limit').getByRole('button'));
    expect(await screen.findByLabelText(/Limit per month/)).toBeTruthy();
  });

  it('can be submitted with a warning', async () => {
    const id = await fullDraft();
    open(id, 'review');
    expect(await screen.findByText('Nothing stops this campaign.')).toBeTruthy();
    expect(item('Facebook’s advertising rules').getByText('Worth a look')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Submit' }).disabled).toBe(false);
  });

  it('checks again once per press and shows the new answer', async () => {
    const user = setup();
    const id = await fullDraft({
      lead_collection: {
        method: 'landing_page',
        landingPageUrl: 'https://clinic-site.in/missing',
      },
    });
    open(id, 'review');
    await screen.findByRole('list', { name: 'Checklist' });
    expect(item('Landing page').getByText(/no page at this address/)).toBeTruthy();
    // The page is there now.
    const row = rowOf(id);
    if (row.leadCollection === null) throw new Error('Step 4 expected');
    row.leadCollection.data.landingPageUrl = 'https://clinic-site.in/offer';
    await user.dblClick(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => {
      expect(item('Landing page').getByText('Your landing page opens.')).toBeTruthy();
    });
    expect(requests(`${id}/checklist`)).toHaveLength(1);
  });

  it('says why checking again failed', async () => {
    const user = setup();
    const id = await fullDraft();
    open(id, 'review');
    server.use(http.post('*/checklist', () => HttpResponse.error()));
    await click(user, 'Check again');
    expect(await screen.findByText(/Cannot reach Marketing OS/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Checklist' })).toBeTruthy();
  });

  it('sends people to Connected accounts for what is on Facebook', async () => {
    const id = await fullDraft();
    const all = getMockMetaAssets(businessId);
    setMockMetaAssets(businessId, {
      ...all,
      assets: all.assets.map((asset) =>
        asset.kind === 'ad_account' ? { ...asset, hasPaymentMethod: false } : asset,
      ),
    });
    open(id, 'review');
    await screen.findByRole('list', { name: 'Checklist' });
    const link = item('Payment method').getByRole('link');
    expect(link.getAttribute('href')).toBe(`/b/${businessId}/settings/connections`);
    expect(screen.getByText(/Press Refresh in/)).toBeTruthy();
  });

  it('is read-only for a Viewer', async () => {
    const id = await fullDraft();
    signInAs(db, 'meera@example.com');
    open(id, 'review');
    expect(await screen.findByRole('list', { name: 'Checklist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
  });
});

describe('steps 3 and 4 for a Viewer', () => {
  it('show everything and change nothing', async () => {
    const id = await fullDraft();
    signInAs(db, 'meera@example.com');
    open(id, 'ad');
    const headline = await screen.findByLabelText<HTMLInputElement>(/^Headline/);
    expect(headline.value).toBe('Book a check-up');
    expect(headline.matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: /Write three/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Check the texts/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('the monthly spend limit', () => {
  const answerBudget = () => {
    setFieldValue(
      getMockBrain(db, businessId),
      'goals.monthlyAdBudget',
      '10k_25k',
      'person',
      actorFor(db, db.currentUserId),
    );
  };
  const spendSaves = () => requests(`${AD_ACCOUNT}/spend-limit`);

  it('starts from the onboarding answer, and counts only after a save', async () => {
    const user = setup();
    answerBudget();
    const id = await newDraft({
      campaign: FULL_CAMPAIGN,
      ad_set: { budget: { amountMinor: 50_000, currency: 'INR' } },
    });
    open(id, 'ad_set');
    const field = await screen.findByLabelText<HTMLInputElement>(/Limit per month/);
    expect(field.value).toBe('25000.00');
    expect(screen.getByText(/From your answer: ₹10,000 – ₹25,000/)).toBeTruthy();
    expect(screen.getByText(/Set a monthly spend limit for this ad account/)).toBeTruthy();
    expect(spendSaves()).toHaveLength(0);

    // Enter saves the limit, not the step.
    await user.type(field, '{Enter}');
    expect(await screen.findByText(/^Set on .* by You/)).toBeTruthy();
    expect(spendSaves()[0]?.body).toEqual({ limit: { amountMinor: 2_500_000, currency: 'INR' } });
    expect(requests('steps/ad_set')).toHaveLength(0);
    // The budget is checked against it at once.
    await waitFor(() => {
      expect(screen.queryByText(/Set a monthly spend limit for this ad account/)).toBeNull();
    });
  });

  it('starts empty without an answer, and refuses zero and text', async () => {
    const user = setup();
    const id = await newDraft();
    open(id, 'ad_set');
    const field = await screen.findByLabelText<HTMLInputElement>(/Limit per month/);
    expect(field.value).toBe('');
    await user.type(field, '0');
    await click(user, 'Save limit');
    expect(await screen.findByText('Set a limit above zero.')).toBeTruthy();
    await user.clear(field);
    await user.type(field, 'lots');
    await click(user, 'Save limit');
    expect(await screen.findByText(/Use an amount such as/)).toBeTruthy();
    expect(spendSaves()).toHaveLength(0);
  });

  it('shows the server’s refusal at the field', async () => {
    const user = setup();
    const id = await newDraft();
    open(id, 'ad_set');
    await user.type(await screen.findByLabelText(/Limit per month/), '20000');
    server.use(
      http.put('*/spend-limit', () =>
        HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'x',
              details: {
                issues: [{ path: 'limit.currency', code: 'other_currency', message: 'x' }],
              },
              requestId: 'r',
            },
          },
          { status: 400 },
        ),
      ),
    );
    await click(user, 'Save limit');
    expect(await screen.findByText(/in the currency of the ad account/)).toBeTruthy();
    expect(valueOf(/Limit per month/)).toBe('20000');
  });

  it('is read-only for an Editor', async () => {
    answerBudget();
    const id = await newDraft();
    signInAs(db, 'arjun@example.com');
    open(id, 'ad_set');
    expect(await screen.findByText(/Ask an Owner or Admin to set it/)).toBeTruthy();
    expect(screen.queryByLabelText(/Limit per month/)).toBeNull();
    // The step itself is the Editor's to change.
    expect(screen.getByLabelText<HTMLInputElement>(/Budget per day/).matches(':disabled')).toBe(
      false,
    );
  });
});

it('reads an image that is still being prepared without calling it ready', async () => {
  setMockMedia(banner, { status: 'processing', width: null, height: null, url: null });
  const id = await newDraft({ ad: { ...FULL_AD, cards: [{ mediaId: banner }] } });
  open(id, 'ad');
  expect(await screen.findByText(/still being prepared/)).toBeTruthy();
  const draft: CampaignDraft = await api.getDraft(businessId, id);
  expect(draft.steps.ad?.status).toBe('invalid');
});
