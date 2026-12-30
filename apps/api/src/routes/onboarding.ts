/**
 * Chat onboarding (Week 2 plan day 10; contracts shared/onboarding.ts; D18):
 *   GET  …/onboarding                          (any member)
 *   POST …/onboarding/answers                  (drafts.write, Idempotency-Key)
 *   POST …/onboarding/skip                     (drafts.write, Idempotency-Key)
 *   POST …/onboarding/back                     (drafts.write, Idempotency-Key)
 *   GET  …/onboarding/suggestions/{questionId} (drafts.write)
 *   GET  …/onboarding/suggested-choice/{questionId} (drafts.write; D42)
 *   POST …/onboarding/answers/{questionId}/write    (drafts.write, Idempotency-Key; D42)
 *   POST …/onboarding/finish                   (drafts.write, Idempotency-Key)
 *   GET  …/onboarding/scan                     (any member)
 *   POST …/onboarding/scan/confirm             (drafts.write, Idempotency-Key)
 *   POST …/onboarding/scan/retry               (drafts.write, Idempotency-Key) 202
 *
 * - Every answer is saved into the Business Brain as accepted (`source: person`) in the same
 *   serializable transaction as the progress row, with an activity entry and the `brain.changed`
 *   job (outbox). A hand-typed answer supersedes the field's pending AI draft, as a Brain edit does.
 * - The chat itself needs no AI. Suggestions, the suggested choice, Write with AI and the follow-up call packages/ai before the
 *   transaction; when the AI cannot run (paused, outage, rate limit, or an answer that does not
 *   fit) they fall back to the industry starter pack and the question's own follow-up wording.
 *   Onboarding never answers AI_CONFIRM_REQUIRED, AI_ALLOWANCE_REACHED or an AI 503.
 * - The website answer starts the Day 9 scan pipeline (services/onboarding.ts startScan): a new
 *   address cancels the running scan and replaces the card; at most ONBOARDING_MAX_SCANS scans.
 */
import {
  brainFieldDefinition,
  confirmFoundItemsRequestSchema,
  confirmFoundItemsResultSchema,
  ONBOARDING_BUDGET_REASON,
  ONBOARDING_BUDGET_STARTER,
  ONBOARDING_FOLLOW_UP_MIN_WORDS,
  ONBOARDING_MAX_SCANS,
  ONBOARDING_QUESTIONS,
  ONBOARDING_STARTER_PACK,
  onboardingAnswerRequestSchema,
  onboardingQuestion,
  onboardingQuestionRequestSchema,
  onboardingStateSchema,
  onboardingSuggestedChoiceSchema,
  onboardingSuggestionsSchema,
  onboardingWriteRequestSchema,
  onboardingWriteResultSchema,
  websiteScanResultSchema,
  websiteScanSchema,
  type OnboardingQuestion,
  type OnboardingSuggestedChoice,
  type StarterPackQuestionId,
} from '@marketing-os/contracts';
import {
  readBrainTextSources,
  suggestOnboardingAnswers,
  suggestOnboardingChoice,
  writeOnboardingAnswer,
  writeOnboardingFollowUp,
  checkOnboardingAnswer,
} from '@marketing-os/ai';
import {
  getContext,
  NotFoundError,
  readStoredBrainFields,
  recordActivity,
  ValidationError,
} from '@marketing-os/core';
import { runSerializable } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { parseInput, sendJson } from '../http.js';
import { buildBrainResponse, ensureBrain, fieldsJson, storedField } from '../services/brain.js';
import { buildFoundItems, confirmFoundItems } from '../services/found-items.js';
import {
  asJson,
  assertAvailable,
  assertInProgress,
  buildOnboardingState,
  ensureOnboarding,
  firstOpen,
  foundValue,
  latestScan,
  normaliseAnswer,
  onboardingConflict,
  questionOrder,
  readAnswers,
  readFollowUp,
  startScan,
  toWebsiteScan,
  wordCount,
  type FollowUp,
} from '../services/onboarding.js';
import { queueBrainChanged } from './brain.js';
import type { RouteDependencies } from './deps.js';

const entity = (id: string) => ({ type: 'business_onboarding', id });

async function sendState(res: Parameters<RequestHandler>[1], status = 200): Promise<void> {
  sendJson(res, onboardingStateSchema, await buildOnboardingState(getContext().db), status);
}

