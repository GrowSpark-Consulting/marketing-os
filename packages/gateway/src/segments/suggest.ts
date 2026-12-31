/**
 * AI fills the segment builder from a plain sentence (D35, D47; contracts shared/segments.ts). The question and the check of the
 * answer are in packages/ai (segment-suggest.ts); here: what the AI may know. That is the names of this business's tags, custom
 * fields and campaigns, and today's date: never a contact. Nothing is saved (CLAUDE.md rule 21).
 */
import { localDate, suggestSegment, type Ai } from '@marketing-os/ai';
import type { SegmentSuggestion, SuggestSegmentRequest } from '@marketing-os/contracts';
import { choicesOf, getContext, NotFoundError } from '@marketing-os/core';
import { asked, unusable } from '../meta/campaign-ai.js';

const BY_HAND = 'choose the rules yourself.';
/** Enough for a small business; a name beyond these is added by hand. */
const MOST = { tags: 200, campaigns: 100 };

export function createSegmentSuggest(options: { ai: Pick<Ai, 'generateJson'>; now: () => Date }) {
  const { ai, now } = options;
  return async ({ sentence }: SuggestSegmentRequest): Promise<SegmentSuggestion> => {
    const { db } = getContext();
    const [business, tags, fields, campaigns] = await Promise.all([
      db.business.findFirst({ where: { deletedAt: null }, select: { timezone: true } }),
      db.contactTag.findMany({
        orderBy: { nameKey: 'asc' },
        take: MOST.tags,
        select: { id: true, name: true },
      }),
      db.contactCustomField.findMany({
        where: { archivedAt: null },
        orderBy: { position: 'asc' },
        select: { id: true, label: true, type: true, choices: true },
      }),
      db.campaign.findMany({
        orderBy: { id: 'desc' },
        take: MOST.campaigns,
        select: { id: true, name: true },
      }),
    ]);
    if (business === null) throw new NotFoundError();
    const idea = await asked(BY_HAND, () =>
      suggestSegment(ai, {
        sentence,
        today: localDate(now(), business.timezone),
        tags,
        campaigns,
        fields: fields.map((field) => ({ ...field, choices: choicesOf(field) })),
      }),
    );
    if (idea === null) throw unusable(BY_HAND);
    return idea;
  };
}
