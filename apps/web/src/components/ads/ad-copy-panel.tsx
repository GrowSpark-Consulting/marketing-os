'use client';

import { AD_STEP_LIMITS, LANGUAGE_OPTIONS, type AdCopy } from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { Credits } from '@/components/ai/credits';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { SparkleIcon } from '@/components/ui/icons';
import { Select } from '@/components/ui/select';
import { TextAreaField } from '@/components/ui/text-area-field';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { useEndpoints } from '@/lib/api/hooks';
import { buttonLabel } from './ad-preview';
import { AiRequestError, useAiRequest } from './use-ai-request';

export type AdCopyPanelProps = {
  draftId: string;
  /** The last answer; the wizard keeps it, so opening another step does not lose what was paid for. */
  copy: AdCopy | null;
  onCopy: (copy: AdCopy) => void;
  /** Fills the fields of the ad. Nothing is saved. */
  onUse: (variant: AdCopy['variants'][number]) => void;
};

/** "Write with AI": three texts from the Business Brain, to use as they are or as a start. */
export function AdCopyPanel({ draftId, copy, onCopy, onUse }: AdCopyPanelProps) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const ai = useAiRequest();
  const [language, setLanguage] = useState('');
  const [wish, setWish] = useState('');
  const [used, setUsed] = useState<number | null>(null);
  const titleId = useId();

  const write = () =>
    ai.run(async (key) => {
      const chosen = LANGUAGE_OPTIONS.find((option) => option.value === language);
      onCopy(
        await api.writeAdCopy(
          business.id,
          draftId,
          {
            ...(chosen === undefined ? {} : { language: chosen.value }),
            ...(wish.trim() === '' ? {} : { wish: wish.trim() }),
          },
          key,
        ),
      );
      setUsed(null);
    });

  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Write with AI"
        description="Three texts from your Business Brain. Nothing changes until you choose one."
      />
      <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
        <Select
          label="Language"
          value={language}
          onChange={(event) => {
            setLanguage(event.target.value);
          }}
        >
          <option value="">As in the Business Brain</option>
          {LANGUAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <TextAreaField
          label="What should the ad say? (optional)"
          rows={2}
          maxLength={AD_STEP_LIMITS.aiWishMax}
          placeholder="For example: mention the free first visit"
          value={wish}
          onChange={(event) => {
            setWish(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={ai.pending}
          aria-busy={ai.pending || undefined}
          onClick={() => void write()}
        >
          <SparkleIcon />
          {ai.pending ? 'Writing…' : copy === null ? 'Write three texts' : 'Write three new texts'}
        </Button>
        {copy !== null && !ai.pending && (
          <p className="text-caption text-fg-subtle">
            Used <Credits value={copy.credits} locale={business.locale} />
          </p>
        )}
      </div>
      <AiRequestError error={ai.error} businessId={business.id} />

      {copy !== null && (
        <ol aria-label="Texts from AI" className="grid gap-3 lg:grid-cols-3">
          {copy.variants.map((variant, index) => (
            <li
              key={index}
              aria-labelledby={`${titleId}-${String(index)}`}
              className="flex min-w-0 flex-col gap-2 rounded-md border border-stroke-strong p-3"
            >
              <p id={`${titleId}-${String(index)}`} className="text-caption text-fg-subtle">
                Text {index + 1}
              </p>
              <p lang={copy.language} className="text-body font-semibold break-words text-fg">
                {variant.headline}
              </p>
              <p lang={copy.language} className="text-body break-words whitespace-pre-wrap text-fg">
                {variant.primaryText}
              </p>
              <p className="text-caption text-fg-muted">
                Button: {buttonLabel(variant.callToAction)}
              </p>
              <p className="text-caption text-fg-muted">
                <span className="font-semibold">Why:</span> {variant.why}
              </p>
              <Button
                size="sm"
                className="mt-auto self-start"
                aria-label={`Use text ${String(index + 1)}`}
                onClick={() => {
                  onUse(variant);
                  setUsed(index);
                }}
              >
                Use this
              </Button>
            </li>
          ))}
        </ol>
      )}
      {used !== null && (
        <p role="status" className="text-body text-fg-muted">
          Text {used + 1} is filled in below. Change it as you like, then save.
        </p>
      )}
    </Card>
  );
}
