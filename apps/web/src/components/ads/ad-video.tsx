'use client';

import type {
  AdVideoStatus,
  AdVideoThumbnail,
  AdVideoThumbnailList,
  CampaignDraft,
  MediaAsset,
} from '@marketing-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cx } from '@/lib/cx';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { describeError } from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { AdImage, AdMediaPicker, Picture, assetOf, type AdMediaMap } from './ad-media';
import { AdVideoPicker } from './ad-video-picker';
import type { StepEdits, VideoView, adView } from './campaign-model';
import type { SaveNow, StepProps } from './step-props';

/** How often the draft is read while the video is on its way (contracts campaign-ad-steps.ts). */
const VIDEO_POLL_MS = 5_000;

const STATUSES: Readonly<Record<AdVideoStatus, { label: string; tone: BadgeTone }>> = {
  waiting: { label: 'Sending the video to Facebook…', tone: 'neutral' },
  processing: { label: 'Facebook is preparing the video…', tone: 'brand' },
  ready: { label: 'Ready', tone: 'success' },
  failed: { label: 'Facebook could not use it', tone: 'danger' },
};
const onItsWay = (status: AdVideoStatus | null | undefined) =>
  status === 'waiting' || status === 'processing';

/** Reads the draft again while its video is on its way, for as long as that takes. */
export function useVideoStatus(draft: CampaignDraft, onRefresh: () => Promise<void>): void {
  const { ad } = draft.steps;
  const active =
    draft.status === 'draft' &&
    ad?.data.format === 'single_video' &&
    onItsWay(ad.data.video?.videoStatus) &&
    // A file that breaks a rule is not sent, so there is nothing to wait for.
    ad.issues.every(({ path }) => path !== 'video.mediaId');
  const [polls, setPolls] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      // A read that failed is tried again at the next turn.
      void onRefresh()
        .catch(() => undefined)
        .finally(() => {
          setPolls((count) => count + 1);
        });
    }, VIDEO_POLL_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [active, polls, onRefresh]);
}

/**
 * The pictures Facebook made from the video, once it is ready. Their addresses expire, so they are
 * read for this screen only. A Viewer may not list them.
 */
export function useVideoThumbnails(
  draftId: string,
  { format, video }: ReturnType<typeof adView>,
  readOnly: boolean,
) {
  const api = useEndpoints(createCampaignsEndpoints);
  const { business } = useBusiness();
  const wanted = !readOnly && format === 'single_video' && video?.videoStatus === 'ready';
  const { state, reload } = useApiData(
    wanted ? `ad-video-thumbnails:${business.id}:${draftId}:${video.mediaId}` : null,
    (signal) => api.listVideoThumbnails(business.id, draftId, signal),
  );
  const pictures = wanted && state.status === 'success' ? state.data.data : [];
  const chosen = video?.thumbnail;
  return {
    /** Null while there is nothing to ask for. */
    state: wanted ? state : null,
    pictures,
    reload,
    /** The address of the chosen picture, when it is one of these. */
    chosenUrl:
      chosen?.source === 'suggested'
        ? (pictures.find(({ id }) => id === chosen.id)?.url ?? null)
        : null,
  };
}
type Thumbnails = ReturnType<typeof useVideoThumbnails>;

export type AdVideoFieldsProps = Pick<StepProps<'ad'>, 'problems' | 'readOnly' | 'saving'> & {
  video: VideoView | null;
  thumbnails: Thumbnails;
  media: AdMediaMap;
  onEdit: (part: StepEdits['ad']) => void;
  onPicked: (assets: readonly MediaAsset[]) => void;
  onSave: () => Promise<boolean>;
  onSaveNow: SaveNow<'ad'>;
};

