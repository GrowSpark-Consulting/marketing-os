/**
 * The campaign wizard's AI help (Week 3 plan day 18; V1 plan 3.1, 3.9; D28): ad texts, audience
 * suggestions and the policy check of a draft. Contract: packages/contracts/src/shared/campaign-ad-steps.ts.
 * The questions and the checks of the answers are in packages/ai (campaign-ai.ts); here: what goes in (only
 * accepted Business Brain content, and only what an ad needs), what Meta makes of the places and
 * interests, and what the person is told when AI cannot help.
 *
 * Nothing here changes the ad or its audience: the person picks, and the normal save checks it again. The
 * one thing written is the policy check's result, kept with the draft as advice.
 */
import {
  CAMPAIGN_GOAL_OPTIONS,
  LANGUAGE_OPTIONS,
  SPECIAL_AD_CATEGORY_OPTIONS,
  type AdCopy,
  type AdLanguage,
  type AdPolicyCheck,
  type AudienceSuggestion,
  type AudienceSuggestions,
  type CampaignDraft as CampaignDraftView,
  type DraftLocation,
  type DraftLocationInput,
  type WriteAdCopyRequest,
} from '@marketing-os/contracts';
import {
  AiProviderError,
  checkAdPolicy,
  localDate,
  readBrainTextSources,
  suggestAudiences,
  writeAdCopy,
  type Ai,
  type AudienceIdea,
} from '@marketing-os/ai';
import {
  ConflictError,
  getContext,
  readStoredBrainFields,
  ServiceUnavailableError,
} from '@marketing-os/core';
import { adTextsOf, hasAdText } from './ad-rules.js';
import type { CampaignDrafts } from './campaign-drafts.js';

/** Around the business's own address when the Business Brain names no place. */
export const ADDRESS_RADIUS_KM = 15;

export interface CampaignAiOptions {
  ai: Pick<Ai, 'generateJson'>;
  drafts: CampaignDrafts;
  now?: () => Date;
}

export interface CampaignAi {
  writeAdCopy(draftId: string, input: WriteAdCopyRequest): Promise<AdCopy>;
  suggestAudiences(draftId: string): Promise<AudienceSuggestions>;
  checkPolicy(draftId: string): Promise<AdPolicyCheck>;
}

// ---- When AI cannot help -----------------------------------------------------------------------------------

const unavailable = (reason: string, message: string, cause?: unknown) =>
  new ServiceUnavailableError(message, { details: { reason }, cause });

export const unusable = (byHand: string) =>
  unavailable(
    'ai_answer_unusable',
    `The AI gave no usable answer this time. Try again, or ${byHand}`,
  );

/** AI errors with a reason, and what the person can do instead. Rate limit and allowance pass as they are. */
export async function asked<T>(byHand: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      const paused = (error.details as { reason?: unknown } | undefined)?.reason === 'ai_paused';
      throw paused
        ? unavailable(
            'ai_paused',
            `AI is paused, our team has been notified. You can ${byHand}`,
            error,
          )
        : unavailable(
            'ai_unavailable',
            `AI is not available right now. Try again, or ${byHand}`,
            error,
          );
    }
    // Our own AI settings are wrong (the team was alerted): for the person, AI is simply not there.
    if (error instanceof Error && error.cause instanceof AiProviderError) {
      throw unavailable(
        'ai_unavailable',
        `AI is not available right now. You can ${byHand}`,
        error,
      );
    }
    throw error;
  }
}

// ---- What the AI may know ----------------------------------------------------------------------------------

/** Not needed for an ad: contact details, links, design, settings; testimonials name other people. */
const LEFT_OUT =
  /^(?:contact|links|brand|website)\.|^goals\.monthlyAdBudget$|^profile\.testimonials$/;
/** Enough to write from: what the business sells or how it describes itself. */
const SAYS_WHAT_WE_SELL = /^(?:service:|offer:|profile\.(?:offerings|description)$)/;
const SAYS_WHO_BUYS = /^(?:audience:|service:|profile\.(?:customers|offerings|description)$)/;

