/**
 * Mock handlers for chat onboarding and the website scan (contracts shared/onboarding.ts and the
 * scan card in shared/brain-sources.ts; D18), the `onboarding` group. They follow the contract's
 * header: answers are saved into the Brain as accepted at once, answer / skip / back / finish
 * return the whole state, one follow-up per describing question, the Instagram question only
 * without a website, finish needs the required answers (409 `required_missing`).
 *
 * Mock-only choices (the contract does not say; to confirm against Dev A's routes):
 * - a describing answer under 25 characters gets the follow-up;
 * - skipping a question that is already answered (after Back) keeps the answer;
 * - the website scan fails for hosts containing "unreachable", "blocked" or "empty", and for IP
 *   addresses (`address_refused`); otherwise it "finds" a few items. Nothing is fetched.
 */
import {
  BRAIN_FIELD_VALUE_SCHEMAS,
  ONBOARDING_QUESTIONS,
  confirmFoundItemsResultSchema,
  onboardingAnswerRequestSchema,
  onboardingQuestion,
  onboardingQuestionRequestSchema,
  onboardingStateSchema,
  onboardingSuggestionsSchema,
  websiteScanResultSchema,
  websiteScanSchema,
  type BrainFieldKey,
  type FoundItem,
  type OnboardingQuestion,
  type OnboardingState,
  type WebsiteScan,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { normaliseUrl } from '@/components/onboarding/onboarding-model';
import { authenticate, idempotent, requireBusiness, requirePermission } from './accounts';
import { addMockAiJob, admit, getMockAi, registerMockJobKind, settleMockJob } from './ai';
import {
  actorFor,
  fieldOf,
  getMockBrain,
  setFieldValue,
  toBrain,
  type MockActor,
} from './brain-state';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import { buildFoundItems, confirmFound, toFoundItems, type MockFoundSpec } from './found-items';
import { conflict, handle, MockApiError, ok, parseInput, readBody } from './respond';

const API = `${API_BASE_URL}/api/v1`;
const ONBOARDING = `${API}/businesses/:businessId/onboarding`;
const SCAN_TASK = 'brain.scan';
const SUGGEST_TASK = 'onboarding.suggest';
const MAX_SCANS = 3;
const VAGUE_UNDER = 25;

type MockAnswer = OnboardingState['answers'][number];

type MockScan = Omit<WebsiteScan, 'canRetry'> & {
  businessId: string;
  jobId: string | null;
  found: FoundItem[] | null;
  confirmedBy: MockActor | null;
};

export type MockOnboarding = {
  businessId: string;
  status: 'in_progress' | 'finished';
  /** The question the user went Back to; null: the first one neither answered nor skipped. */
  backTo: string | null;
  answers: MockAnswer[];
  skipped: string[];
  followUp: { questionId: string; text: string } | null;
  followUpAsked: string[];
  scans: MockScan[];
  startedAt: string;
  finishedAt: string | null;
};

type MockDbWithOnboarding = MockDb & { onboarding?: MockOnboarding[] };

const iso = (ms: number = Date.now()) => new Date(ms).toISOString();

// ---- State -------------------------------------------------------------------------------------------

/** Seeded per business name; any other business starts at the first question. */
function seedOnboarding(db: MockDb, business: MockBusiness): MockOnboarding {
  const you = db.users.find((user) => user.id === db.currentUserId);
  const actor: MockActor = { type: 'user', userId: you?.id ?? null, name: you?.name ?? null };
  const at = iso(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const answer = (questionId: string, value: string | string[], given: MockAnswer['given']) => ({
    questionId,
    value,
    given,
    answeredAt: at,
    answeredBy: actor,
  });
  const record: MockOnboarding = {
    businessId: business.id,
    status: 'in_progress',
    backTo: null,
    answers: [],
    skipped: [],
    followUp: null,
    followUpAsked: [],
    scans: [],
    startedAt: business.createdAt,
    finishedAt: null,
  };
  if (business.name === 'Sunrise Dental') {
    // Finished, with what makes them different and the ad budget skipped.
    record.answers = [
      answer('business_name', 'Sunrise Dental', 'typed'),
      answer('website', 'https://sunrisedental.example.in/', 'typed'),
      answer('industry', 'clinic_health', 'chip'),
      answer('city', 'Chennai', 'typed'),
      answer(
        'description',
        'A family dental clinic in Chennai offering check-ups, cleaning, braces and implants.',
        'suggestion_edited',
      ),
      answer('offerings', 'Check-ups, cleaning, braces, implants and teeth whitening.', 'typed'),
      answer('customers', 'Families in Adyar and Besant Nagar.', 'typed'),
      answer('reach', 'local', 'chip'),
      answer('main_goal', 'more_leads', 'chip'),
      answer('tone', ['friendly', 'professional'], 'chip'),
      answer('languages', ['en', 'ta'], 'chip'),
      answer('phone', '+919840011111', 'typed'),
    ];
    record.skipped = ['differentiator', 'ad_budget'];
    record.status = 'finished';
    record.finishedAt = at;
  }
  if (business.name === 'Green Leaf Café') {
    // In progress: name given, no website (Instagram skipped too), industry and city answered.
    record.answers = [
      answer('business_name', business.name, 'typed'),
      answer('industry', 'restaurant_food', 'chip'),
      answer('city', 'Bengaluru', 'typed'),
    ];
    record.skipped = ['website', 'instagram'];
  }
  return record;
}

export function getMockOnboarding(db: MockDb, businessId: string): MockOnboarding {
  const withOnboarding = db as MockDbWithOnboarding;
  withOnboarding.onboarding ??= [];
  let record = withOnboarding.onboarding.find((entry) => entry.businessId === businessId);
  if (record === undefined) {
    const business = db.businesses.find((entry) => entry.id === businessId);
    if (business === undefined) throw new Error(`No mock business ${businessId}`);
    record = seedOnboarding(db, business);
    withOnboarding.onboarding.push(record);
    // Seeded answers are in the Brain too, as real answers would be.
    const brain = getMockBrain(db, businessId);
    for (const answer of record.answers) {
      const key = onboardingQuestion(answer.questionId).brainField;
      if (fieldOf(brain, key).value === null) {
        setFieldValue(brain, key, answer.value, 'person', answer.answeredBy);
      }
    }
  }
  return record;
}

const isAnswered = (record: MockOnboarding, id: string) =>
  record.answers.some((answer) => answer.questionId === id);
const isDone = (record: MockOnboarding, id: string) =>
  isAnswered(record, id) || record.skipped.includes(id);

/** The questions this business is asked: Instagram only once the website was skipped. */
function questionOrder(record: MockOnboarding): OnboardingQuestion[] {
  const websiteSkipped = record.skipped.includes('website') && !isAnswered(record, 'website');
  return ONBOARDING_QUESTIONS.filter((question) => !question.onlyWithoutWebsite || websiteSkipped);
}

function currentQuestionId(record: MockOnboarding): string | null {
  if (record.status === 'finished') return null;
  const order = questionOrder(record);
  if (record.backTo !== null && order.some((question) => question.id === record.backTo)) {
    return record.backTo;
  }
  return order.find((question) => !isDone(record, question.id))?.id ?? null;
}

export function latestScan(record: MockOnboarding): MockScan | null {
  return record.scans.at(-1) ?? null;
}

/** Finishes the scan job when its time is up (the job completer fills the card). */
function settleScan(db: MockDb, record: MockOnboarding): void {
  const scan = latestScan(record);
  if (scan === null || scan.jobId === null) return;
  const job = getMockAi(db).jobs.find((entry) => entry.id === scan.jobId);
  if (job === undefined) return;
  if (settleMockJob(db, job) === null) {
    if (scan.state === 'queued' && Date.now() - Date.parse(job.createdAt) > 1500) {
      scan.state = 'running';
    }
  }
}

function toScan(record: MockOnboarding, scan: MockScan): WebsiteScan {
  const { businessId: _b, jobId: _j, found: _f, confirmedBy: _c, ...rest } = scan;
  return websiteScanSchema.parse({
    ...rest,
    canRetry: scan.state === 'failed' && record.scans.length < MAX_SCANS,
  });
}

export function toOnboardingState(record: MockOnboarding): OnboardingState {
  const order = questionOrder(record);
  const ids = new Set(order.map((question) => question.id));
  const current = currentQuestionId(record);
  const scan = latestScan(record);
  return onboardingStateSchema.parse({
    status: record.status,
    questionOrder: order.map((question) => question.id),
    currentQuestionId: current,
    answers: record.answers.filter((answer) => ids.has(answer.questionId)),
    skippedQuestionIds: record.skipped.filter((id) => ids.has(id) && !isAnswered(record, id)),
    progress: {
      done: order.filter((question) => isDone(record, question.id)).length,
      total: order.length,
    },
    followUp:
      record.followUp !== null && record.followUp.questionId === current ? record.followUp : null,
    scan: scan === null ? null : toScan(record, scan),
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
  });
}

// ---- Answers -----------------------------------------------------------------------------------------

function invalidValue(code: string, message: string): MockApiError {
  return new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
    issues: [{ path: 'value', code, message }],
  });
}