/** The video of the ad, how it gets to Facebook, and the picture shown before it plays. */
export function AdVideoFields(props: AdVideoFieldsProps) {
  const { video, media, problems, readOnly, saving, onEdit, onPicked } = props;
  const { business } = useBusiness();
  const [picking, setPicking] = useState(false);
  const problem = problems['video.mediaId'] ?? problems.video;
  return (
    <>
      <section aria-label="Video" className="flex flex-col gap-3">
        <h3 className="text-body font-semibold text-fg">Video</h3>
        {video !== null && <ChosenVideo {...props} video={video} problem={problem} />}
        {video === null && problem !== undefined && <Problem text={problem} />}
        {!readOnly && (
          <Button
            className="self-start"
            disabled={saving}
            onClick={() => {
              setPicking(true);
            }}
          >
            {video === null ? 'Choose a video' : 'Choose another video'}
          </Button>
        )}
      </section>
      {video !== null && <ThumbnailFields {...props} video={video} media={media} />}
      <AdVideoPicker
        businessId={business.id}
        locale={business.locale}
        open={picking}
        onClose={() => {
          setPicking(false);
        }}
        onPick={(asset) => {
          onPicked([asset]);
          // The picture belongs to the video before. The same video again changes nothing.
          if (asset.id !== video?.mediaId) {
            onEdit({ video: { mediaId: asset.id, thumbnail: null } });
          }
          setPicking(false);
        }}
      />
    </>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" className="text-caption text-danger">
      {text}
    </p>
  );
}

function ChosenVideo({
  video,
  media,
  problem,
  readOnly,
  saving,
  onSave,
  onSaveNow,
}: AdVideoFieldsProps & { video: VideoView; problem: string | undefined }) {
  const { mediaId, thumbnail, videoStatus, reason } = video;
  const found = media.get(mediaId);
  const failed = videoStatus === 'failed';
  // The issue of a failed video is its reason, and it is hidden while the thumbnail is being changed.
  const wrong = problem ?? (failed ? (reason ?? undefined) : undefined);
  const details = [
    video.durationMs === null ? null : lengthText(video.durationMs),
    video.width === null || video.height === null
      ? null
      : `${String(video.width)} × ${String(video.height)} pixels`,
  ].filter((part) => part !== null);
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="max-w-full truncate text-body text-fg">
        {assetOf(found)?.fileName ??
          (found === 'missing'
            ? 'Deleted video'
            : found === 'unknown'
              ? 'Video from your Media Library'
              : 'Loading…')}
      </p>
      {details.length > 0 && <p className="text-caption text-fg-subtle">{details.join(' · ')}</p>}
      <p role="status" aria-label="Video on Facebook">
        {videoStatus === null ? (
          <Badge>Not sent to Facebook yet</Badge>
        ) : (
          // A video that breaks a rule is not sent, so "sending" would be wrong.
          !(onItsWay(videoStatus) && problem !== undefined) && (
            <Badge tone={STATUSES[videoStatus].tone}>{STATUSES[videoStatus].label}</Badge>
          )
        )}
      </p>
      {wrong !== undefined && <Problem text={wrong} />}
      {!readOnly && onItsWay(videoStatus) && problem === undefined && (
        <p className="text-caption text-fg-subtle">
          This can take some minutes. You can go on and submit the campaign meanwhile: it waits for
          the video by itself.
        </p>
      )}
      {!readOnly && videoStatus === null && (
        <Button size="sm" disabled={saving} onClick={() => void onSave()}>
          Save and send to Facebook
        </Button>
      )}
      {!readOnly && failed && found !== 'missing' && (
        <Button
          size="sm"
          disabled={saving}
          // The same video sent again makes the server try once more.
          onClick={() => void onSaveNow({ video: { mediaId, thumbnail } })}
        >
          Try again
        </Button>
      )}
    </div>
  );
}

function lengthText(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')} minutes`;
}

