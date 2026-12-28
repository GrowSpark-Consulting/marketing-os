import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUsageProvider } from '@/components/ai';
import { createCampaignsEndpoints, type CampaignStepBodies } from '@/lib/api/endpoints-campaigns';
import { aiHandlers } from '@/mocks/ai';
import { campaignPublishingHandlers } from '@/mocks/campaign-publishing';
import { campaignHandlers, mockCampaignDrafts } from '@/mocks/campaigns';
import {
  connectionHandlers,
  getMockMetaAssets,
  resetMockConnections,
  setMockMetaAssets,
} from '@/mocks/connections';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { spendLimitHandlers } from '@/mocks/spend-limits';
import { businessOf, renderInBusiness, signInAs } from '@/test/mock-business';
import { CampaignDraftPage } from './[draftId]/campaign-draft-page';
import { CampaignsPage } from './campaigns-page';

vi.setConfig({ testTimeout: 15_000 });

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
  ...campaignHandlers,
  ...campaignPublishingHandlers,
);
/** Every step saved, as sent. */
let saves: { step: string; body: unknown }[] = [];
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    const step = /\/steps\/(\w+)$/.exec(request.url)?.[1];
    if (request.method === 'PATCH' && step !== undefined) {
      void request
        .clone()
        .json()
        .then((body: unknown) => saves.push({ step, body }));
    }
  });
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
  saves = [];
});
const api = createCampaignsEndpoints(mockGetToken);
const SUNRISE = 'Sunrise Dental';
const setup = () => userEvent.setup({ delay: null });

const FULL_CAMPAIGN: CampaignStepBodies['campaign'] = {
  name: 'Implants',
  goal: 'leads',
  specialAdCategories: ['none'],
  budgetType: 'daily',
};

async function newDraft(): Promise<{ businessId: string; id: string }> {
  const businessId = businessOf(db, SUNRISE).id;
  const { id } = await api.createDraft(businessId, {}, crypto.randomUUID());
  return { businessId, id };
}
const open = (id: string, step: 'campaign' | 'ad_set' = 'campaign') =>
  renderInBusiness(
    db,
    SUNRISE,
    <AiUsageProvider businessId={businessOf(db, SUNRISE).id} locale="en-IN">
      <CampaignDraftPage draftId={id} initialStep={step} />
    </AiUsageProvider>,
  );