/** The accepted Brain as lines of text (the AI's facts). */
async function brainFacts(): Promise<string[]> {
  return (await readBrainTextSources()).map((source) => source.text);
}

/** Logs why the AI was not used (metadata only: never the prompt or the answer). */
function logFallback(deps: RouteDependencies, task: string, error: unknown): void {
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  const reason = typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown';
  deps.logger.warn({ task, reason }, 'Onboarding AI not used; fallback wording');
}

/** The follow-up for a too-short describing answer: AI-written, else the question's own. */
async function followUpText(
  deps: RouteDependencies,
  question: OnboardingQuestion,
  answer: string,
): Promise<string | null> {
  const fallback = question.followUpPrompt ?? null;
  try {
    const text = await writeOnboardingFollowUp(deps.ai, {
      question: { prompt: question.prompt, maxLength: question.maxLength ?? 1000 },
      answer,
      facts: await brainFacts(),
    });
    return text ?? fallback;
  } catch (error) {
    logFallback(deps, 'onboarding.follow_up', error);
    return fallback;
  }
}

/** The follow-up for an answer that is long enough but could be anybody's (D42). No AI: none, the word rule is all there is. */
async function vagueFollowUp(
  deps: RouteDependencies,
  question: OnboardingQuestion,
  answer: string,
): Promise<string | null> {
  try {
    return await checkOnboardingAnswer(deps.ai, {
      question: { prompt: question.prompt, maxLength: question.maxLength ?? 1000 },
      answer,
      facts: await brainFacts(),
    });
  } catch (error) {
    logFallback(deps, 'onboarding.follow_up', error);
    return null;
  }
}

export const getOnboardingHandler: RequestHandler = async (_req, res) => {
  await sendState(res);
};

export function answerOnboardingHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const body = parseInput(onboardingAnswerRequestSchema, req.body);
    const question = onboardingQuestion(body.questionId);
    const ctx = getContext();
    const business = await ctx.db.business.findFirst({ select: { country: true } });
    const value = normaliseAnswer(question, body.value, business?.country ?? 'IN');

    // The follow-up is decided before the transaction: the AI call must not run inside it.
    const before = await ensureOnboarding(ctx.db);
    assertInProgress(before);
    assertAvailable(before, question.id);
    const mayFollowUp =
      question.kind === 'describing' &&
      typeof value === 'string' &&
      !before.followedUpQuestionIds.includes(question.id) &&
      // "We found X, correct?" answered with yes: nothing more to ask.
      value !==
        (
          await foundValue(
            ctx.db,
            question.id,
            readAnswers(before.answers),
            await latestScan(ctx.db),
          )
        )?.value;
    const followUpWording =
      !mayFollowUp || typeof value !== 'string'
        ? null
        : wordCount(value) < ONBOARDING_FOLLOW_UP_MIN_WORDS
          ? await followUpText(deps, question, value)
          : // Our own suggestion, taken as it is: not worth a second opinion.
            body.given === 'suggestion'
            ? null
            : await vagueFollowUp(deps, question, value);

    await runSerializable(ctx.db, async (tx) => {
      const now = deps.now();
      const row = await ensureOnboarding(tx);
      assertInProgress(row);
      assertAvailable(row, question.id);

      const answers = readAnswers(row.answers);
      answers[question.id] = {
        value,
        given: body.given,
        answeredAt: now.toISOString(),
        answeredByType: ctx.actorType,
        answeredByUserId: ctx.userId ?? null,
      };
      const skipped = row.skippedQuestionIds.filter((id) => id !== question.id);
      const followedUp = new Set(row.followedUpQuestionIds);
      let followUp: FollowUp | null = null;
      if (followUpWording !== null && !followedUp.has(question.id)) {
        followUp = { questionId: question.id, text: followUpWording };
        followedUp.add(question.id);
      }

      // The answer is the person's own: accepted at once; the field's pending draft is superseded.
      const brain = await ensureBrain(tx);
      const fields = readStoredBrainFields(brain.fields);
      fields[question.brainField] = storedField(value, 'person', now);
      await tx.businessBrain.update({
        where: { id: brain.id },
        data: { fields: fieldsJson(fields) },
      });
      await tx.brainDraft.updateMany({
        where: { status: 'pending', fieldKey: question.brainField },
        data: { status: 'superseded', decidedAt: now },
      });

      let scanCount = row.scanCount;
      if (question.id === 'website' && typeof value === 'string') {
        const scan = await latestScan(tx);
        if (scan?.url !== value) {
          if (scanCount < ONBOARDING_MAX_SCANS) {
            const started = await startScan(tx, value);
            scanCount += 1;
            await recordActivity(
              'brain.scan_started',
              { type: 'brain_website_scan', id: started.id },
              null,
              { host: new URL(value).host },
              tx,
            );
          } else {
            // No scans left: the old card was for another address, so it goes.
            await tx.brainWebsiteScan.deleteMany({});
          }
        }
      }

      const order = questionOrder(skipped);
      await tx.businessOnboarding.update({
        where: { id: row.id },
        data: {
          answers: asJson(answers),
          skippedQuestionIds: skipped,
          followUp: followUp === null ? { set: null } : asJson(followUp),
          followedUpQuestionIds: [...followedUp],
          currentQuestionId: followUp === null ? firstOpen(order, answers, skipped) : question.id,
          scanCount,
        },
      });
      await recordActivity(
        'onboarding.answered',
        entity(row.id),
        null,
        { questionId: question.id, field: question.brainField, given: body.given },
        tx,
      );
      await queueBrainChanged(tx);
    });
    await sendState(res);
  };
}

