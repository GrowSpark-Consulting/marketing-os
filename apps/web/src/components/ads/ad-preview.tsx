import { CALL_TO_ACTION_OPTIONS, type CallToAction } from '@marketing-os/contracts';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { AdImage, Picture, type AdMediaMap } from './ad-media';
import type { adView } from './campaign-model';

export const buttonLabel = (value: CallToAction) =>
  CALL_TO_ACTION_OPTIONS.find((option) => option.value === value)?.label ?? value;

/** Roughly how the ad looks in the feed, from what is on screen now, saved or not. */
export function AdPreview({
  view,
  media,
  suggested,
  name,
}: {
  view: ReturnType<typeof adView>;
  media: AdMediaMap;
  /** The address of the thumbnail, when it is one Facebook made from the video. */
  suggested: string | null;
  /** Shown as the advertiser. */
  name: string;
}) {
  const carousel = view.format === 'carousel';
  const cards = carousel ? view.cards : view.cards.slice(0, 1);
  const thumbnail = view.video?.thumbnail ?? null;
  const button =
    view.callToAction === null ? null : (
      <span className="shrink-0 rounded-md bg-surface-pressed px-3 py-1 text-caption font-semibold text-fg">
        {buttonLabel(view.callToAction)}
      </span>
    );
  const texts = (headline: string, description: string) => (
    <div className="flex items-center justify-between gap-2 bg-surface-subtle p-3">
      <div className="min-w-0">
        <p className="truncate text-body font-semibold text-fg">{headline || 'Headline'}</p>
        {description !== '' && (
          <p className="truncate text-caption text-fg-subtle">{description}</p>
        )}
      </div>
      {button}
    </div>
  );
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-subtitle font-semibold text-fg">Preview</h2>
      <div
        role="group"
        aria-label="Ad preview"
        className="mx-auto w-full max-w-sm overflow-hidden rounded-lg border border-stroke-strong"
      >
        <div className="p-3">
          <p className="text-body font-semibold text-fg">{name}</p>
          <p className="text-caption text-fg-subtle">Sponsored</p>
          <p className="mt-2 text-body break-words whitespace-pre-wrap text-fg">
            {view.primaryText || <span className="text-fg-subtle">The text of your ad</span>}
          </p>
        </div>
        {carousel ? (
          <ul
            aria-label="Carousel images"
            // Scrolls sideways inside the frame, as on Facebook; reachable with the keyboard.
            tabIndex={0}
            className="flex gap-2 overflow-x-auto px-3 pb-3"
          >
            {cards.length === 0 && (
              <li className="w-3/4 shrink-0">
                <AdImage media={undefined} className="aspect-square w-full" />
              </li>
            )}
            {cards.map((card, index) => (
              <li
                // The same image may be used twice, so the place in the list is the identity.
                key={index}
                className="w-3/4 shrink-0 overflow-hidden rounded-md border border-stroke"
              >
                <AdImage media={media.get(card.mediaId)} full className="aspect-square w-full" />
                {texts(card.headline || view.headline, card.description || view.description)}
              </li>
            ))}
          </ul>
        ) : view.format === 'single_video' ? (
          <>
            <div className="relative">
              {thumbnail?.source === 'media' ? (
                <AdImage
                  media={media.get(thumbnail.mediaId)}
                  full
                  className="aspect-[1.2] w-full"
                />
              ) : (
                <Picture src={suggested} className="aspect-[1.2] w-full" />
              )}
              <span className="absolute start-2 bottom-2">
                <Badge>Video</Badge>
              </span>
            </div>
            {texts(view.headline, view.description)}
          </>
        ) : (
          <>
            <AdImage
              media={cards[0] && media.get(cards[0].mediaId)}
              full
              className="aspect-[1.2] w-full"
            />
            {texts(view.headline, view.description)}
          </>
        )}
      </div>
      <p className="text-caption text-fg-subtle">
        Facebook and Instagram change the layout from place to place, and may cut images and long
        texts.
      </p>
    </Card>
  );
}
