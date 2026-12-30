/**
 * Chat onboarding helpers (Week 2 plan day 10; contracts shared/onboarding.ts; D18): the question
 * order, checking and normalising an answer, the stored progress row and building the state.
 *
 * Progress lives in business_onboarding (one row per business); every answer is also saved in the
 * Business Brain as accepted. Everything goes through the tenant client of the current context
 * (`ctx.db` or one of its transactions), so another business's onboarding is never reachable.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  ANSWER_SOURCES,
  BRAIN_FIELD_VALUE_SCHEMAS,
  ONBOARDING_MAX_SCANS,
  ONBOARDING_QUESTIONS,
  type OnboardingFound,
  type OnboardingQuestion,
  type OnboardingState,
  type WebsiteScan,
} from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  normalizePhone,
  readStoredBrainFields,
  ValidationError,
} from '@marketing-os/core';
import type { BrainWebsiteScan, BusinessOnboarding } from '@marketing-os/db';
import { brainWebsiteScanJob, enqueueInTransaction } from '@marketing-os/queue';
import type { TenantTransaction } from '@marketing-os/db';
import { z } from 'zod';
import { memberNames } from '../routes/activity.js';
import type { BrainDb } from './brain.js';

type ConflictReason =
  | 'question_required'
  | 'required_missing'
  | 'question_not_available'
  | 'onboarding_finished'
  | 'scan_retry_not_allowed'
  | 'scan_not_ready'
  | 'already_confirmed';

export function onboardingConflict(
  reason: ConflictReason,
  message: string,
  extra: Record<string, unknown> = {},
): ConflictError {
  return new ConflictError(message, { details: { reason, ...extra } });
}

// ---- Stored progress ------------------------------------------------------------------------------

const storedAnswerSchema = z.object({
  value: z.union([z.string(), z.array(z.string())]),
  given: z.enum(ANSWER_SOURCES),
  answeredAt: z.string(),
  answeredByType: z.enum(['user', 'ai', 'system']),
  answeredByUserId: z.string().nullable(),
});
export type StoredAnswer = z.infer<typeof storedAnswerSchema>;
export type StoredAnswers = Record<string, StoredAnswer>;

const followUpSchema = z.object({ questionId: z.string(), text: z.string() });
export type FollowUp = z.infer<typeof followUpSchema>;

/** The stored answers; an entry that does not parse (or names no question) is left out. */
export function readAnswers(json: unknown): StoredAnswers {
  const answers: StoredAnswers = {};
  if (typeof json !== 'object' || json === null) return answers;
  for (const [questionId, raw] of Object.entries(json)) {
    const parsed = storedAnswerSchema.safeParse(raw);
    if (parsed.success && ONBOARDING_QUESTIONS.some((q) => q.id === questionId)) {
      answers[questionId] = parsed.data;
    }
  }
  return answers;
}

