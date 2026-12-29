'use client';

import {
  AD_STEP_LIMITS,
  CALL_TO_ACTION_OPTIONS,
  type AdCopy,
  type CallToAction,
} from '@marketing-os/contracts';
import { useEffect, useState } from 'react';
import { useBusiness } from '@/components/business/business-context';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { RadioGroup } from '@/components/ui/choice';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { TextField } from '@/components/ui/text-field';
import { AdCopyPanel } from './ad-copy-panel';
import { AdImage, AdMediaPicker, assetOf, useAdMedia, type AdMediaMap } from './ad-media';
import { AdPreview, buttonLabel } from './ad-preview';
import { AdVideoFields, useVideoStatus, useVideoThumbnails } from './ad-video';
import { adView, textLength, toCardInputs, type CardEdit } from './campaign-model';
import { warningOr } from './field-warning';
import { PolicyCheck } from './policy-check';
import type { SaveNow, StepProps } from './step-props';

const LIMITS = AD_STEP_LIMITS;
/** Sending images to Facebook takes a moment: look a few times, then leave it. */
const IMAGE_POLL_MS = 5_000;
const IMAGE_POLLS = 6;

export type AdStepProps = StepProps<'ad'> & {
  copy: AdCopy | null;
  onCopy: (copy: AdCopy) => void;
  onSave: () => Promise<boolean>;
  onSaveNow: SaveNow<'ad'>;
  onRefresh: () => Promise<void>;
};

/** Step 3: the images or the video, the texts and the button of the ad. */
export function AdStep(props: AdStepProps) {
  const { draft, edits, onEdit, problems, readOnly, onRefresh } = props;
  const { business } = useBusiness();
  const view = adView(draft, edits);
  const { media, remember } = useAdMedia(business.id, [
    ...view.cards.map(({ mediaId }) => mediaId),
    ...(view.video === null ? [] : [view.video.mediaId]),
    ...(view.video?.thumbnail?.source === 'media' ? [view.video.thumbnail.mediaId] : []),
  ]);
  useImageStatus(props);
  useVideoStatus(draft, onRefresh);
  const thumbnails = useVideoThumbnails(draft.id, view, readOnly);
  const recommended = LIMITS.recommended[view.format ?? 'single_image'];
  const allowed = draft.steps.ad?.callToActions ?? [];
  const textsChanged = ['primaryText', 'headline', 'description', 'cards'].some(
    (field) => field in edits,
  );

  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem] xl:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        {!readOnly && (
          <AdCopyPanel
            draftId={draft.id}
            copy={props.copy}
            onCopy={props.onCopy}
            onUse={({ primaryText, headline, callToAction }) => {
              onEdit({ primaryText, headline, callToAction });
            }}
          />
        )}
        <ContentCard {...props} media={media} onPicked={remember} thumbnails={thumbnails} />

        <Card className="flex flex-col gap-4">
          <CardHeader className="mb-0" title="Texts and button" />
          <TextAreaField
            label="Main text"
            required
            rows={5}
            maxLength={LIMITS.primaryTextMax}
            value={view.primaryText}
            error={problems.primaryText}
            hint={lengthHint(view.primaryText, recommended.primaryText)}
            onChange={(event) => {
              onEdit({ primaryText: event.target.value });
            }}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="Headline"
              required
              maxLength={LIMITS.headlineMax}
              value={view.headline}
              error={problems.headline}
              hint={lengthHint(view.headline, recommended.headline)}
              onChange={(event) => {
                onEdit({ headline: event.target.value });
              }}
            />
            <TextField
              label="Description (optional)"
              maxLength={LIMITS.descriptionMax}
              value={view.description}
              error={problems.description}
              hint={lengthHint(
                view.description,
                recommended.description,
                'Facebook shows it in some places only.',
              )}
              onChange={(event) => {
                onEdit({ description: event.target.value });
              }}
            />
          </div>
          <Select
            label="Button"
            required
            className="sm:w-64"
            placeholder="Choose a button"
            value={view.callToAction ?? ''}
            error={problems.callToAction}
            hint="Which buttons you can choose depends on how you collect leads in step 4."
            onChange={(event) => {
              const chosen = allowed.find((value) => value === event.target.value);
              if (chosen !== undefined) onEdit({ callToAction: chosen });
            }}
          >
            <ButtonOptions allowed={allowed} chosen={view.callToAction} />
          </Select>
        </Card>

        <PolicyCheck
          draftId={draft.id}
          result={draft.steps.ad?.policyCheck ?? null}
          unsaved={textsChanged}
          readOnly={readOnly}
          onSave={props.onSave}
          onChecked={onRefresh}
        />
      </div>
      <div className="min-w-0 xl:sticky xl:top-16">
        <AdPreview
          view={view}
          media={media}
          suggested={thumbnails.chosenUrl}
          name={business.name}
        />
      </div>
    </div>
  );
}