export function skipOnboardingHandler(): RequestHandler {
  return async (req, res) => {
    const { questionId } = parseInput(onboardingQuestionRequestSchema, req.body);
    const question = onboardingQuestion(questionId);
    const ctx = getContext();
    await runSerializable(ctx.db, async (tx) => {
      const row = await ensureOnboarding(tx);
      assertInProgress(row);
      assertAvailable(row, question.id);
      const answers = readAnswers(row.answers);
      const openFollowUp = readFollowUp(row.followUp)?.questionId === question.id;
      // Skipping the follow-up keeps the first answer; the question does not count as skipped.
      if (!openFollowUp && question.required) {
        throw onboardingConflict('question_required', 'This question needs an answer.');
      }
      const skipped =
        openFollowUp ||
        answers[question.id] !== undefined ||
        row.skippedQuestionIds.includes(question.id)
          ? row.skippedQuestionIds
          : [...row.skippedQuestionIds, question.id];
      await tx.businessOnboarding.update({
        where: { id: row.id },
        data: {
          skippedQuestionIds: skipped,
          followUp: { set: null },
          currentQuestionId: firstOpen(questionOrder(skipped), answers, skipped),
        },
      });
      await recordActivity(
        'onboarding.skipped',
        entity(row.id),
        null,
        { questionId: question.id, followUp: openFollowUp },
        tx,
      );
    });
    await sendState(res);
  };
}

export function backOnboardingHandler(): RequestHandler {
  return async (req, res) => {
    const { questionId } = parseInput(onboardingQuestionRequestSchema, req.body);
    const ctx = getContext();
    await runSerializable(ctx.db, async (tx) => {
      const row = await ensureOnboarding(tx);
      assertInProgress(row);
      assertAvailable(row, questionId);
      await tx.businessOnboarding.update({
        where: { id: row.id },
        data: { currentQuestionId: questionId, followUp: { set: null } },
      });
      await recordActivity('onboarding.back', entity(row.id), null, { questionId }, tx);
    });
    await sendState(res);
  };
}

export function finishOnboardingHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    const ctx = getContext();
    await runSerializable(ctx.db, async (tx) => {
      const row = await ensureOnboarding(tx);
      if (row.status === 'finished') return; // Finish again: the state, unchanged.
      // Required means a value in the Brain: typed here, or confirmed from the website card.
      const fields = readStoredBrainFields((await ensureBrain(tx)).fields);
      const missing = questionOrder(row.skippedQuestionIds)
        .filter((q) => q.required && fields[q.brainField] === undefined)
        .map((q) => q.id);
      if (missing.length > 0) {
        throw onboardingConflict('required_missing', 'Some questions still need an answer.', {
          questionIds: missing,
        });
      }
      const answers = readAnswers(row.answers);
      await tx.businessOnboarding.update({
        where: { id: row.id },
        data: {
          status: 'finished',
          currentQuestionId: null,
          followUp: { set: null },
          finishedAt: deps.now(),
          finishedByUserId: ctx.userId ?? null,
        },
      });
      await recordActivity(
        'onboarding.finished',
        entity(row.id),
        null,
        {
          answered: Object.keys(answers).length,
          skipped: row.skippedQuestionIds.length,
        },
        tx,
      );
    });
    await sendState(res);
  };
}

