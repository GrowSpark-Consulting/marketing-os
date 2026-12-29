/** Submitting a campaign from the wizard's review (Week 3 day 19). */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai';
import { API_BASE_URL } from '@/lib/api/client';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { createConnectionsEndpoints } from '@/lib/api/endpoints-connections';
import { aiHandlers } from '@/mocks/ai';
import { getMockApprovals } from '@/mocks/approvals';
import {
  campaignPublishingHandlers,
  getMockCampaigns,
  settleCampaigns,
} from '@/mocks/campaign-publishing';
import { campaignHandlers, mockCampaignDrafts } from '@/mocks/campaigns';
import {
  connectionHandlers,
  getMockMetaAssets,
  resetMockConnections,
  setMockMetaAssets,
} from '@/mocks/connections';
import { resetMockDb, uuidv7, type MockDb } from '@/mocks/db';
import { getMockLeadForms, leadFormHandlers } from '@/mocks/lead-forms';
import { MOCK_IMAGES, mediaHandlers, resetMockMedia } from '@/mocks/media';
import { getMockNotifications } from '@/mocks/notifications';
import { spendLimitHandlers } from '@/mocks/spend-limits';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { CampaignDraftPage } from './[draftId]/campaign-draft-page';

vi.setConfig({ testTimeout: 20_000 });
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/b/x/ads' }));
const mockGetToken = () => Promise.resolve('mock-token');
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ getToken: mockGetToken, isSignedIn: true }),
  useReverification: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const server = setupServer(
  ...aiHandlers,
  ...connectionHandlers,
  ...spendLimitHandlers,
  ...leadFormHandlers,
  ...mediaHandlers,
  ...campaignHandlers,
  ...campaignPublishingHandlers,
);
/** Every submit, as sent. */
let submits: { key: string | null; body: unknown }[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    if (!request.url.endsWith('/submit')) return;
    const entry = { key: request.headers.get('Idempotency-Key'), body: null as unknown };
    submits.push(entry);
    void request
      .clone()
      .json()
      .then((body: unknown) => {
        entry.body = body;
      });
  });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const SUNRISE = 'Sunrise Dental';
const AD_ACCOUNT = '01950000-0000-7000-8000-000000001001';
const api = createCampaignsEndpoints(mockGetToken);
const connections = createConnectionsEndpoints(mockGetToken);
const setup = () => userEvent.setup({ delay: null });

let db: MockDb;
let businessId: string;
beforeEach(async () => {
  db = resetMockDb();
  resetMockConnections();
  resetMockMedia();
  router.push.mockClear();
  submits = [];
  businessId = businessOf(db, SUNRISE).id;
  await connections.setSpendLimit(businessId, AD_ACCOUNT, {
    limit: { amountMinor: 5_000_000, currency: 'INR' },
  });
});

/** A draft with nothing missing. */
async function fullDraft(budgetMinor = 50_000): Promise<string> {
  const { id } = await api.createDraft(businessId, {}, crypto.randomUUID());
  await api.saveStep(businessId, id, 'campaign', {
    name: 'Implants',
    goal: 'leads',
    specialAdCategories: ['none'],
    budgetType: 'daily',
  });
  await api.saveStep(businessId, id, 'ad_set', {
    locations: [{ type: 'country', key: 'IN' }],
    budget: { amountMinor: budgetMinor, currency: 'INR' },
  });
  await api.saveStep(businessId, id, 'ad', {
    format: 'single_image',
    cards: [{ mediaId: MOCK_IMAGES.clinic }],
    primaryText: 'Gentle dental care for your family.',
    headline: 'Book a check-up',
    callToAction: 'sign_up',
  });
  await api.saveStep(businessId, id, 'lead_collection', {
    method: 'instant_form',
    leadFormId: getMockLeadForms(db, businessId)[0]?.id ?? null,
  });
  return id;
}
/** Submits the draft as it is now, without the page. */
async function submitNow(id: string) {
  const { version } = await api.getDraft(businessId, id);
  if (version === undefined) throw new Error('The draft has no version');
  return api.submitDraft(businessId, id, { version }, crypto.randomUUID());
}
const open = (id: string) =>
  renderInBusiness(
    db,
    SUNRISE,
    <AiUsageProvider businessId={businessId} locale="en-IN">
      <CampaignDraftPage draftId={id} initialStep="review" />
    </AiUsageProvider>,
  );
