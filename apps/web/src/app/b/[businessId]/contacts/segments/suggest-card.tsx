'use client';

import { SEGMENT_LIMITS, type SegmentSuggestion } from '@marketing-os/contracts';
import { useState, type SubmitEvent } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { useAiRequest } from '@/components/ads/use-ai-request';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { TextAreaField } from '@/components/ui/text-area-field';
import { createSegmentsEndpoints } from '@/lib/api/endpoints-segments';
import { describeServerRefusal } from '@/lib/api/errors';
import { useEndpoints } from '@/lib/api/hooks';

type Idea = NonNullable<SegmentSuggestion['suggestion']>;

/** AI fills the builder from a plain sentence. It saves nothing: the person checks the rules and saves. */
export function SuggestCard({
  businessId,
  onSuggestion,
}: {
  businessId: string;
  onSuggestion: (idea: Idea) => void;
}) {
  const api = useEndpoints(createSegmentsEndpoints);
  const ai = useAiRequest();
  const [sentence, setSentence] = useState('');
  const [answer, setAnswer] = useState<SegmentSuggestion | null>(null);
  const ready = sentence.trim().length >= 3;

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || ai.pending) return;
    setAnswer(null);
    void ai.run(async (key) => {
      const result = await api.suggestSegment(businessId, sentence.trim(), key);
      setAnswer(result);
      if (result.suggestion !== null) onSuggestion(result.suggestion);
    });
  }

  return (
    <Card>
      <CardHeader
        title="Describe who you want"
        description="AI turns your sentence into rules. You check them before anything is saved. It never sees your contacts."
      />
      <form noValidate className="flex flex-col items-start gap-3" onSubmit={onSubmit}>
        <TextAreaField
          label="In your own words"
          className="w-full"
          rows={2}
          maxLength={SEGMENT_LIMITS.sentenceMax}
          placeholder="Leads from Facebook this month who have not been contacted"
          value={sentence}
          onChange={(event) => {
            setSentence(event.target.value);
          }}
        />
        <Button type="submit" disabled={!ready || ai.pending}>
          {ai.pending ? 'AI is reading…' : 'Suggest rules'}
        </Button>
      </form>
      <div aria-live="polite" className="mt-3 empty:hidden">
        {ai.error !== null && (
          <p role="alert" className="text-body text-danger-fg">
            {describeServerRefusal(ai.error)}
          </p>
        )}
        {answer !== null &&
          (answer.suggestion === null ? (
            <AiMessage tone="info" title="AI found no rule for this">
              Try other words, or choose the rules yourself below.
            </AiMessage>
          ) : (
            <AiMessage tone="info" title="AI filled in the rules below. Please check them">
              <p>{answer.suggestion.why}</p>
              {answer.leftOut.length > 0 && (
                <p className="mt-1">
                  Not covered by any rule: {answer.leftOut.map((part) => `“${part}”`).join(', ')}. The
                  segment holds more people than you asked for.
                </p>
              )}
            </AiMessage>
          ))}
      </div>
    </Card>
  );
}