export function readFollowUp(json: unknown): FollowUp | null {
  const parsed = followUpSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

type JsonColumn = NonNullable<
  Parameters<TenantTransaction['businessOnboarding']['update']>[0]['data']['answers']
>;
/** A validated value as the JSON column takes it. */
export const asJson = (value: StoredAnswers | FollowUp): JsonColumn => value;

const FIRST_QUESTION_ID = ONBOARDING_QUESTIONS[0]?.id ?? null;

/** The business's onboarding row; created on first use (same race handling as ensureBrain). */
export async function ensureOnboarding(db: BrainDb): Promise<BusinessOnboarding> {
  const found = await db.businessOnboarding.findFirst();
  if (found !== null) return found;
  const ctx = getContext();
  try {
    return await db.businessOnboarding.create({
      data: { businessId: ctx.requireBusinessId(), currentQuestionId: FIRST_QUESTION_ID },
    });
  } catch (error) {
    if (db !== ctx.db) throw error;
    const again = await ctx.db.businessOnboarding.findFirst();
    if (again !== null) return again;
    throw error;
  }
}

// ---- Order --------------------------------------------------------------------------------------------

/** The questions this business is asked, in order: Instagram only when the website was skipped. */
export function questionOrder(skipped: readonly string[]): OnboardingQuestion[] {
  const noWebsite = skipped.includes('website');
  return ONBOARDING_QUESTIONS.filter((q) => q.onlyWithoutWebsite !== true || noWebsite);
}

/** The first question neither answered nor skipped; null when there is none (the summary card). */
export function firstOpen(
  order: readonly OnboardingQuestion[],
  answers: StoredAnswers,
  skipped: readonly string[],
): string | null {
  return order.find((q) => answers[q.id] === undefined && !skipped.includes(q.id))?.id ?? null;
}

export function assertInProgress(row: BusinessOnboarding): void {
  if (row.status === 'finished') {
    throw onboardingConflict(
      'onboarding_finished',
      'Onboarding is finished. Change your answers in the Business Brain.',
    );
  }
}

export function assertAvailable(row: BusinessOnboarding, questionId: string): void {
  if (!questionOrder(row.skippedQuestionIds).some((q) => q.id === questionId)) {
    throw onboardingConflict(
      'question_not_available',
      'This question is not part of your onboarding.',
    );
  }
}

// ---- Answers ------------------------------------------------------------------------------------------

type IssueCode =
  | 'invalid_type'
  | 'invalid_option'
  | 'too_many_choices'
  | 'too_long'
  | 'invalid_url'
  | 'invalid_phone';

function invalidValue(code: IssueCode, message: string): ValidationError {
  return new ValidationError('The answer does not fit the question.', {
    details: { issues: [{ path: 'value', code, message }] },
  });
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const INSTAGRAM_HANDLE = /^@?([A-Za-z0-9._]{1,30})$/;

/** `https://` added when no scheme is given; an Instagram handle becomes its profile link. */
export function normaliseUrl(text: string, questionId: string): string {
  const url = text.trim();
  if (questionId === 'instagram') {
    // `@name`, or a bare name without a dot (a dot means a web address such as instagram.com/name).
    const handle = INSTAGRAM_HANDLE.exec(url)?.[1];
    if (handle !== undefined && (url.startsWith('@') || !url.includes('.'))) {
      return `https://www.instagram.com/${handle}`;
    }
  }
  return SCHEME.test(url) ? url : `https://${url}`;
}

/**
 * Checks `value` against the question and returns it normalised, in the Brain field's shape
 * (400 on ['value'] otherwise): chips must be the question's options; URLs get `https://`; the
 * phone becomes E.164 in the business's country.
 */
export function normaliseAnswer(
  question: OnboardingQuestion,
  value: string | string[],
  country: string,
): string | string[] {
  if (question.kind === 'choice') {
    const allowed = new Set((question.options ?? []).map((option) => option.value));
    if (question.multiple === true) {
      if (!Array.isArray(value)) throw invalidValue('invalid_type', 'Choose one or more options');
      if (new Set(value).size !== value.length || value.some((v) => !allowed.has(v))) {
        throw invalidValue('invalid_option', 'Choose from the options given');
      }
      if (value.length > (question.maxChoices ?? allowed.size)) {
        throw invalidValue(
          'too_many_choices',
          `Choose at most ${String(question.maxChoices ?? allowed.size)}`,
        );
      }
      return value;
    }
    if (typeof value !== 'string') throw invalidValue('invalid_type', 'Choose one option');
    if (!allowed.has(value)) throw invalidValue('invalid_option', 'Choose from the options given');
    return value;
  }

  if (typeof value !== 'string') throw invalidValue('invalid_type', 'Type your answer');
  const text = value.trim();
  if (question.maxLength !== undefined && text.length > question.maxLength) {
    throw invalidValue('too_long', `At most ${String(question.maxLength)} characters`);
  }
  const schema = BRAIN_FIELD_VALUE_SCHEMAS[question.brainField];
  if (question.kind === 'url') {
    const url = schema.safeParse(normaliseUrl(text, question.id));
    if (!url.success)
      throw invalidValue('invalid_url', 'Enter a web address, e.g. yourbusiness.com');
    return url.data as string;
  }
  if (question.brainField === 'contact.phone') {
    const phone = normalizePhone(text, country);
    if (phone === null) throw invalidValue('invalid_phone', 'Enter a valid phone number');
    return phone;
  }
  const parsed = schema.safeParse(text);
  if (!parsed.success) throw invalidValue('too_long', 'This answer is too long');
  return parsed.data as string;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

// ---- Website scan ---------------------------------------------------------------------------------------

export function latestScan(db: BrainDb): Promise<BrainWebsiteScan | null> {
  return db.brainWebsiteScan.findFirst({ orderBy: { id: 'desc' } });
}

export async function toWebsiteScan(
  db: BrainDb,
  scan: BrainWebsiteScan,
  scanCount: number,
): Promise<WebsiteScan> {
  const foundCount =
    scan.state === 'completed' ? await db.brainFoundItem.count({ where: { scanId: scan.id } }) : 0;
  return {
    id: scan.id,
    url: scan.url,
    state: scan.state,
    failureReason: (scan.failureReason as WebsiteScan['failureReason']) ?? null,
    canRetry: scan.state === 'failed' && scanCount < ONBOARDING_MAX_SCANS,
    foundCount,
    confirmedAt: scan.confirmedAt?.toISOString() ?? null,
    startedAt: scan.createdAt.toISOString(),
    finishedAt: scan.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Starts a website scan (the Day 9 pipeline: brain.website_scan, then brain.draft). Earlier scans
 * are removed first: a running one is cancelled (its jobs find no scan and stop) and the old card
 * disappears (D18). Returns the new scan.
 */
export async function startScan(tx: TenantTransaction, url: string): Promise<BrainWebsiteScan> {
  const ctx = getContext();
  const businessId = ctx.requireBusinessId();
  await tx.brainWebsiteScan.deleteMany({});
  const scan = await tx.brainWebsiteScan.create({
    data: { businessId, url, createdByUserId: ctx.userId ?? null },
  });
  const { jobId } = await enqueueInTransaction(tx, brainWebsiteScanJob, {
    businessId,
    correlationId: ctx.correlationId,
    ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
    scanId: scan.id,
  });
  return tx.brainWebsiteScan.update({ where: { id: scan.id }, data: { jobId } });
}

// ---- Already known (D42) --------------------------------------------------------------------------------

/**
 * What the Brain already says about a question that was not answered in the chat, or null. Only accepted values count,
 * so nothing from a website card that nobody confirmed. A value that is not a valid answer to the question (a longer
 * text, for example) is left out: the question is then asked in full.
 */
export async function foundValue(
  db: BrainDb,
  questionId: string | null,
  answers: StoredAnswers,
  scan: BrainWebsiteScan | null,
): Promise<OnboardingFound | null> {
  const question = ONBOARDING_QUESTIONS.find((q) => q.id === questionId);
  if (question === undefined || answers[question.id] !== undefined) return null;
  const brain = await db.businessBrain.findFirst({ select: { fields: true } });
  const known = readStoredBrainFields(brain?.fields)[question.brainField];
  if (known === undefined) return null;
  const business = await db.business.findFirst({ select: { country: true } });
  let value: string | string[];
  try {
    value = normaliseAnswer(question, known.value as string | string[], business?.country ?? 'IN');
  } catch {
    return null;
  }
  // Confirming the card saves its values as the AI's (found-items.ts).
  if (known.source !== 'ai' || scan === null || scan.confirmedAt === null) {
    return { questionId: question.id, value, confidence: 'high', source: 'brain' };
  }
  const items = await db.brainFoundItem.findMany({
    where: { scanId: scan.id, targetType: 'field', targetKey: question.brainField },
    select: { value: true, confidence: true },
  });
  // A value the user changed on the card is theirs, so it is not in doubt.
  const same = items.find((item) => isDeepStrictEqual(item.value, known.value));
  return {
    questionId: question.id,
    value,
    confidence: same?.confidence ?? 'high',
    source: items.length > 0 ? 'website' : 'brain',
  };
}

// ---- State --------------------------------------------------------------------------------------------

export async function buildOnboardingState(db: BrainDb): Promise<OnboardingState> {
  const row = await ensureOnboarding(db);
  const answers = readAnswers(row.answers);
  const order = questionOrder(row.skippedQuestionIds);
  const inOrder = new Set(order.map((q) => q.id));
  const skipped = row.skippedQuestionIds.filter((id) => inOrder.has(id));
  const answered = order.filter((q) => answers[q.id] !== undefined);
  const names = await memberNames(
    answered.flatMap((q) => {
      const userId = answers[q.id]?.answeredByUserId;
      return userId === null || userId === undefined ? [] : [userId];
    }),
  );
  const scan = await latestScan(db);
  const followUp = readFollowUp(row.followUp);
  const currentQuestionId = row.status === 'finished' ? null : row.currentQuestionId;
  return {
    status: row.status,
    questionOrder: order.map((q) => q.id),
    currentQuestionId,
    answers: answered.map((q) => {
      const answer = answers[q.id] as StoredAnswer;
      return {
        questionId: q.id,
        value: answer.value,
        given: answer.given,
        answeredAt: answer.answeredAt,
        answeredBy: {
          type: answer.answeredByType,
          userId: answer.answeredByUserId,
          name:
            answer.answeredByUserId === null ? null : (names.get(answer.answeredByUserId) ?? null),
        },
      };
    }),
    skippedQuestionIds: skipped,
    progress: {
      done: order.filter((q) => answers[q.id] !== undefined || skipped.includes(q.id)).length,
      total: order.length,
    },
    followUp: row.status === 'finished' ? null : followUp,
    found: await foundValue(db, currentQuestionId, answers, scan),
    scan: scan === null ? null : await toWebsiteScan(db, scan, row.scanCount),
    startedAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