/** The first page of a run is slow to draw on a busy machine. */
const submitButton = () =>
  screen.findByRole<HTMLButtonElement>('button', { name: 'Submit' }, { timeout: 5000 });
const campaignPath = (id: string | undefined) => `/b/${businessId}/ads/campaigns/${id ?? ''}`;
function refuse(reason: string, message: string, extra: object = {}): void {
  server.use(
    http.post('*/submit', () =>
      HttpResponse.json(
        { error: { code: 'CONFLICT', message, details: { reason, ...extra }, requestId: 'r' } },
        { status: 409 },
      ),
    ),
  );
}

describe('submitting', () => {
  it('submits once on a double click and opens the campaign', async () => {
    const user = setup();
    const id = await fullDraft();
    open(id);
    // The Owner approves by submitting: nobody to write a note to.
    const button = await submitButton();
    expect(screen.queryByLabelText(/Note for the approver/)).toBeNull();
    await user.dblClick(button);
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    const [campaign, ...others] = getMockCampaigns(db);
    expect(others).toHaveLength(0);
    expect(router.push).toHaveBeenCalledWith(campaignPath(campaign?.id));
    expect(submits).toHaveLength(1);
    expect(submits[0]?.key).toBeTruthy();
    // Created, then four steps saved: the version that was on the screen.
    expect(submits[0]?.body).toEqual({ version: 5 });
    expect(campaign?.selfApproved).toBe(true);
  });

  it('says that it takes a while, and cannot be pressed meanwhile', async () => {
    const user = setup();
    const id = await fullDraft();
    server.use(
      http.post('*/submit', async () => {
        await delay(300);
        return undefined;
      }),
    );
    open(id);
    await user.click(await submitButton());
    const busy = await screen.findByRole<HTMLButtonElement>('button', { name: 'Submitting…' });
    expect(busy.disabled).toBe(true);
    expect(screen.getByText(/up to|about 10 seconds/)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
  });

  it('lets an Editor write a note, and waits for an approval', async () => {
    const user = setup();
    signInAs(db, 'arjun@example.com');
    const id = await fullDraft();
    open(id);
    await user.type(await screen.findByLabelText(/Note for the approver/), '  January offer ');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    expect(submits[0]?.body).toEqual({ reason: 'January offer', version: 5 });
    const [campaign] = getMockCampaigns(db);
    expect(campaign?.status).toBe('waiting_for_approval');
    const approval = getMockApprovals(db).find(({ id: own }) => own === campaign?.approvalId);
    expect(approval).toMatchObject({
      actionType: 'meta.campaign.publish',
      status: 'pending',
      reason: 'January offer',
    });
  });

  it('sends no empty note', async () => {
    const user = setup();
    signInAs(db, 'arjun@example.com');
    open(await fullDraft());
    await user.type(await screen.findByLabelText(/Note for the approver/), '   ');
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    await waitFor(() => {
      expect(submits[0]?.body).toEqual({ version: 5 });
    });
  });

  it('is not offered to a Viewer', async () => {
    const id = await fullDraft();
    signInAs(db, 'meera@example.com');
    open(id);
    expect(await screen.findByRole('list', { name: 'Checklist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Submit|Send for approval/ })).toBeNull();
    // The server refuses it as well.
    await expect(submitNow(id)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('locks the draft and leads from it to the campaign', async () => {
    const id = await fullDraft();
    const campaign = await submitNow(id);
    open(id);
    const link = await screen.findByRole('link', { name: 'See how it is going' });
    expect(link.getAttribute('href')).toBe(campaignPath(campaign.id));
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    await expect(api.saveStep(businessId, id, 'campaign', { name: 'Other' })).rejects.toMatchObject(
      { status: 409 },
    );
  });
});

describe('when it may be submitted', () => {
  it('goes by canSubmit: a missing payment method does not stop it', async () => {
    const user = setup();
    const id = await fullDraft();
    const all = getMockMetaAssets(businessId);
    setMockMetaAssets(businessId, {
      ...all,
      assets: all.assets.map((asset) =>
        asset.kind === 'ad_account' ? { ...asset, hasPaymentMethod: false } : asset,
      ),
    });
    const { checklist } = await api.getDraft(businessId, id);
    expect(checklist).toMatchObject({ ready: false, canSubmit: true });
    open(id);
    expect(await screen.findByText(/You can submit it now/)).toBeTruthy();
    await user.click(await submitButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
  });

  it('stays closed while something else fails', async () => {
    const { id } = await api.createDraft(businessId, {}, crypto.randomUUID());
    open(id);
    expect((await submitButton()).disabled).toBe(true);
    expect(screen.getByText(/Fix what is marked/)).toBeTruthy();
  });
});

describe('when the server refuses', () => {
  it('lists what fails, with the reasons and what to do', async () => {
    const user = setup();
    open(await fullDraft());
    refuse('checklist_not_ready', 'This campaign is not ready to publish: No page.', {
      items: [
        {
          key: 'landing_page',
          label: 'Landing page',
          status: 'fail',
          reason: 'There is no page at this address.',
          nextStep: 'Check the address in step 4.',
          fixIn: 'lead_collection',
        },
      ],
    });
    await user.click(await submitButton());
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText('This campaign is not ready to publish: No page.')).toBeTruthy();
    const item = alert.getByRole('listitem').textContent;
    expect(item).toBe(
      'Landing page: There is no page at this address. Check the address in step 4.',
    );
    expect(router.push).not.toHaveBeenCalled();
    expect((await submitButton()).disabled).toBe(false);
  });

  it.each([
    ['monthly_spend_limit_exceeded', 'This would exceed your ₹5,000.00 monthly limit.', true],
    ['monthly_spend_limit_not_set', 'Set a monthly spend limit first.', true],
    ['currency_not_supported', 'We cannot publish campaigns in JPY yet.', false],
    ['draft_submitted', 'This campaign was submitted or changed at the same moment.', false],
  ])('shows the server’s message for %s', async (reason, message, limit) => {
    const user = setup();
    open(await fullDraft());
    refuse(reason, message);
    await user.click(await submitButton());
    expect(await screen.findByText(message)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    const toLimit = screen.queryByRole('button', { name: 'Open the spend limit' });
    expect(toLimit !== null).toBe(limit);
    if (toLimit !== null) {
      await user.click(toLimit);
      expect(await screen.findByLabelText(/Limit per month/)).toBeTruthy();
    }
  });

  it('submits nothing the user has not seen: a colleague’s change is shown first', async () => {
    const user = setup();
    const id = await fullDraft();
    open(id);
    const button = await submitButton();
    await delay(5);
    await api.saveStep(businessId, id, 'ad_set', {
      budget: { amountMinor: 90_000, currency: 'INR' },
    });
    await user.click(button);
    expect(
      await screen.findByText(/was changed a moment ago, and nothing was submitted/),
    ).toBeTruthy();
    expect(submits).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
    // Seen now: the second press submits it.
    await user.click(await submitButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    expect(getMockCampaigns(db)[0]?.budget.amountMinor).toBe(90_000);
  });

  it('sends the version that was on the screen, and shows the draft again when it changed', async () => {
    const user = setup();
    const id = await fullDraft();
    open(id);
    const button = await submitButton();
    // A colleague saves between the last look at the draft and the submit.
    server.use(
      http.post(
        '*/submit',
        () => {
          const row = mockCampaignDrafts(db).find((draft) => draft.id === id);
          if (row?.adSet) {
            row.adSet.data.budget = { amountMinor: 90_000, currency: 'INR' };
            row.version = 41;
          }
          return undefined;
        },
        { once: true },
      ),
    );
    await user.click(button);
    expect(await screen.findByText(/This campaign was changed since you opened it/)).toBeTruthy();
    expect(submits[0]?.body).toEqual({ version: 5 });
    expect(getMockCampaigns(db)).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();

    // The server's new number, not one counted here.
    await user.click(await submitButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    expect(submits[1]?.body).toEqual({ version: 41 });
    expect(submits[1]?.key).not.toBe(submits[0]?.key);
  });

  it('submits nothing without the version of the server, and says so', async () => {
    const user = setup();
    const id = await fullDraft();
    const { version: _missing, ...rest } = await api.getDraft(businessId, id);
    server.use(http.get('*/campaign-drafts/:draftId', () => HttpResponse.json(rest)));
    open(id);
    await user.click(await submitButton());
    expect(await screen.findByText(/could not check which version/)).toBeTruthy();
    expect(submits).toHaveLength(0);
    expect(getMockCampaigns(db)).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
    // Once the server sends it again: this press shows that version, the next one submits it.
    server.resetHandlers();
    await user.click(await submitButton());
    expect(await screen.findByText(/could not check which version/)).toBeTruthy();
    expect(submits).toHaveLength(0);
    await user.click(await submitButton());
    await waitFor(() => {
      expect(submits[0]?.body).toEqual({ version: 5 });
    });
  });

  it('submits nothing when the draft cannot be read again', async () => {
    const user = setup();
    open(await fullDraft());
    const button = await submitButton();
    server.use(http.get('*/campaign-drafts/:draftId', () => HttpResponse.error()));
    await user.click(button);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/We do not know if it was submitted/)).toBeNull();
    expect(submits).toHaveLength(0);
  });

  it('opens the campaign when someone else submitted it at the same moment', async () => {
    const user = setup();
    const id = await fullDraft();
    open(id);
    const button = await submitButton();
    const campaign = await submitNow(id);
    refuse('draft_submitted', 'This campaign was submitted at the same moment.');
    await user.click(button);
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledExactlyOnceWith(campaignPath(campaign.id));
    });
  });

  it('never calls a lost answer a success, and sends the same key again', async () => {
    const user = setup();
    open(await fullDraft());
    server.use(http.post('*/submit', () => HttpResponse.error()));
    await user.click(await submitButton());
    expect(await screen.findByText(/We do not know if it was submitted/)).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
    server.resetHandlers();
    await user.click(await submitButton());
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    expect(submits).toHaveLength(2);
    expect(submits[1]?.key).toBe(submits[0]?.key);
    expect(getMockCampaigns(db)).toHaveLength(1);
  });
});

describe('the mock API', () => {
  it('refuses a submit without a version, as the server does', async () => {
    const id = await fullDraft();
    const path = `/api/v1/businesses/${businessId}/campaign-drafts/${id}/submit`;
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        ...{ Authorization: 'Bearer mock-token', 'Content-Type': 'application/json' },
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: '{}',
    });
    expect(response.status).toBe(400);
    expect(getMockCampaigns(db)).toHaveLength(0);
  });

  it('gives the same campaign to a second submit', async () => {
    const id = await fullDraft();
    const first = await submitNow(id);
    const second = await submitNow(id);
    expect(second.id).toBe(first.id);
    expect(getMockCampaigns(db)).toHaveLength(1);
  });

  it('ends as publishing_off, tells the requester, and made nothing on Facebook', async () => {
    const { id } = await submitNow(await fullDraft());
    const [row] = getMockCampaigns(db);
    if (row?.working) row.working.since -= 60_000;
    const campaign = await api.getCampaign(businessId, id);
    expect(campaign).toMatchObject({
      status: 'publishing_off',
      inProgress: false,
      meta: { campaignId: null, adSetId: null, creativeId: null, adId: null },
      actions: { retry: true, deleteCreated: true },
    });
    expect(
      getMockNotifications(db).find(({ type }) => type === 'campaign.needs_attention')?.link,
    ).toBe(campaignPath(id));
  });

  it('opens the draft again when the approval is rejected', async () => {
    signInAs(db, 'arjun@example.com');
    const id = await fullDraft();
    const campaign = await submitNow(id);
    const approval = getMockApprovals(db).find(({ id: own }) => own === campaign.approval?.id);
    if (approval === undefined) throw new Error('No approval');
    approval.status = 'rejected';
    settleCampaigns(db, businessId);
    expect((await api.getCampaign(businessId, campaign.id)).status).toBe('not_approved');
    expect(await api.getDraft(businessId, id)).toMatchObject({
      status: 'draft',
      campaignId: null,
    });
    const again = await submitNow(id);
    expect(again.id).not.toBe(campaign.id);
  });

  it('refuses a budget over the limit, and a draft of another business', async () => {
    const over = await fullDraft(1_000_000);
    await expect(submitNow(over)).rejects.toMatchObject({
      status: 409,
      details: { reason: 'monthly_spend_limit_exceeded' },
    });
    await expect(
      api.submitDraft(businessOf(db, 'Green Leaf Café').id, over, { version: 5 }, uuidv7()),
    ).rejects.toMatchObject({ status: 404 });
  });
});