export function createCampaignAi(options: CampaignAiOptions): CampaignAi {
  const { ai, drafts } = options;
  const now = options.now ?? (() => new Date());

  /** The accepted Business Brain as text, without offers that have ended. */
  async function factsFor(enough: RegExp): Promise<string[]> {
    const { db } = getContext();
    const business = await db.business.findFirst({ select: { timezone: true } });
    const today = new Date(localDate(now(), business?.timezone ?? 'Asia/Kolkata'));
    const ended = await db.brainOffer.findMany({
      where: { endsOn: { lt: today } },
      select: { id: true },
    });
    const gone = new Set(ended.map((offer) => `offer:${offer.id}`));
    const sources = (await readBrainTextSources()).filter(
      ({ sourceKey }) => !LEFT_OUT.test(sourceKey) && !gone.has(sourceKey),
    );
    if (!sources.some(({ sourceKey }) => enough.test(sourceKey))) {
      throw new ConflictError(
        'The Business Brain says too little to write from. Add your services or a description first.',
        { details: { reason: 'brain_too_empty' } },
      );
    }
    return sources.map((source) => source.text);
  }

  async function brainFields() {
    const brain = await getContext().db.businessBrain.findFirst({ select: { fields: true } });
    return readStoredBrainFields(brain?.fields);
  }

  const goalOf = (draft: CampaignDraftView) =>
    CAMPAIGN_GOAL_OPTIONS.find((o) => o.value === draft.steps.campaign.data.goal)?.label ?? null;
  const categoriesOf = (draft: CampaignDraftView) =>
    SPECIAL_AD_CATEGORY_OPTIONS.filter(
      (o) =>
        o.value !== 'none' &&
        (draft.steps.campaign.data.specialAdCategories ?? []).includes(o.value),
    ).map((o) => o.label);

  // ---- From words to places and interests Meta knows ---------------------------------------------------------

  const same = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' }) === 0;

  async function placesOf(
    draftId: string,
    draft: CampaignDraftView,
    names: readonly string[],
    notFound: string[],
  ): Promise<DraftLocation[]> {
    const business = await getContext().db.business.findFirst({ select: { country: true } });
    const countryCode = business?.country ?? undefined;
    const least = draft.targetingRules.minRadiusKm;
    const found: DraftLocation[] = [];
    for (const name of names) {
      const { data } = await drafts.searchLocations(draftId, {
        q: name,
        types: ['city', 'region'],
        ...(countryCode === undefined ? {} : { countryCode }),
      });
      const place = data.find((l) => same(l.name, name));
      if (place === undefined) notFound.push(name);
      else if (!found.some((l) => l.type === place.type && l.key === place.key)) {
        found.push({
          type: place.type,
          key: place.key,
          name: place.name,
          region: place.region,
          countryCode: place.countryCode,
          // Housing, jobs and financial ads need a distance around a city (campaign-rules.ts).
          radiusKm: place.type === 'city' ? least : null,
        });
      }
    }
    if (found.length > 0) return found;
    const address = (await brainFields())['locations.address']?.value;
    if (typeof address === 'string' && address.trim() !== '') {
      return [
        {
          type: 'business_address',
          key: null,
          name: address.trim(),
          region: null,
          countryCode: countryCode ?? null,
          radiusKm: Math.max(ADDRESS_RADIUS_KM, least ?? 0),
        },
      ];
    }
    return [];
  }

  async function interestsOf(draftId: string, names: readonly string[], notFound: string[]) {
    const found: AudienceSuggestion['interests'] = [];
    for (const name of names) {
      const { data } = await drafts.searchInterests(draftId, name);
      const interest = data.find((i) => same(i.name, name));
      if (interest === undefined) notFound.push(name);
      else if (!found.some((i) => i.id === interest.id)) {
        found.push({ id: interest.id, name: interest.name });
      }
    }
    return found;
  }

  const locationInput = (location: DraftLocation): DraftLocationInput[] => {
    const { type, key, radiusKm } = location;
    if (type === 'business_address') return [{ type, radiusKm: radiusKm ?? ADDRESS_RADIUS_KM }];
    if (key === null) return [];
    return type === 'city' ? [{ type, key, radiusKm }] : [{ type, key }];
  };

  async function toSuggestion(
    draftId: string,
    draft: CampaignDraftView,
    idea: AudienceIdea,
  ): Promise<AudienceSuggestion> {
    const notFound: string[] = [];
    const locations = await placesOf(draftId, draft, idea.places, notFound);
    const interests = await interestsOf(draftId, idea.interests, notFound);
    return {
      name: idea.name,
      why: idea.why,
      locations,
      interests,
      notFound,
      apply: {
        locations: locations.flatMap(locationInput),
        ageMin: idea.ageMin,
        ageMax: idea.ageMax,
        gender: idea.gender,
        interests: interests.map(({ id }) => ({ id })),
        savedAudience: null,
      },
    };
  }

  return {
    async writeAdCopy(draftId, input) {
      await drafts.assertStepOpen(draftId, 'ad');
      const draft = await drafts.get(draftId);
      const facts = await factsFor(SAYS_WHAT_WE_SELL);
      const fields = await brainFields();
      const listOf = (key: 'tone.languages' | 'tone.wordsToAvoid') =>
        (fields[key]?.value ?? []) as string[];
      const chosen = input.language ?? listOf('tone.languages')[0];
      const language = LANGUAGE_OPTIONS.find((o) => o.value === chosen) ?? LANGUAGE_OPTIONS[0];
      const byHand = 'write the ad yourself.';
      const written = await asked(byHand, () =>
        writeAdCopy(ai, {
          facts,
          goal: goalOf(draft),
          specialCategories: categoriesOf(draft),
          language: language.label,
          wish: input.wish ?? null,
          callToActions: draft.steps.ad?.callToActions ?? [],
          avoid: listOf('tone.wordsToAvoid'),
        }),
      );
      if (written === null) throw unusable(byHand);
      return {
        language: language.value satisfies AdLanguage,
        variants: written.variants,
        credits: written.credits,
      };
    },

    async suggestAudiences(draftId) {
      await drafts.assertStepOpen(draftId, 'ad_set');
      const draft = await drafts.get(draftId);
      const facts = await factsFor(SAYS_WHO_BUYS);
      const byHand = 'choose the audience yourself.';
      const answer = await asked(byHand, () =>
        suggestAudiences(ai, {
          facts,
          goal: goalOf(draft),
          restricted: !draft.targetingRules.interestsAllowed,
        }),
      );
      if (answer === null) throw unusable(byHand);
      const suggestions: AudienceSuggestion[] = [];
      for (const idea of answer.audiences) {
        suggestions.push(await toSuggestion(draftId, draft, idea));
      }
      return { suggestions, credits: answer.credits };
    },

    async checkPolicy(draftId) {
      await drafts.assertStepOpen(draftId, 'ad');
      const draft = await drafts.get(draftId);
      const ad = draft.steps.ad?.data;
      const texts = ad === undefined ? null : adTextsOf(ad);
      if (texts === null || !hasAdText(texts)) {
        throw new ConflictError('Write the text of the ad first.', {
          details: { reason: 'no_ad_text' },
        });
      }
      const byHand = 'check the ad against Facebook’s advertising rules yourself.';
      const answer = await asked(byHand, () =>
        checkAdPolicy(ai, { ...texts, specialCategories: categoriesOf(draft) }),
      );
      if (answer === null) throw unusable(byHand);
      const checkedAt = now().toISOString();
      await drafts.keepPolicyCheck(draftId, { texts, flags: answer.flags, checkedAt });
      return { checkedAt, flags: answer.flags, credits: answer.credits };
    },
  };
}