// ---- Suggestions ------------------------------------------------------------------------------------

/** The website's text from the latest completed scan, home page first. */
async function websiteText(): Promise<string[]> {
  const db = getContext().db;
  const scan = await latestScan(db);
  if (scan?.state !== 'completed') return [];
  const pages = await db.brainSourceText.findMany({
    where: { scanId: scan.id },
    orderBy: { position: 'asc' },
    select: { content: true },
  });
  return pages.map((page) => page.content);
}

/** The Brain's industry; `other` when it is not known yet. */
async function industry(): Promise<keyof typeof ONBOARDING_STARTER_PACK> {
  const fields = readStoredBrainFields((await ensureBrain(getContext().db)).fields);
  const value = fields['profile.industry']?.value;
  return typeof value === 'string' && value in ONBOARDING_STARTER_PACK
    ? (value as keyof typeof ONBOARDING_STARTER_PACK)
    : 'other';
}

async function starterPack(questionId: StarterPackQuestionId): Promise<string[]> {
  return [...ONBOARDING_STARTER_PACK[await industry()][questionId]];
}

const wrongQuestion = (code: string, message: string) =>
  new ValidationError(message, { details: { issues: [{ path: 'questionId', code, message }] } });

function questionInPath(id: string): OnboardingQuestion {
  const question = ONBOARDING_QUESTIONS.find((q) => q.id === id);
  if (question === undefined) throw new NotFoundError();
  return question;
}

export function onboardingSuggestionsHandler(
  deps: RouteDependencies,
): RequestHandler<{ questionId: string }> {
  return async (req, res) => {
    const question = questionInPath(req.params.questionId);
    if (!question.suggestions) {
      throw wrongQuestion('no_suggestions', 'Only describing questions have suggestions.');
    }
    const questionId = question.id as StarterPackQuestionId;
    let items: string[] | null = null;
    try {
      items = await suggestOnboardingAnswers(deps.ai, {
        question: {
          prompt: question.prompt,
          maxLength:
            question.maxLength ?? brainFieldDefinition(question.brainField).maxLength ?? 1000,
        },
        facts: await brainFacts(),
        websiteText: await websiteText(),
      });
    } catch (error) {
      logFallback(deps, 'onboarding.suggest', error);
    }
    sendJson(
      res,
      onboardingSuggestionsSchema,
      items === null
        ? { questionId, items: await starterPack(questionId), from: 'starter_pack' }
        : { questionId, items, from: 'ai' },
    );
  };
}

type Suggestion = OnboardingSuggestedChoice['suggestion'];

/** Ours by industry, never the AI's guess (D42). */
async function budgetSuggestion(): Promise<Suggestion> {
  const value = ONBOARDING_BUDGET_STARTER[await industry()];
  return value === null ? null : { value, reason: ONBOARDING_BUDGET_REASON, from: 'starter_pack' };
}

async function aiChoice(
  deps: RouteDependencies,
  question: OnboardingQuestion,
): Promise<Suggestion> {
  const several = question.multiple === true;
  try {
    const choice = await suggestOnboardingChoice(deps.ai, {
      question: {
        prompt: question.prompt,
        options: question.options ?? [],
        maxChoices: several ? (question.maxChoices ?? 1) : 1,
      },
      facts: await brainFacts(),
      websiteText: await websiteText(),
    });
    const [first] = choice?.values ?? [];
    if (choice === null || first === undefined) return null;
    return { value: several ? choice.values : first, reason: choice.reason, from: 'ai' };
  } catch (error) {
    logFallback(deps, 'onboarding.choice', error);
    return null;
  }
}

/** One suggested choice with its reason, for the user to tap. It is never saved here. */
export function onboardingSuggestedChoiceHandler(
  deps: RouteDependencies,
): RequestHandler<{ questionId: string }> {
  return async (req, res) => {
    const question = questionInPath(req.params.questionId);
    if (question.kind !== 'choice') {
      throw wrongQuestion('not_a_choice', 'Only choice questions have a suggested choice.');
    }
    const suggestion =
      question.id === 'ad_budget' ? await budgetSuggestion() : await aiChoice(deps, question);
    sendJson(res, onboardingSuggestedChoiceSchema, { questionId: question.id, suggestion });
  };
}