describe('campaigns list', () => {
  it('starts a campaign and opens it', async () => {
    const user = setup();
    const business = renderInBusiness(db, SUNRISE, <CampaignsPage />);
    expect(await screen.findByText('No drafts')).toBeTruthy();
    await user.dblClick(screen.getByRole('button', { name: 'New campaign' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledTimes(1);
    });
    const { data } = await api.listDrafts(business.id);
    expect(data).toHaveLength(1);
    expect(router.push).toHaveBeenCalledWith(`/b/${business.id}/ads/${data[0]?.id ?? ''}`);
  });

  it('sends people to Connected accounts when no ad account is chosen', async () => {
    const user = setup();
    const businessId = businessOf(db, SUNRISE).id;
    const all = getMockMetaAssets(businessId);
    setMockMetaAssets(businessId, {
      ...all,
      assets: all.assets.map((asset) => ({ ...asset, selected: false })),
    });
    renderInBusiness(db, SUNRISE, <CampaignsPage />);
    await user.click(await screen.findByRole('button', { name: 'New campaign' }));
    expect(await screen.findByText(/No working ad account is chosen/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open connected accounts' })).toBeTruthy();
  });

  it('deletes a draft after a question', async () => {
    const user = setup();
    await newDraft();
    renderInBusiness(db, SUNRISE, <CampaignsPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete Campaign without a name' }));
    expect(mockCampaignDrafts(db)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Delete draft' }));
    expect(await screen.findByText('No drafts')).toBeTruthy();
    expect(mockCampaignDrafts(db)).toHaveLength(0);
  });

  it('lets a Viewer only look', async () => {
    await newDraft();
    signInAs(db, 'meera@example.com');
    renderInBusiness(db, SUNRISE, <CampaignsPage />);
    expect(await screen.findByRole('link', { name: 'Campaign without a name' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New campaign' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  });
});

describe('wizard, step 1', () => {
  it('shows what is missing after Next, then saves only the changes and opens step 2', async () => {
    const user = setup();
    const { businessId, id } = await newDraft();
    open(id);
    const next = await screen.findByRole('button', { name: 'Next' });
    // Nothing is preselected: the ad category is the advertiser's own declaration.
    for (const box of screen.getAllByRole<HTMLInputElement>('checkbox')) {
      expect(box.checked).toBe(false);
    }
    expect(screen.queryByText('Give the campaign a name.')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /WhatsApp chats/ }).disabled).toBe(
      true,
    );

    await user.click(next);
    expect(await screen.findByText('Give the campaign a name.')).toBeTruthy();
    expect(saves).toEqual([{ step: 'campaign', body: {} }]);

    await user.type(screen.getByLabelText(/Campaign name/), 'Implants');
    await user.click(screen.getByRole('radio', { name: 'Get leads' }));
    await user.click(screen.getByRole('checkbox', { name: 'None of these' }));
    await user.click(screen.getByRole('radio', { name: /Per day/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { name: 'Audience' })).toBeTruthy();
    expect(saves[1]).toEqual({ step: 'campaign', body: FULL_CAMPAIGN });
    expect((await api.getDraft(businessId, id)).steps.campaign.status).toBe('valid');
  });

  it('keeps "None of these" apart from the categories', async () => {
    const user = setup();
    const { id } = await newDraft();
    open(id);
    const none = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'None of these' });
    await user.click(none);
    await user.click(screen.getByRole('checkbox', { name: /Housing/ }));
    expect(none.checked).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saves).toEqual([{ step: 'campaign', body: { specialAdCategories: ['housing'] } }]);
    });
  });

  it('keeps the changes when a save fails', async () => {
    const user = setup();
    const { id } = await newDraft();
    open(id);
    await user.type(await screen.findByLabelText(/Campaign name/), 'Implants');
    server.use(http.patch('*/steps/campaign', () => HttpResponse.error()));
    await user.click(screen.getByRole('button', { name: /2\. Audience and budget/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Campaign name/).value).toBe('Implants');
    expect(screen.getByText('Not saved yet')).toBeTruthy();
  });

  it('says so when the campaign does not exist or belongs to another business', async () => {
    open('01950000-0000-7000-8000-00000000ffff');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });
});

describe('wizard, step 2', () => {
  async function campaignReady(part: object = {}) {
    const draft = await newDraft();
    await api.saveStep(draft.businessId, draft.id, 'campaign', { ...FULL_CAMPAIGN, ...part });
    saves = [];
    return draft;
  }

  it('picks a place with the keyboard, saves its key and shows the estimate', async () => {
    const user = setup();
    const { id } = await campaignReady();
    open(id, 'ad_set');
    await user.type(await screen.findByRole('combobox', { name: 'Places' }), 'chen');
    await screen.findByRole('option', { name: /Chennai/ });
    await user.keyboard('{Enter}');
    expect(
      within(screen.getByRole('list', { name: 'Chosen places' })).getByText('Chennai'),
    ).toBeTruthy();
    expect(screen.getByText(/Save this step to see/)).toBeTruthy();

    await user.type(screen.getByLabelText(/Budget per day \(INR\)/), '500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/About .* people/)).toBeTruthy();
    expect(saves).toEqual([
      {
        step: 'ad_set',
        body: {
          locations: [{ type: 'city', key: '1018395', radiusKm: null }],
          budget: { amountMinor: 50000, currency: 'INR' },
        },
      },
    ]);
    // A warning, not a problem: the step is done.
    expect(screen.getByText(/Set a monthly spend limit/)).toBeTruthy();
    expect(
      within(screen.getByRole('button', { name: /2\. Audience and budget/ })).getByText('Done'),
    ).toBeTruthy();
  });

  it('puts a broken rule next to its field, and hides it once the field changes', async () => {
    const user = setup();
    const { businessId, id } = await campaignReady();
    await api.saveStep(businessId, id, 'ad_set', {
      locations: [{ type: 'city', key: '1018395', radiusKm: 5 }],
    });
    open(id, 'ad_set');
    expect(await screen.findByText('Choose a distance from 17 to 80 km.')).toBeTruthy();
    const distance = screen.getByLabelText('Distance around Chennai in kilometres');
    await user.clear(distance);
    await user.type(distance, '20');
    expect(screen.queryByText('Choose a distance from 17 to 80 km.')).toBeNull();
  });

  it('does not send a budget that is not an amount', async () => {
    const user = setup();
    const { id } = await campaignReady();
    open(id, 'ad_set');
    await user.type(await screen.findByLabelText(/Budget per day/), 'much');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Use an amount such as/)).toBeTruthy();
    expect(saves).toEqual([]);
  });

  it('clears places and people when a saved audience is chosen', async () => {
    const user = setup();
    const { businessId, id } = await campaignReady();
    await api.saveStep(businessId, id, 'ad_set', {
      locations: [{ type: 'country', key: 'IN' }],
      gender: 'female',
    });
    saves = [];
    open(id, 'ad_set');
    await user.click(await screen.findByRole('radio', { name: /saved in Ads Manager/ }));
    await screen.findByRole('option', { name: 'Website visitors, 30 days' });
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Saved audience' }),
      'Website visitors, 30 days',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saves).toHaveLength(1);
    });
    expect(saves[0]?.body).toEqual({
      savedAudience: { id: '23850000000000001' },
      locations: [],
      interests: [],
      gender: 'all',
      ageMin: 18,
      ageMax: 65,
    });
  });

  it('locks what a special ad category does not allow', async () => {
    const { id } = await campaignReady({ specialAdCategories: ['housing'] });
    open(id, 'ad_set');
    expect(await screen.findByText(/Facebook does not allow choosing by age/)).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Gender' }).disabled).toBe(true);
    expect(screen.queryByRole('combobox', { name: /Interests/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: /saved in Ads Manager/ })).toBeNull();
  });

  it('is read-only for a Viewer', async () => {
    const { id } = await campaignReady();
    signInAs(db, 'meera@example.com');
    open(id, 'ad_set');
    expect(await screen.findByText(/You can look at this campaign/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Budget per day/).matches(':disabled')).toBe(
      true,
    );
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });
});
