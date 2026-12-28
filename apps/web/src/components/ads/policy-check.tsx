'use client';

import type { AdPolicyCheckResult, AdPolicyFlag } from '@marketing-os/contracts';
import { useState } from 'react';
import { Credits } from '@/components/ai/credits';
import { useBusiness } from '@/components/business/business-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { SparkleIcon } from '@/components/ui/icons';
import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { UserFacingError } from '@/lib/api/errors';
import { useEndpoints } from '@/lib/api/hooks';
import { formatDateTime } from '@/lib/format';
import { AiRequestError, useAiRequest } from './use-ai-request';

const TOPICS: Readonly<Record<AdPolicyFlag['topic'], string>> = {
  personal_attributes: 'Personal details of the reader',
  health_and_body: 'Health and body',
  misleading_claim: 'A claim that may mislead',
  discrimination: 'Leaving people out',
  restricted_product: 'A limited product or service',
  language: 'Choice of words',
  financial_claim: 'Prices and money',
  other: 'Something else',
};
const FIELDS: Readonly<Record<AdPolicyFlag['field'], string>> = {
  primary_text: 'Main text',
  headline: 'Headline',
  description: 'Description',
  cards: 'Text of an image',
};

export type PolicyCheckProps = {
  draftId: string;
  /** The last check of the saved texts; null once they changed. */
  result: AdPolicyCheckResult | null;
  /** Texts on screen that are not saved yet: they are saved first, since only saved texts are read. */
  unsaved: boolean;
  readOnly: boolean;
  /** Saves the step; false when that failed. */
  onSave: () => Promise<boolean>;
  /** Reads the draft again, which now has the result. */
  onChecked: () => Promise<void>;
};

/** The AI's look at Facebook's advertising rules. Advice only: it never stops anyone. */
export function PolicyCheck({
  draftId,
  result,
  unsaved,
  readOnly,
  onSave,
  onChecked,
}: PolicyCheckProps) {
  const { business } = useBusiness();
  const api = useEndpoints(createCampaignsEndpoints);
  const ai = useAiRequest();
  const [credits, setCredits] = useState<number | null>(null);
  const shown = unsaved ? null : result;

  const check = () =>
    ai.run(async (key) => {
      if (unsaved && !(await onSave())) {
        throw new UserFacingError('The ad could not be saved, so its texts were not checked.');
      }
      setCredits((await api.checkPolicy(business.id, draftId, key)).credits);
      await onChecked();
    });

  return (
    <Card className="flex flex-col gap-3">
      <CardHeader
        className="mb-0"
        title="Check against Facebook’s advertising rules"
        description="AI looks for words Facebook might refuse. It is advice: you decide."
      />
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={ai.pending}
            aria-busy={ai.pending || undefined}
            onClick={() => void check()}
          >
            <SparkleIcon />
            {ai.pending ? 'Checking…' : unsaved ? 'Save and check the texts' : 'Check the texts'}
          </Button>
          {credits !== null && shown !== null && (
            <p className="text-caption text-fg-subtle">
              Used <Credits value={credits} locale={business.locale} />
            </p>
          )}
        </div>
      )}
      <AiRequestError error={ai.error} businessId={business.id} />
      {shown === null ? (
        <p role="status" className="text-body text-fg-subtle">
          {unsaved && result !== null
            ? 'The texts changed since the last check.'
            : 'These texts have not been checked.'}
        </p>
      ) : (
        <>
          <p role="status" className="text-body text-fg-muted">
            {shown.flags.length === 0
              ? 'Nothing found.'
              : shown.flags.length === 1
                ? 'One thing Facebook might refuse.'
                : `${String(shown.flags.length)} things Facebook might refuse.`}{' '}
            Checked {formatDateTime(shown.checkedAt, business)}.
          </p>
          {shown.flags.length > 0 && (
            <ul aria-label="What the check found" className="flex flex-col divide-y divide-stroke">
              {shown.flags.map((flag, index) => (
                <li key={index} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <p className="flex flex-wrap items-center gap-2 text-body font-semibold text-fg">
                    {TOPICS[flag.topic]}
                    <Badge>{FIELDS[flag.field]}</Badge>
                  </p>
                  <p className="text-body break-words text-fg">“{flag.quote}”</p>
                  <p className="text-body text-fg-muted">{flag.reason}</p>
                  <p className="text-body text-fg">
                    <span className="font-semibold">Try instead:</span> {flag.suggestion}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