/** Write with AI on the user's own draft. Saves nothing: the user sends the text as an answer when they take it. */
export function writeOnboardingAnswerHandler(
  deps: RouteDependencies,
): RequestHandler<{ questionId: string }> {
  return async (req, res) => {
    const question = questionInPath(req.params.questionId);
    const body = parseInput(onboardingWriteRequestSchema, req.body);
    if (question.kind !== 'describing') {
      throw wrongQuestion('no_write', 'Only describing questions have Write with AI.');
    }
    const maxLength = question.maxLength ?? 1000;
    if (body.draft.length > maxLength) {
      const message = `At most ${String(maxLength)} characters`;
      throw new ValidationError('The draft is too long.', {
        details: { issues: [{ path: 'draft', code: 'too_long', message }] },
      });
    }
    assertInProgress(await ensureOnboarding(getContext().db));
    let text: string | null = null;
    try {
      text = await writeOnboardingAnswer(deps.ai, {
        question: { prompt: question.prompt, maxLength },
        draft: body.draft,
        instruction: body.instruction,
        facts: await brainFacts(),
      });
    } catch (error) {
      logFallback(deps, 'onboarding.write', error);
    }
    sendJson(res, onboardingWriteResultSchema, {
      questionId: question.id,
      text,
      suggestions: text === null ? await starterPack(question.id as StarterPackQuestionId) : [],
    });
  };
}

// ---- Website scan ------------------------------------------------------------------------------------

export const getOnboardingScanHandler: RequestHandler = async (_req, res) => {
  const db = getContext().db;
  const scan = await latestScan(db);
  if (scan === null) {
    sendJson(res, websiteScanResultSchema, { scan: null, found: null });
    return;
  }
  const row = await ensureOnboarding(db);
  const found =
    scan.state === 'completed'
      ? await buildFoundItems(
          db,
          { scanId: scan.id },
          {
            sourceOf: (item) => ({ type: 'website', url: item.sourceUrl ?? scan.url }),
            confirmedAt: scan.confirmedAt,
            confirmedByUserId: scan.confirmedByUserId,
          },
        )
      : null;
  sendJson(res, websiteScanResultSchema, {
    scan: await toWebsiteScan(db, scan, row.scanCount),
    found,
  });
};

export function confirmOnboardingScanHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const body = parseInput(confirmFoundItemsRequestSchema, req.body);
    const ctx = getContext();
    const saved = await runSerializable(ctx.db, async (tx) => {
      const scan = await latestScan(tx);
      if (scan?.confirmedAt !== null && scan?.confirmedAt !== undefined) {
        throw onboardingConflict('already_confirmed', 'These items were already confirmed.');
      }
      if (scan?.state !== 'completed') {
        throw onboardingConflict('scan_not_ready', 'The website has not finished reading yet.');
      }
      const now = deps.now();
      const result = await confirmFoundItems(tx, { scanId: scan.id }, body, now);
      await tx.brainWebsiteScan.update({
        where: { id: scan.id },
        data: { confirmedAt: now, confirmedByUserId: ctx.userId ?? null },
      });
      await recordActivity(
        'brain.found_items_confirmed',
        { type: 'brain_website_scan', id: scan.id },
        null,
        result,
        tx,
      );
      if (result.savedFields + result.savedItems > 0) await queueBrainChanged(tx);
      return result;
    });
    sendJson(res, confirmFoundItemsResultSchema, {
      ...saved,
      brain: await buildBrainResponse(ctx.db),
    });
  };
}

export function retryOnboardingScanHandler(): RequestHandler {
  return async (_req, res) => {
    const ctx = getContext();
    const scan = await runSerializable(ctx.db, async (tx) => {
      const row = await ensureOnboarding(tx);
      const last = await latestScan(tx);
      if (last?.state !== 'failed' || row.scanCount >= ONBOARDING_MAX_SCANS) {
        throw onboardingConflict(
          'scan_retry_not_allowed',
          'The website scan cannot be tried again.',
        );
      }
      const started = await startScan(tx, last.url);
      await tx.businessOnboarding.update({
        where: { id: row.id },
        data: { scanCount: row.scanCount + 1 },
      });
      await recordActivity(
        'brain.scan_started',
        { type: 'brain_website_scan', id: started.id },
        null,
        { host: new URL(last.url).host, retry: true },
        tx,
      );
      return { started, scanCount: row.scanCount + 1 };
    });
    sendJson(
      res,
      websiteScanSchema,
      await toWebsiteScan(ctx.db, scan.started, scan.scanCount),
      202,
    );
  };
}