/** "098400 11111" or "9840011111" → "+919840011111" (the business's country, India in the mocks). */
function normalisePhone(value: string): string | null {
  const trimmed = value.replace(/[\s().-]/g, '');
  if (/^\+\d{8,15}$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/^0+/, '');
  return /^\d{10}$/.test(digits) ? `+91${digits}` : null;
}

/** Checks the value against the question and returns what is saved into the Brain field. */
function answerValue(question: OnboardingQuestion, value: string | string[]): string | string[] {
  if (question.kind === 'choice') {
    const picked = typeof value === 'string' ? [value] : value;
    const known = new Set((question.options ?? []).map((option) => option.value));
    if (picked.some((item) => !known.has(item))) {
      throw invalidValue('invalid_option', 'Pick one of the options.');
    }
    if (!question.multiple) {
      if (picked.length !== 1) throw invalidValue('invalid_option', 'Pick one option.');
      return picked[0] ?? '';
    }
    if (question.maxChoices !== undefined && picked.length > question.maxChoices) {
      throw invalidValue('too_big', `Pick at most ${String(question.maxChoices)}.`);
    }
    return picked;
  }
  if (typeof value !== 'string') throw invalidValue('invalid_type', 'Type an answer.');
  if (question.maxLength !== undefined && value.length > question.maxLength) {
    throw invalidValue('too_big', `Keep it under ${String(question.maxLength)} characters.`);
  }
  if (question.kind === 'url') {
    const url = normaliseUrl(value);
    if (url === null) throw invalidValue('invalid_url', 'Enter a web address such as example.in.');
    return url;
  }
  if (question.brainField === 'contact.phone') {
    const phone = normalisePhone(value);
    if (phone === null) {
      throw invalidValue('invalid_phone', 'Enter a phone number with 10 digits.');
    }
    return phone;
  }
  return value;
}

