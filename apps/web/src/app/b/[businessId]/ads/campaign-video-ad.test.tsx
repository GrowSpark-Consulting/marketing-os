/** A video ad in the wizard's step 3 (Week 4 day 22): the video, its way to Facebook, its thumbnail. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenStep } from '@/components/ads/campaign-model';
import {
  CAMPAIGN_BADGES,
  PUBLISH_STEP_LABELS,
  WHAT_NEXT,
} from '@/components/ads/campaign-status-model';
import { AiUsageProvider } from '@/components/ai';
import { createCampaignsEndpoints, type CampaignStepBodies } from '@/lib/api/endpoints-campaigns';
import { putSignedUpload } from '@/lib/api/upload';
import { aiHandlers } from '@/mocks/ai';
import {
  MOCK_THUMBNAILS,
  campaignHandlers,
  mockCampaignDrafts,
  type MockCampaignDraft,
} from '@/mocks/campaigns';
import { connectionHandlers, resetMockConnections } from '@/mocks/connections';
import { resetMockDb, type MockDb } from '@/mocks/db';
import { leadFormHandlers } from '@/mocks/lead-forms';
import {
  MOCK_IMAGES,
  MOCK_VIDEOS,
  mediaHandlers,
  resetMockMedia,
  setMockMedia,
} from '@/mocks/media';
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
// The file itself goes to object storage, which has no mock (upload.test.ts covers the sending).
vi.mock('@/lib/api/upload', () => ({ putSignedUpload: vi.fn() }));
const putFile = vi.mocked(putSignedUpload);

const server = setupServer(
  ...aiHandlers,
  ...connectionHandlers,
  ...spendLimitHandlers,
  ...leadFormHandlers,
  ...mediaHandlers,
  ...campaignHandlers,
);
/** The bodies of every save of step 3, and how often the thumbnails were asked for. */
let saves: unknown[] = [];
let thumbnailReads = 0;
beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  server.events.on('request:start', ({ request }) => {
    if (request.url.endsWith('/video-thumbnails')) thumbnailReads += 1;
    if (!request.url.endsWith('/steps/ad')) return;
    const index = saves.push(null) - 1;
    void request
      .clone()
      .json()
      .then((body: unknown) => {
        saves[index] = body;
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
const api = createCampaignsEndpoints(mockGetToken);
const setup = () => userEvent.setup({ delay: null });
const { tour, welcome } = MOCK_VIDEOS;
const [first, second] = MOCK_THUMBNAILS.map(({ id }) => ({ source: 'suggested' as const, id }));
if (first === undefined || second === undefined) throw new Error('Two pictures expected');

let db: MockDb;
let businessId: string;
beforeEach(() => {
  db = resetMockDb();
  resetMockConnections();
  resetMockMedia();
  putFile.mockReset();
  businessId = businessOf(db, SUNRISE).id;
  saves = [];
  thumbnailReads = 0;
});

const VIDEO_AD: CampaignStepBodies['ad'] = {
  format: 'single_video',
  video: { mediaId: tour },
  primaryText: 'Gentle dental care for your family.',
  headline: 'Book a check-up',
  callToAction: 'sign_up',
};
function rowOf(id: string): MockCampaignDraft {
  const row = mockCampaignDrafts(db).find((draft) => draft.id === id);
  if (row === undefined) throw new Error('No such draft');
  return row;
}
type Facts = NonNullable<MockCampaignDraft['videoFacts']>;
const is = (videoStatus: Facts['videoStatus'], reason: string | null = null): Facts => ({
  videoStatus,
  reason,
});
async function newDraft(ad?: CampaignStepBodies['ad'], facts?: Facts): Promise<string> {
  const { id } = await api.createDraft(businessId, {}, crypto.randomUUID());
  if (ad) await api.saveStep(businessId, id, 'ad', ad);
  if (facts) rowOf(id).videoFacts = facts;
  saves = [];
  return id;
}
/** A saved video that Facebook has prepared, with this thumbnail. */
async function readyDraft(thumbnail: typeof first | null = null): Promise<string> {
  const id = await newDraft(VIDEO_AD, is('ready'));
  if (thumbnail) {
    await api.saveStep(businessId, id, 'ad', { video: { mediaId: tour, thumbnail } });
    saves = [];
  }
  return id;
}
function open(id: string, step: OpenStep = 'ad'): void {
  renderInBusiness(
    db,
    SUNRISE,
    <AiUsageProvider businessId={businessId} locale="en-IN">
      <CampaignDraftPage draftId={id} initialStep={step} />
    </AiUsageProvider>,
  );
}
const click = async (user: ReturnType<typeof setup>, name: string | RegExp) => {
  await user.click(await screen.findByRole('button', { name }));
};
const status = () => screen.findByRole('status', { name: 'Video on Facebook' });
/** The draft is read every 5 seconds. */
const SOON = { timeout: 8_000 };

describe('choosing a video', () => {
  it('offers ready MP4 videos, says what Facebook takes, and saves only what changed', async () => {
    const user = setup();
    const id = await newDraft();
    open(id);
    await user.click(await screen.findByRole('radio', { name: /^A video/ }));
    expect(screen.queryByRole('button', { name: 'Choose an image' })).toBeNull();
    await click(user, 'Choose a video');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/MP4.*1 second to 40 minutes.*250 pixels.*9:16.*16:9/)).toBeTruthy();
    expect(await dialog.findByRole('button', { name: 'welcome.mp4' })).toBeTruthy();
    // One the worker still prepares, and one it refused with the reason: shown, not to be chosen.
    expect(dialog.queryByRole('button', { name: 'fresh.mp4' })).toBeNull();
    expect(dialog.getByText('Being prepared…')).toBeTruthy();
    expect(dialog.getByText('This file is not a video we can read.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'clinic-tour.mp4' }));

    expect(await screen.findByText('clinic-tour.mp4')).toBeTruthy();
    // Nothing goes to Facebook before a save.
    expect((await status()).textContent).toContain('Not sent to Facebook yet');
    expect(saves).toHaveLength(0);
    await click(user, 'Save and send to Facebook');
    await waitFor(async () => {
      expect((await status()).textContent).toContain('Sending the video to Facebook…');
    });
    expect(saves).toEqual([{ format: 'single_video', video: { mediaId: tour, thumbnail: null } }]);
  });

  it('forgets the thumbnail of the video before', async () => {
    const user = setup();
    open(await readyDraft(second));
    await click(user, 'Choose another video');
    await click(user, 'welcome.mp4');
    expect((await status()).textContent).toContain('Not sent to Facebook yet');
    expect(screen.queryByRole('list', { name: 'Pictures from Facebook' })).toBeNull();
    await click(user, 'Save');
    await waitFor(() => {
      expect(saves).toEqual([{ video: { mediaId: welcome, thumbnail: null } }]);
    });
  });

  it('says what is wrong with a video that is gone, in words about a video', async () => {
    const user = setup();
    open(await newDraft({ format: 'single_video' }));
    await click(user, 'Choose a video');
    await screen.findByRole('button', { name: 'clinic-tour.mp4' });
    server.use(
      http.patch('*/steps/ad', () => {
        const issue = {
          ...{ path: 'video.mediaId', code: 'unknown_media' },
          message: 'This video is not in your media library. Choose another one.',
        };
        return HttpResponse.json(
          {
            error: {
              ...{ code: 'VALIDATION_ERROR', message: 'No', requestId: 'r' },
              details: { issues: [issue] },
            },
          },
          { status: 400 },
        );
      }),
    );
    await click(user, 'clinic-tour.mp4');
    await click(user, 'Save and send to Facebook');
    expect(await screen.findByText(/This video is not in your media library/)).toBeTruthy();
  });
});

describe('uploading a video in the wizard', () => {
  const file = new File(['not really a video'], 'new-clinic.mp4', { type: 'video/mp4' });
  const pick = async (user: ReturnType<typeof setup>) => {
    open(await newDraft({ format: 'single_video' }));
    await click(user, 'Choose a video');
    const dialog = within(await screen.findByRole('dialog'));
    await user.upload(dialog.getByLabelText('Upload files'), file);
    return dialog;
  };

  it('shows the progress, waits for the check, and then offers it', async () => {
    let finish = () => {};
    putFile.mockImplementation((_upload, _file, { onProgress } = {}) => {
      onProgress?.(0.4);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const user = setup();
    const dialog = await pick(user);
    const bar = await dialog.findByRole('progressbar', { name: /new-clinic\.mp4/ });
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    // The file itself, for the browser to stream: no copy of up to 200 MB.
    expect(putFile.mock.calls[0]?.[1]).toBe(file);
    finish();
    expect(await dialog.findByText('Uploaded')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'new-clinic.mp4' })).toBeNull();
    // The worker is done: it can be chosen without a press on Reload.
    await user.click(await dialog.findByRole('button', { name: 'new-clinic.mp4' }, SOON));
    expect(await screen.findByText('new-clinic.mp4')).toBeTruthy();
  });

  it('can be tried again after a failure', async () => {
    putFile.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    const user = setup();
    const dialog = await pick(user);
    expect(await dialog.findByText('Upload failed')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Try new-clinic.mp4 again' }));
    expect(await dialog.findByText('Uploaded')).toBeTruthy();
  });

  it('takes MP4 only', async () => {
    const user = userEvent.setup({ delay: null, applyAccept: false });
    open(await newDraft({ format: 'single_video' }));
    await click(user, 'Choose a video');
    const dialog = within(await screen.findByRole('dialog'));
    const wrong = new File(['x'], 'clip.mov', { type: 'video/quicktime' });
    await user.upload(dialog.getByLabelText('Upload files'), wrong);
    expect(await dialog.findByText('Not uploaded')).toBeTruthy();
    expect(putFile).not.toHaveBeenCalled();
  });
});

describe('the way to Facebook', () => {
  it('is followed by itself until the video is ready', async () => {
    const id = await newDraft(VIDEO_AD, is('waiting'));
    open(id);
    expect((await status()).textContent).toContain('Sending the video to Facebook…');
    expect(screen.getByText(/submit the campaign meanwhile/)).toBeTruthy();
    expect(thumbnailReads).toBe(0);
    rowOf(id).videoFacts = is('processing');
    await screen.findByText('Facebook is preparing the video…', undefined, SOON);
    rowOf(id).videoFacts = is('ready');
    await screen.findByRole('list', { name: 'Pictures from Facebook' }, SOON);
    expect((await status()).textContent).toContain('Ready');
  });

  it('goes on after a read that failed, and keeps what is typed', async () => {
    const user = setup();
    const id = await newDraft(VIDEO_AD, is('processing'));
    open(id);
    await user.type(await screen.findByLabelText(/^Headline/), ' now');
    server.use(http.get('*/campaign-drafts/:draftId', () => HttpResponse.error(), { once: true }));
    rowOf(id).videoFacts = is('ready');
    await screen.findByRole('list', { name: 'Pictures from Facebook' }, { timeout: 14_000 });
    expect(screen.getByLabelText<HTMLInputElement>(/^Headline/).value).toBe('Book a check-up now');
  });

  it('says once why it failed, and tries again with the same video', async () => {
    const user = setup();
    const own = { source: 'media' as const, mediaId: MOCK_IMAGES.clinic };
    const id = await newDraft(
      { ...VIDEO_AD, video: { mediaId: tour, thumbnail: own } },
      is('failed', 'The video is longer than 40 minutes. Choose a shorter one.'),
    );
    open(id);
    expect((await status()).textContent).toContain('Facebook could not use it');
    expect(screen.getAllByText(/longer than 40 minutes/)).toHaveLength(1);
    await click(user, 'Try again');
    await waitFor(async () => {
      expect((await status()).textContent).toContain('Sending the video to Facebook…');
    });
    expect(saves).toEqual([{ video: { mediaId: tour, thumbnail: own } }]);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('does not offer to try a deleted video again', async () => {
    const id = await newDraft(VIDEO_AD, is('failed', 'Facebook could not read it.'));
    server.use(
      http.get(`*/media/${tour}`, () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' } },
          { status: 404 },
        ),
      ),
    );
    open(id);
    expect(await screen.findByText('Deleted video')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose another video' })).toBeTruthy();
  });

  it('never puts the video file in a picture', async () => {
    open(await readyDraft(second));
    await screen.findByRole('list', { name: 'Pictures from Facebook' });
    const preview = screen.getByRole('group', { name: 'Ad preview' });
    expect(preview.querySelector('img')?.src).toBe(MOCK_THUMBNAILS[1]?.url);
    for (const picture of document.querySelectorAll('img')) {
      expect(picture.src).not.toMatch(/\.mp4/);
    }
  });
});

describe('the thumbnail', () => {
  const pictures = async () =>
    within(await screen.findByRole('list', { name: 'Pictures from Facebook' })).getAllByRole(
      'button',
    );
  const pressed = (buttons: HTMLElement[]) =>
    buttons.map((button) => button.getAttribute('aria-pressed'));

  it('starts with the one Facebook prefers, which counts only once saved', async () => {
    const user = setup();
    open(await readyDraft());
    await waitFor(async () => {
      expect(pressed(await pictures())).toEqual(['true', 'false', 'false']);
    });
    expect(saves).toHaveLength(0);
    expect(screen.getByText('Not saved yet')).toBeTruthy();
    await click(user, 'Save');
    await waitFor(() => {
      expect(saves).toEqual([{ video: { mediaId: tour, thumbnail: first } }]);
    });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('can be another one of Facebook’s', async () => {
    const user = setup();
    open(await readyDraft(first));
    const [, other] = await pictures();
    if (other === undefined) throw new Error('A second picture expected');
    await user.click(other);
    expect(pressed(await pictures())).toEqual(['false', 'true', 'false']);
    await click(user, 'Save');
    await waitFor(() => {
      expect(saves).toEqual([{ video: { mediaId: tour, thumbnail: second } }]);
    });
  });

  it('can be an own image, also before the video is ready', async () => {
    const user = setup();
    open(await newDraft(VIDEO_AD, is('processing')));
    await click(user, 'Choose from your Media Library');
    await click(user, 'clinic.jpg');
    expect(await screen.findByText(/Your own picture: clinic\.jpg/)).toBeTruthy();
    // The status of the video stays while the picture is not saved.
    expect((await status()).textContent).toContain('Facebook is preparing the video…');
    await click(user, 'Save');
    await waitFor(() => {
      expect(saves).toEqual([
        {
          video: {
            mediaId: tour,
            thumbnail: { source: 'media', mediaId: MOCK_IMAGES.clinic },
          },
        },
      ]);
    });
  });

  it('is asked for again when Facebook has none yet, or did not answer', async () => {
    const user = setup();
    const id = await readyDraft();
    server.use(
      http.get('*/video-thumbnails', () => HttpResponse.json({ data: [], nextCursor: null }), {
        once: true,
      }),
    );
    open(id);
    expect(await screen.findByText(/Facebook has no pictures yet/)).toBeTruthy();
    server.use(http.get('*/video-thumbnails', () => HttpResponse.error(), { once: true }));
    await click(user, 'Load the pictures again');
    expect(await screen.findByText(/Cannot reach Marketing OS/)).toBeTruthy();
    await click(user, 'Load the pictures again');
    expect(await pictures()).toHaveLength(3);
  });

  it('says so when Facebook does not offer the picture any more', async () => {
    const user = setup();
    const id = await readyDraft(first);
    open(id);
    const [, other] = await pictures();
    if (other === undefined) throw new Error('A second picture expected');
    await user.click(other);
    // The video is prepared anew meanwhile, so its old pictures are gone.
    rowOf(id).videoFacts = is('processing');
    await click(user, 'Save');
    expect(await screen.findByText(/does not offer this picture for the video/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load the pictures again' })).toBeTruthy();
  });
});

describe('a Viewer', () => {
  it('sees the video and how it is going, and can change nothing', async () => {
    const id = await readyDraft(first);
    rowOf(id).videoFacts = is('failed', 'Facebook could not read this video.');
    signInAs(db, 'meera@example.com');
    open(id);
    expect(await screen.findByText('clinic-tour.mp4')).toBeTruthy();
    expect(screen.getByText('Facebook could not read this video.')).toBeTruthy();
    expect(screen.getByText('A picture suggested by Facebook')).toBeTruthy();
    for (const name of [/Try again/, /another video/, /Media Library/, /pictures again/, /^Save/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    // The server would refuse to list them.
    expect(thumbnailReads).toBe(0);
  });

  it('is not told to submit while the video is on its way', async () => {
    const id = await newDraft(VIDEO_AD, is('processing'));
    signInAs(db, 'meera@example.com');
    open(id);
    expect((await status()).textContent).toContain('Facebook is preparing the video…');
    expect(screen.queryByText(/submit the campaign meanwhile/)).toBeNull();
  });
});

it('a submitted campaign that waits may be waiting for its video', () => {
  // One status and one step for both; which of them it is, is in the server's `statusText`.
  for (const text of [
    CAMPAIGN_BADGES.waiting_for_images.label,
    WHAT_NEXT.waiting_for_images,
    PUBLISH_STEP_LABELS.images,
  ]) {
    expect(text).toMatch(/images or (the )?video/);
  }
});

describe('the checklist', () => {
  it('has the video in place of the images', async () => {
    const user = setup();
    const id = await newDraft(
      {
        ...VIDEO_AD,
        video: { mediaId: tour, thumbnail: { source: 'media', mediaId: MOCK_IMAGES.clinic } },
      },
      is('processing'),
    );
    open(id, 'review');
    const list = within(await screen.findByRole('list', { name: 'Checklist' }));
    expect(list.queryByRole('listitem', { name: 'Images' })).toBeNull();
    const video = within(list.getByRole('listitem', { name: 'Video' }));
    expect(video.getByText('Worth a look')).toBeTruthy();
    expect(video.getByText(/You can submit the campaign now/)).toBeTruthy();
    await user.click(video.getByRole('button'));
    expect((await status()).textContent).toContain('Facebook is preparing the video…');
  });

  it('stops a campaign whose video was deleted', async () => {
    const id = await readyDraft(first);
    setMockMedia(tour, { status: 'failed' });
    open(id, 'review');
    const list = within(await screen.findByRole('list', { name: 'Checklist' }));
    const video = within(list.getByRole('listitem', { name: 'Video' }));
    expect(video.getByText('Must be fixed')).toBeTruthy();
  });
});