/** Reads the draft again while images are on their way to Facebook. Nothing waits for it. */
function useImageStatus({ draft, onRefresh }: Pick<AdStepProps, 'draft' | 'onRefresh'>) {
  const ad = draft.steps.ad;
  const savedAt = ad?.savedAt ?? null;
  // A video ad keeps its images, but does not send them.
  const cards = ad?.data.format === 'single_video' ? [] : (ad?.data.cards ?? []);
  const waiting = cards.some(
    (card, index) =>
      card.imageStatus === 'waiting' &&
      ad?.issues.every(({ path }) => path !== `cards.${String(index)}.mediaId`) === true,
  );
  const [polls, setPolls] = useState({ savedAt, count: 0 });
  const count = polls.savedAt === savedAt ? polls.count : 0;
  useEffect(() => {
    if (!waiting || count >= IMAGE_POLLS) return;
    const timer = setTimeout(() => {
      void onRefresh()
        .catch(() => undefined)
        .finally(() => {
          setPolls({ savedAt, count: count + 1 });
        });
    }, IMAGE_POLL_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, count, savedAt, onRefresh]);
}

/** How long the text is; longer than Facebook usually shows is a warning, never an error. */
function lengthHint(text: string, most: number, otherwise?: string) {
  const length = textLength(text);
  if (length === 0) return otherwise ?? `Best up to ${String(most)} characters.`;
  return warningOr(
    length > most
      ? `${String(length)} characters. Facebook may cut it off after about ${String(most)}.`
      : undefined,
    `${String(length)} of about ${String(most)} characters`,
  );
}

function ButtonOptions({
  allowed,
  chosen,
}: {
  allowed: readonly CallToAction[];
  chosen: CallToAction | null;
}) {
  return (
    <>
      {/* A button step 4 no longer allows stays visible, so the message under it makes sense. */}
      {chosen !== null && !allowed.includes(chosen) && (
        <option value={chosen} disabled>
          {buttonLabel(chosen)} (not possible)
        </option>
      )}
      {CALL_TO_ACTION_OPTIONS.filter(({ value }) => allowed.includes(value)).map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </>
  );
}

// ---- What the ad shows -------------------------------------------------------------------------------

type ContentProps = AdStepProps & {
  media: AdMediaMap;
  onPicked: ReturnType<typeof useAdMedia>['remember'];
};

function ContentCard({
  thumbnails,
  ...props
}: ContentProps & { thumbnails: ReturnType<typeof useVideoThumbnails> }) {
  const { format, video } = adView(props.draft, props.edits);
  return (
    <Card className="flex flex-col gap-4">
      <RadioGroup
        legend="What does the ad show?"
        value={format}
        error={props.problems.format}
        options={[
          { value: 'single_image', label: 'One image' },
          {
            value: 'carousel',
            label: 'A carousel',
            description: `${String(LIMITS.carouselCardsMin)} to ${String(LIMITS.carouselCardsMax)} images people swipe through. Square images look best.`,
          },
          {
            value: 'single_video',
            label: 'A video',
            description: 'One MP4 video, with a picture that is shown before it plays.',
          },
        ]}
        onChange={(value) => {
          props.onEdit({ format: value });
        }}
      />
      {format === 'single_video' ? (
        <AdVideoFields {...props} video={video} thumbnails={thumbnails} />
      ) : (
        <ImageFields {...props} />
      )}
    </Card>
  );
}

const IMAGE_STATUSES: Readonly<
  Record<NonNullable<CardEdit['imageStatus']>, { label: string; tone: BadgeTone }>
> = {
  waiting: { label: 'Being sent to Facebook', tone: 'neutral' },
  sent: { label: 'On Facebook', tone: 'success' },
  refused: { label: 'Refused by Facebook', tone: 'danger' },
};

const NEW_CARD = { headline: '', description: '', imageStatus: null } as const;

function ImageFields({
  draft,
  edits,
  onEdit,
  problems,
  warnings,
  readOnly,
  saving,
  onSaveNow,
  media,
  onPicked,
}: ContentProps) {
  const { business } = useBusiness();
  const { format, cards } = adView(draft, edits);
  /** The card whose image is being replaced, or `add`; null: the picker is closed. */
  const [picking, setPicking] = useState<number | 'add' | null>(null);
  const carousel = format === 'carousel';
  const most = carousel ? LIMITS.carouselCardsMax : 1;
  const setCards = (next: readonly CardEdit[]) => {
    onEdit({ cards: next });
  };
  const change = (index: number, part: Partial<CardEdit>) => {
    setCards(cards.map((card, i) => (i === index ? { ...card, ...part } : card)));
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...cards];
    const [card] = next.splice(index, 1);
    if (card !== undefined) next.splice(index + by, 0, card);
    setCards(next);
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <h3 className="text-body font-semibold text-fg">{carousel ? 'Images' : 'Image'}</h3>
        {cards.length > 0 && (
          <ol aria-label="Images of the ad" className="flex flex-col divide-y divide-stroke">
            {cards.map((card, index) => (
              <ImageRow
                // The same image may be used twice, so the place in the list is the identity.
                key={index}
                card={card}
                index={index}
                count={cards.length}
                carousel={carousel}
                media={media}
                problems={problems}
                warning={warnings[`cards.${String(index)}.mediaId`]}
                onChange={(part) => {
                  change(index, part);
                }}
                onMove={(by) => {
                  move(index, by);
                }}
                onReplace={() => {
                  setPicking(index);
                }}
                onRemove={() => {
                  setCards(cards.filter((_, i) => i !== index));
                }}
                // Saving the same images again makes the server try once more.
                onRetry={
                  readOnly || saving || 'cards' in edits
                    ? undefined
                    : () => void onSaveNow({ cards: toCardInputs(cards) })
                }
              />
            ))}
          </ol>
        )}
        {problems.cards !== undefined && (
          <p role="alert" className="text-caption text-danger">
            {problems.cards}
          </p>
        )}
        {cards.length < most && (
          <Button
            className="self-start"
            onClick={() => {
              setPicking('add');
            }}
          >
            {carousel ? 'Add images' : 'Choose an image'}
          </Button>
        )}
      </div>
      <AdMediaPicker
        businessId={business.id}
        open={picking !== null}
        most={picking === 'add' ? most - cards.length : 1}
        onClose={() => {
          setPicking(null);
        }}
        onPick={(assets) => {
          onPicked(assets);
          const [first] = assets;
          if (picking === 'add') {
            setCards([...cards, ...assets.map(({ id }) => ({ ...NEW_CARD, mediaId: id }))]);
          } else if (picking !== null && first !== undefined) {
            change(picking, { mediaId: first.id, imageStatus: null });
          }
          setPicking(null);
        }}
      />
    </>
  );
}

function ImageRow({
  card,
  index,
  count,
  carousel,
  media,
  problems,
  warning,
  onChange,
  onMove,
  onReplace,
  onRemove,
  onRetry,
}: {
  card: CardEdit;
  index: number;
  count: number;
  carousel: boolean;
  media: AdMediaMap;
  problems: AdStepProps['problems'];
  warning: string | undefined;
  onChange: (part: Partial<CardEdit>) => void;
  onMove: (by: -1 | 1) => void;
  onReplace: () => void;
  onRemove: () => void;
  onRetry: (() => void) | undefined;
}) {
  const path = `cards.${String(index)}`;
  const name = `image ${String(index + 1)}`;
  const found = media.get(card.mediaId);
  const asset = assetOf(found);
  const problem = problems[`${path}.mediaId`] ?? problems[path];
  const recommended = LIMITS.recommended.carousel;
  // An image that breaks a rule is not sent, so "being sent" would be wrong.
  const status =
    card.imageStatus === null || (card.imageStatus === 'waiting' && problem !== undefined)
      ? null
      : IMAGE_STATUSES[card.imageStatus];
  return (
    <li className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-3">
        <AdImage media={found} className="size-16 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate text-body text-fg">
            {asset?.fileName ??
              (found === 'missing'
                ? 'Deleted image'
                : found === 'unknown'
                  ? 'Image without a preview'
                  : 'Loading…')}
          </p>
          {asset !== null && asset.width !== null && asset.height !== null && (
            <p className="text-caption text-fg-subtle">
              {asset.width} × {asset.height} pixels
            </p>
          )}
          {status !== null && <Badge tone={status.tone}>{status.label}</Badge>}
        </div>
        <div className="flex flex-wrap gap-1">
          {count > 1 && (
            <>
              <Button
                size="sm"
                variant="subtle"
                disabled={index === 0}
                aria-label={`Move ${name} up`}
                onClick={() => {
                  onMove(-1);
                }}
              >
                Up
              </Button>
              <Button
                size="sm"
                variant="subtle"
                disabled={index === count - 1}
                aria-label={`Move ${name} down`}
                onClick={() => {
                  onMove(1);
                }}
              >
                Down
              </Button>
            </>
          )}
          <Button size="sm" variant="subtle" aria-label={`Replace ${name}`} onClick={onReplace}>
            Replace
          </Button>
          <Button size="sm" variant="subtle" aria-label={`Remove ${name}`} onClick={onRemove}>
            Remove
          </Button>
        </div>
      </div>
      {problem !== undefined ? (
        <p role="alert" className="text-caption text-danger">
          {problem}
        </p>
      ) : (
        warning !== undefined && <p className="text-caption text-warning-fg">{warning}</p>
      )}
      {card.imageStatus === 'refused' && onRetry !== undefined && (
        <Button size="sm" className="self-start" onClick={onRetry}>
          Send this image again
        </Button>
      )}
      {carousel && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={<span className="text-caption">Headline for this image (optional)</span>}
            aria-label={`Headline for ${name}`}
            maxLength={LIMITS.headlineMax}
            value={card.headline}
            error={problems[`${path}.headline`]}
            hint={lengthHint(
              card.headline,
              recommended.headline,
              'Left empty: the headline of the ad.',
            )}
            onChange={(event) => {
              onChange({ headline: event.target.value });
            }}
          />
          <TextField
            label={<span className="text-caption">Description for this image (optional)</span>}
            aria-label={`Description for ${name}`}
            maxLength={LIMITS.descriptionMax}
            value={card.description}
            error={problems[`${path}.description`]}
            hint={lengthHint(
              card.description,
              recommended.description,
              'Left empty: the description of the ad.',
            )}
            onChange={(event) => {
              onChange({ description: event.target.value });
            }}
          />
        </div>
      )}
    </li>
  );
}