function saveToBrain(
  db: MockDb,
  businessId: string,
  key: BrainFieldKey,
  value: string | string[],
  actor: MockActor,
): void {
  // The Brain field's own schema is the last word (fails loudly if a question and field disagree).
  BRAIN_FIELD_VALUE_SCHEMAS[key].parse(value);
  setFieldValue(getMockBrain(db, businessId), key, value, 'person', actor);
}

function followUpText(question: OnboardingQuestion): string {
  switch (question.id) {
    case 'description':
      return 'Could you add a little more? For example what you do best, and for whom.';
    case 'customers':
      return 'Who are they, for example their age, where they live or what they need?';
    default:
      return 'Could you say a bit more? A sentence or two helps us write better for you.';
  }
}

/** A question of this business's order, or 409 `question_not_available`. */
function availableQuestion(record: MockOnboarding, id: string): OnboardingQuestion {
  if (!questionOrder(record).some((question) => question.id === id)) {
    throw conflict('question_not_available', 'This question is not asked for this business.');
  }
  return onboardingQuestion(id);
}

function requireInProgress(record: MockOnboarding): void {
  if (record.status === 'finished') {
    throw conflict('onboarding_finished', 'Onboarding is finished. Edit answers in the Brain.');
  }
}

// ---- Website scan ------------------------------------------------------------------------------------

