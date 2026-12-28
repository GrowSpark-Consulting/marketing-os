'use client';

import {
  CAMPAIGN_DRAFT_LIMITS,
  type AudienceSuggestion,
  type AudienceSuggestions as Answer,
} from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { Credits } from '@/components/ai/credits';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { SparkleIcon } from '@/components/ui/icons';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { useEndpoints } from '@/lib/api/hooks';
import { GENDER_LABELS } from './campaign-model';
import { AiRequestError, useAiRequest } from './use-ai-request';

export type AudienceSuggestionsProps = {
  draftId: string;
  /** The last answer; the wizard keeps it while other steps are open. */
  answer: Answer | null;
  onAnswer: (answer: Answer) => void;
  saving: boolean;
  /** Saves the suggestion's own body, unchanged; false when that failed. */
  onUse: (apply: AudienceSuggestion['apply']) => Promise<boolean>;
};

function peopleText({ ageMin, ageMax, gender }: AudienceSuggestion['apply']): string {
  const ages = `${String(ageMin)} to ${String(ageMax)}${ageMax === CAMPAIGN_DRAFT_LIMITS.ageMax ? '+' : ''}`;
  return `${GENDER_LABELS[gender]}, ${ages}`;
}

/** "Suggest audiences": up to three from the Business Brain, with places Facebook knows. */
export function AudienceSuggestions({
  draftId,
  answer,
  onAnswer,
  saving,
  onUse,
}: AudienceSuggestionsProps) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const ai = useAiRequest();
  const [outcome, setOutcome] = useState<{ name: string; saved: boolean } | null>(null);
  const titleId = useId();

  const suggest = () =>
    ai.run(async (key) => {
      onAnswer(await api.suggestAudiences(business.id, draftId, key));
      setOutcome(null);
    });

  return (
    <Card className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title="Not sure who to choose?"
        description="AI suggests audiences from your Business Brain. Budget, dates and placements stay as they are."
        actions={
          <Button
            disabled={ai.pending}
            aria-busy={ai.pending || undefined}
            onClick={() => void suggest()}
          >
            <SparkleIcon />
            {ai.pending ? 'Looking…' : answer === null ? 'Suggest audiences' : 'Suggest again'}
          </Button>
        }
      />
      <AiRequestError error={ai.error} businessId={business.id} />
      {answer !== null && (
        <>
          <ul aria-label="Suggested audiences" className="grid gap-3 lg:grid-cols-3">
            {answer.suggestions.map((suggestion, index) => {
              const id = `${titleId}-${String(index)}`;
              return (
                <li
                  key={index}
                  aria-labelledby={id}
                  className="flex min-w-0 flex-col gap-2 rounded-md border border-stroke-strong p-3 text-body"
                >
                  <p id={id} className="font-semibold break-words text-fg">
                    {suggestion.name}
                  </p>
                  <p className="text-fg-muted">{suggestion.why}</p>
                  <dl className="flex flex-col gap-1 text-caption text-fg-muted">
                    <Fact term="People" text={peopleText(suggestion.apply)} />
                    <Fact
                      term="Places"
                      text={suggestion.locations
                        .map((place) =>
                          place.radiusKm === null
                            ? place.name
                            : `${place.name} (${String(place.radiusKm)} km around)`,
                        )
                        .join(', ')}
                    />
                    <Fact
                      term="Interests"
                      text={suggestion.interests.map(({ name }) => name).join(', ')}
                    />
                  </dl>
                  {suggestion.notFound.length > 0 && (
                    <p className="text-caption text-warning-fg">
                      Facebook does not know {suggestion.notFound.map((n) => `“${n}”`).join(', ')}.
                      Search for these yourself below.
                    </p>
                  )}
                  <Button
                    size="sm"
                    className="mt-auto self-start"
                    aria-label={`Use ${suggestion.name}`}
                    disabled={saving}
                    onClick={() => {
                      void onUse(suggestion.apply).then((saved) => {
                        setOutcome({ name: suggestion.name, saved });
                      });
                    }}
                  >
                    Use this
                  </Button>
                </li>
              );
            })}
          </ul>
          <p className="text-caption text-fg-subtle">
            Used <Credits value={answer.credits} locale={business.locale} />
          </p>
        </>
      )}
      {outcome !== null &&
        (outcome.saved ? (
          <p role="status" className="text-body text-fg-muted">
            “{outcome.name}” is now the audience of this campaign. You can still change it below.
          </p>
        ) : (
          <p role="alert" className="text-body text-danger-fg">
            “{outcome.name}” was not saved. The reason is at the end of this step.
          </p>
        ))}
    </Card>
  );
}

function Fact({ term, text }: { term: string; text: string }) {
  return text === '' ? null : (
    <div>
      <dt className="inline font-semibold">{term}: </dt>
      <dd className="inline break-words">{text}</dd>
    </div>
  );
}