function ThumbnailFields({
  video,
  thumbnails,
  media,
  problems,
  readOnly,
  saving,
  onEdit,
  onPicked,
}: AdVideoFieldsProps & { video: VideoView }) {
  const { business } = useBusiness();
  const [picking, setPicking] = useState(false);
  const { mediaId, thumbnail } = video;
  const { pictures, state } = thumbnails;
  const problem =
    problems['video.thumbnail'] ??
    problems['video.thumbnail.id'] ??
    problems['video.thumbnail.mediaId'];

  // Facebook's own choice is a start, once for each video. It counts only when the step is saved.
  const preferred = pictures.find((picture) => picture.preferred)?.id;
  const startedFor = useRef<string | null>(null);
  const start = !readOnly && !saving && thumbnail === null ? preferred : undefined;
  useEffect(() => {
    if (start === undefined || startedFor.current === mediaId) return;
    startedFor.current = mediaId;
    onEdit({ video: { mediaId, thumbnail: { source: 'suggested', id: start } } });
  }, [start, mediaId, onEdit]);

  const choose = (next: AdVideoThumbnail) => {
    onEdit({ video: { mediaId, thumbnail: next } });
  };
  return (
    <section aria-label="Thumbnail" className="flex flex-col gap-3">
      <div>
        <h3 className="text-body font-semibold text-fg">Thumbnail</h3>
        <p className="text-caption text-fg-subtle">
          The picture people see before the video plays.
        </p>
      </div>
      {thumbnail !== null && <ChosenThumbnail thumbnail={thumbnail} media={media} />}
      {problem !== undefined && <Problem text={problem} />}
      {!readOnly && (
        <>
          {state === null ? (
            onItsWay(video.videoStatus) && (
              <p className="text-caption text-fg-subtle">
                Facebook suggests some pictures as soon as the video is ready. You can also choose
                your own now.
              </p>
            )
          ) : state.status === 'loading' ? (
            <p role="status" className="text-caption text-fg-subtle">
              Loading the pictures…
            </p>
          ) : state.status === 'error' ? (
            <Problem text={describeError(state.error)} />
          ) : pictures.length === 0 ? (
            <p className="text-caption text-fg-subtle">
              Facebook has no pictures yet. They usually follow a moment after the video.
            </p>
          ) : (
            <Suggestions pictures={pictures} chosen={thumbnail} onChoose={choose} />
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                setPicking(true);
              }}
            >
              Choose from your Media Library
            </Button>
            {state !== null && state.status !== 'loading' && (
              // Also for pictures that no longer show: their addresses expire.
              <Button size="sm" variant="subtle" onClick={thumbnails.reload}>
                Load the pictures again
              </Button>
            )}
          </div>
          <AdMediaPicker
            businessId={business.id}
            open={picking}
            most={1}
            onClose={() => {
              setPicking(false);
            }}
            onPick={(assets) => {
              onPicked(assets);
              const [asset] = assets;
              if (asset !== undefined) choose({ source: 'media', mediaId: asset.id });
              setPicking(false);
            }}
          />
        </>
      )}
    </section>
  );
}

function ChosenThumbnail({ thumbnail, media }: { thumbnail: AdVideoThumbnail; media: AdMediaMap }) {
  if (thumbnail.source === 'suggested') {
    return <p className="text-body text-fg">A picture suggested by Facebook</p>;
  }
  const found = media.get(thumbnail.mediaId);
  const name = assetOf(found)?.fileName;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <AdImage media={found} className="size-16 shrink-0 rounded-md" />
      <p className="min-w-0 truncate text-body text-fg">
        {found === 'missing'
          ? 'Your own picture was deleted'
          : `Your own picture${name === undefined ? '' : `: ${name}`}`}
      </p>
    </div>
  );
}

function Suggestions({
  pictures,
  chosen,
  onChoose,
}: {
  pictures: AdVideoThumbnailList['data'];
  chosen: AdVideoThumbnail | null;
  onChoose: (thumbnail: AdVideoThumbnail) => void;
}) {
  return (
    <ul
      aria-label="Pictures from Facebook"
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4"
    >
      {pictures.map(({ id, url, preferred }, index) => {
        const isChosen = chosen?.source === 'suggested' && chosen.id === id;
        return (
          <li key={id}>
            <button
              type="button"
              aria-label={`Picture ${String(index + 1)}${preferred ? ', Facebook’s choice' : ''}`}
              aria-pressed={isChosen}
              className={cx(
                'block w-full rounded-md border-2 p-1 hover:border-stroke-hover',
                isChosen ? 'border-brand bg-brand-tint' : 'border-transparent',
              )}
              onClick={() => {
                onChoose({ source: 'suggested', id });
              }}
            >
              <Picture src={url} className="aspect-video w-full rounded-md" />
              {preferred && (
                <span className="block pt-1 text-caption text-fg-subtle">Facebook’s choice</span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