function scanFailure(url: string): MockScan['failureReason'] {
  const host = new URL(url).hostname;
  if (/^\d+(\.\d+){3}$/.test(host)) return 'address_refused';
  if (host.includes('unreachable')) return 'unreachable';
  if (host.includes('blocked')) return 'blocked_by_robots';
  if (host.includes('empty')) return 'no_content';
  return null;
}

function scanSpecs(url: string): MockFoundSpec[] {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return [
    {
      group: 'business',
      target: { type: 'field', key: 'profile.description' },
      label: 'Description',
      value: `What ${host} says about the business: friendly service, fair prices and quick replies.`,
      confidence: 'high',
    },
    {
      group: 'offerings',
      target: { type: 'item', kind: 'service' },
      label: 'Service',
      value: { name: 'Consultation', description: 'Listed on the home page.', priceNote: null },
      confidence: 'high',
    },
    {
      group: 'contact',
      target: { type: 'field', key: 'contact.email' },
      label: 'Email',
      value: `hello@${host}`,
      confidence: 'high',
    },
    {
      group: 'social',
      target: { type: 'field', key: 'links.instagram' },
      label: 'Instagram',
      value: 'https://instagram.com/example',
      confidence: 'low',
    },
    {
      group: 'website',
      target: { type: 'field', key: 'website.platform' },
      label: 'Website platform',
      value: 'wordpress',
      confidence: 'high',
    },
  ];
}

registerMockJobKind(SCAN_TASK, (db, job) => {
  const withOnboarding = db as MockDbWithOnboarding;
  const record = withOnboarding.onboarding?.find((entry) => entry.businessId === job.businessId);
  const scan = record?.scans.find((entry) => entry.jobId === job.id);
  if (scan === undefined) return { failureCode: null };
  scan.jobId = null;
  scan.finishedAt = iso();
  const failure = scanFailure(scan.url);
  if (failure !== null) {
    scan.state = 'failed';
    scan.failureReason = failure;
    return { failureCode: null };
  }
  scan.found = buildFoundItems(getMockBrain(db, job.businessId), scanSpecs(scan.url), {
    type: 'website',
    url: scan.url,
  });
  scan.foundCount = scan.found.length;
  scan.state = 'completed';
  return { failureCode: null };
});

/** Starts a scan of `url`; a running scan is replaced (its card too). */
function startScan(db: MockDb, record: MockOnboarding, url: string, userId: string): MockScan {
  const job = addMockAiJob(db, { businessId: record.businessId, userId, name: SCAN_TASK });
  const scan: MockScan = {
    id: uuidv7(),
    businessId: record.businessId,
    url,
    state: 'queued',
    failureReason: null,
    foundCount: 0,
    confirmedAt: null,
    startedAt: iso(),
    finishedAt: null,
    jobId: job.id,
    found: null,
    confirmedBy: null,
  };
  record.scans.push(scan);
  return scan;
}

// ---- Suggestions -------------------------------------------------------------------------------------

const STARTER_PACK: Readonly<Record<string, readonly string[]>> = {
  description: [
    'A trusted local business known for friendly service and fair prices.',
    'We help customers get what they need quickly, with clear advice and no surprises.',
    'A family-run business serving the neighbourhood for years.',
  ],
  offerings: [
    'Our main services, with prices on request.',
    'Products for everyday needs, delivered locally.',
    'Packages for first-time customers and regulars.',
  ],
  differentiator: [
    'Quick replies on WhatsApp and same-day appointments.',
    'Experienced staff and honest advice.',
    'Fair, clear prices with no hidden charges.',
  ],
  customers: [
    'Families and working professionals nearby.',
    'Young people looking for good value.',
    'Small businesses in the city.',
  ],
};

function suggestionsFor(db: MockDb, businessId: string, questionId: string): string[] {
  const brain = getMockBrain(db, businessId);
  const text = (key: BrainFieldKey) => {
    const value = fieldOf(brain, key).value;
    return typeof value === 'string' ? value : null;
  };
  const name = text('profile.businessName') ?? 'We';
  const city = text('locations.city');
  const where = city === null ? '' : ` in ${city}`;
  switch (questionId) {
    case 'description':
      return [
        `${name} is a local business${where} known for friendly, reliable service.`,
        `${name} helps customers${where} with honest advice and fair prices.`,
        `A trusted name${where}: ${name} has served the neighbourhood for years.`,
      ];
    case 'customers':
      return [
        `Families and working professionals${where}.`,
        `People nearby who want quick, friendly service.`,
        `First-time customers and regulars${where}.`,
      ];
    default:
      return [...(STARTER_PACK[questionId] ?? [])];
  }
}

// ---- Handlers ----------------------------------------------------------------------------------------

function onboardingContext(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  const record = getMockOnboarding(db, business.id);
  settleScan(db, record);
  return { db, auth, business, role, record };
}

function stateResponse(record: MockOnboarding): Response {
  saveMockDb();
  return ok(onboardingStateSchema, toOnboardingState(record));
}

export const onboardingHandlers = [
  http.get(ONBOARDING, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { record } = onboardingContext(request, String(params.businessId));
      return stateResponse(record);
    }),
  ),

  http.post(`${ONBOARDING}/answers`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role, record } = onboardingContext(
        request,
        String(params.businessId),
      );
      requirePermission(role, 'drafts.write');
      const body = parseInput(onboardingAnswerRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        requireInProgress(record);
        const question = availableQuestion(record, body.questionId);
        const value = answerValue(question, body.value);
        const actor = actorFor(db, auth.userId);
        saveToBrain(db, business.id, question.brainField, value, actor);
        record.answers = [
          ...record.answers.filter((answer) => answer.questionId !== question.id),
          {
            questionId: question.id,
            value,
            given: body.given,
            answeredAt: iso(),
            answeredBy: actor,
          },
        ];
        record.skipped = record.skipped.filter((id) => id !== question.id);
        if (question.id === 'website' && typeof value === 'string') {
          const running = latestScan(record);
          if (running?.url !== value || running.state === 'failed') {
            startScan(db, record, value, auth.userId);
          }
        }
        // One follow-up for a vague describing answer; the question stays current.
        const vague =
          question.kind === 'describing' &&
          typeof value === 'string' &&
          value.trim().length < VAGUE_UNDER &&
          !record.followUpAsked.includes(question.id);
        if (vague) {
          record.followUpAsked.push(question.id);
          record.followUp = { questionId: question.id, text: followUpText(question) };
          record.backTo = question.id;
        } else {
          record.followUp = null;
          record.backTo = null;
        }
        return stateResponse(record);
      });
    }),
  ),

  http.post(`${ONBOARDING}/skip`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, role, record } = onboardingContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(onboardingQuestionRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        requireInProgress(record);
        const question = availableQuestion(record, body.questionId);
        const answeringFollowUp = record.followUp?.questionId === question.id;
        if (question.required && !answeringFollowUp && !isAnswered(record, question.id)) {
          throw conflict('question_required', 'This question is needed to set up your business.');
        }
        // Skipping a follow-up, or an answered question, keeps the answer.
        if (!isAnswered(record, question.id) && !record.skipped.includes(question.id)) {
          record.skipped.push(question.id);
        }
        record.followUp = null;
        record.backTo = null;
        return stateResponse(record);
      });
    }),
  ),

  http.post(`${ONBOARDING}/back`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, role, record } = onboardingContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const body = parseInput(onboardingQuestionRequestSchema, await readBody(request));
      return idempotent(request, auth, db, () => {
        requireInProgress(record);
        const question = availableQuestion(record, body.questionId);
        record.backTo = question.id;
        record.followUp = null;
        return stateResponse(record);
      });
    }),
  ),

  http.get(`${ONBOARDING}/suggestions/:questionId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role } = onboardingContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const questionId = String(params.questionId);
      const question = ONBOARDING_QUESTIONS.find((entry) => entry.id === questionId);
      if (question?.suggestions !== true) {
        throw new MockApiError(400, 'VALIDATION_ERROR', 'The request is invalid.', {
          issues: [
            { path: 'questionId', code: 'custom', message: 'This question has no suggestions' },
          ],
        });
      }
      // AI when it can run; the industry starter pack otherwise (never an AI error here).
      let from: 'ai' | 'starter_pack' = 'ai';
      try {
        admit(getMockAi(db), business, auth.userId, SUGGEST_TASK, false);
      } catch {
        from = 'starter_pack';
      }
      const items =
        from === 'ai'
          ? suggestionsFor(db, business.id, questionId)
          : [...(STARTER_PACK[questionId] ?? [])];
      return ok(onboardingSuggestionsSchema, { questionId, items, from });
    }),
  ),

  http.post(`${ONBOARDING}/finish`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, role, record } = onboardingContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        if (record.status === 'finished') return stateResponse(record);
        const missing = questionOrder(record)
          .filter((question) => question.required && !isAnswered(record, question.id))
          .map((question) => question.id);
        if (missing.length > 0) {
          throw new MockApiError(409, 'CONFLICT', 'Some required questions are not answered.', {
            reason: 'required_missing',
            questionIds: missing,
          });
        }
        record.status = 'finished';
        record.finishedAt = iso();
        record.followUp = null;
        record.backTo = null;
        return stateResponse(record);
      });
    }),
  ),

  http.get(`${ONBOARDING}/scan`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { record } = onboardingContext(request, String(params.businessId));
      const scan = latestScan(record);
      saveMockDb();
      return ok(websiteScanResultSchema, {
        scan: scan === null ? null : toScan(record, scan),
        found:
          scan?.state === 'completed' && scan.found !== null
            ? toFoundItems(scan.found, scan.confirmedAt, scan.confirmedBy)
            : null,
      });
    }),
  ),

  http.post(`${ONBOARDING}/scan/confirm`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role, record } = onboardingContext(
        request,
        String(params.businessId),
      );
      requirePermission(role, 'drafts.write');
      const body = await readBody(request);
      return idempotent(request, auth, db, () => {
        const scan = latestScan(record);
        if (scan?.state !== 'completed' || scan.found === null) {
          throw conflict('scan_not_ready', 'There is no finished website scan to confirm.');
        }
        if (scan.confirmedAt !== null) {
          throw conflict('already_confirmed', 'These items were already saved.');
        }
        const brain = getMockBrain(db, business.id);
        const actor = actorFor(db, auth.userId);
        const saved = confirmFound(db, brain, scan.found, body, actor);
        scan.confirmedAt = iso();
        scan.confirmedBy = actor;
        saveMockDb();
        return ok(confirmFoundItemsResultSchema, { ...saved, brain: toBrain(db, brain) });
      });
    }),
  ),

  http.post(`${ONBOARDING}/scan/retry`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, role, record } = onboardingContext(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      return idempotent(request, auth, db, () => {
        const scan = latestScan(record);
        if (scan?.state !== 'failed' || record.scans.length >= MAX_SCANS) {
          throw conflict('scan_retry_not_allowed', 'This scan cannot be run again.');
        }
        const next = startScan(db, record, scan.url, auth.userId);
        saveMockDb();
        return ok(websiteScanSchema, toScan(record, next), 202);
      });
    }),
  ),
];
