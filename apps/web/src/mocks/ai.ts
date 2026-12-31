/**
 * Mock handlers for the AI routes (packages/contracts/src/shared/ai.ts): usage, estimate, the
 * "don't remind me" choices, the AI test and job status. They follow the real API (apps/api
 * routes/ai.ts and jobs.ts, packages/ai ai.ts) in the same order: sign-in → 401, not a member → 404,
 * role → 403, input → 400, then the AI checks (paused → 503, allowance → 402, notice → 428, the
 * user's AI rate limit → 429).
 *
 * Needs the `accounts` group too (sign-in and businesses come from there).
 *
 * Seed (allowance 1,000 credits a month for every business):
 * - Sunrise Dental: 820 credits used (82%, warning).
 * - Green Leaf Café: 1,030 credits used (103%, reached: heavy tasks are blocked).
 * - Metro Fitness: nothing used yet.
 *
 * Set NEXT_PUBLIC_MOCK_AI_PAUSED=1 to see the "AI is paused" state everywhere.
 */
import {
  aiEstimateRequestSchema,
  aiEstimateSchema,
  aiReminderListSchema,
  aiTaskNameSchema,
  aiTestRequestSchema,
  aiTestResponseSchema,
  aiUsageSchema,
  AI_RATE_LIMITED_REASON,
  jobStatusSchema,
  type AiAllowanceLevel,
  type AiEstimate,
  type AiTier,
  type BrainJobDraft,
  type JobState,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness, requirePermission } from './accounts';
import { getMockDb, saveMockDb, uuidv7, type MockBusiness, type MockDb } from './db';
import {
  MockApiError,
  handle,
  noContent,
  notFound,
  ok,
  parseInput,
  readBody,
  validationError,
} from './respond';

const API = `${API_BASE_URL}/api/v1`;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---- Reference data (packages/db migration day5_ai_reference_data) ---------------------------------

type MockAiTask = {
  task: string;
  label: string;
  tier: AiTier;
  creditsPerUnit: number;
  unit: string;
  maxUnits: number;
  revenueCritical: boolean;
  showsHeavyNotice: boolean;
};

const task = (
  name: string,
  label: string,
  tier: AiTier,
  creditsPerUnit: number,
  unit: string,
  maxUnits: number,
  options: { revenueCritical?: boolean; notice?: boolean } = {},
): MockAiTask => ({
  task: name,
  label,
  tier,
  creditsPerUnit,
  unit,
  maxUnits,
  revenueCritical: options.revenueCritical ?? false,
  showsHeavyNotice: options.notice ?? false,
});

export const MOCK_AI_TASKS: readonly MockAiTask[] = [
  task('ai.test', 'AI test', 'light', 1, 'request', 1),
  task('tasks.small', 'Small tasks', 'light', 1, 'request', 1),
  task('leads.instant_reply', 'Instant lead replies', 'light', 1, 'reply', 1, {
    revenueCritical: true,
  }),
  task('messaging.reply', 'Message replies', 'light', 1, 'reply', 1),
  task('content.everyday', 'Everyday content', 'medium', 10, 'post', 10),
  task('content.blog', 'Blog posts', 'medium', 10, 'post', 1),
  task('content.blog_bulk', 'Bulk blog posts', 'heavy', 100, 'post', 20, { notice: true }),
  task('content.complex', 'Plans and campaign strategy', 'heavy', 100, 'request', 1, {
    notice: true,
  }),
  task('content.website', 'Website builder', 'heavy', 100, 'page', 30, { notice: true }),
  task('images.everyday', 'Images', 'heavy', 50, 'image', 10, { notice: true }),
  task('images.hero', 'Hero images', 'heavy', 50, 'image', 4, { notice: true }),
  task('memory.embed', 'Business memory', 'light', 1, 'request', 1),
  task('speech.transcribe', 'Voice notes', 'light', 1, 'minute', 1),
  // Week 2 (D17, D18): task names from the contracts; tiers as the decisions say, credits mock.
  task('brain.write', 'Write with AI', 'light', 1, 'request', 1),
  task('brain.extract', 'Brochure reading', 'medium', 10, 'file', 1),
  task('brain.scan', 'Website reading', 'medium', 10, 'website', 1),
  task('onboarding.suggest', 'Onboarding suggestions', 'light', 1, 'request', 1),
];

function taskConfig(name: string): MockAiTask {
  const config = MOCK_AI_TASKS.find((t) => t.task === name);
  if (config === undefined) {
    throw validationError([
      { path: ['task'], code: 'unknown_task', message: `Unknown AI task: ${name}` },
    ]);
  }
  return config;
}

// ---- State -----------------------------------------------------------------------------------------

export const MOCK_ALLOWANCE_CREDITS = 1000;
/** As the API's default user limit: this many AI starts per user per window. */
const RATE_LIMIT = { max: 10, windowMs: 60_000 };

type MockAiUsage = { businessId: string; task: string; credits: number; at: string };
type MockAiReminder = { businessId: string; userId: string; task: string; createdAt: string };
export type MockAiJob = {
  id: string;
  businessId: string;
  userId: string;
  createdAt: string;
  /** The task, e.g. `brain.write`. Older saved jobs have none: the AI test. */
  name?: string;
  /** The task's credits are recorded once, when the job is first seen completed. */
  charged: boolean;
  /** Decided once, when the job is first seen finished (see registerMockJobKind). */
  outcome?: MockJobOutcome;
};

/** How a finished job ended: failed with a code, or completed (a Write with AI job's draft). */
export type MockJobOutcome = { failureCode: string | null; draft?: BrainJobDraft | null };

type JobCompleter = (db: MockDb, job: MockAiJob) => MockJobOutcome;
const JOB_COMPLETERS = new Map<string, JobCompleter>();

/**
 * Lets another mock group finish its own jobs (Write with AI writes its draft, a brochure gets its
 * found items) the first time the job is read as finished. Data stays in the mock database, so a
 * job survives a reload; only this function is registered at load time.
 */
export function registerMockJobKind(name: string, completer: JobCompleter): void {
  JOB_COMPLETERS.set(name, completer);
}

/** Queues a mock AI job of `name` (it runs for MOCK_JOB_TIMING, then completes). */
export function addMockAiJob(
  db: MockDb,
  input: { businessId: string; userId: string; name: string },
): MockAiJob {
  const job: MockAiJob = {
    id: uuidv7(),
    businessId: input.businessId,
    userId: input.userId,
    name: input.name,
    createdAt: iso(Date.now()),
    charged: false,
  };
  getMockAi(db).jobs.push(job);
  return job;
}

/** True once the job's queued and running time has passed. */
export function isMockJobDone(job: MockAiJob, now = Date.now()): boolean {
  const { queuedMs, runningMs } = MOCK_JOB_TIMING;
  return now - Date.parse(job.createdAt) >= queuedMs + runningMs;
}

/** Decides the job's outcome on first use after it is done; null while it still runs. */
export function settleMockJob(db: MockDb, job: MockAiJob): MockJobOutcome | null {
  if (!isMockJobDone(job)) return null;
  if (job.outcome === undefined) {
    job.outcome = JOB_COMPLETERS.get(job.name ?? 'ai.test')?.(db, job) ?? { failureCode: null };
    saveMockDb();
  }
  return job.outcome;
}

export type MockAiState = {
  paused: boolean;
  usage: MockAiUsage[];
  reminders: MockAiReminder[];
  jobs: MockAiJob[];
  /** Start times of each user's AI requests, for the user rate limit. */
  starts: Record<string, number[]>;
};

/** How long a mock job stays queued, then running (tests set both to 0). */
export const MOCK_JOB_TIMING = { queuedMs: 1500, runningMs: 2500 };

type MockDbWithAi = MockDb & { ai?: MockAiState };

/** The AI part of the mock data; seeded on first use (older saved copies have none). */
export function getMockAi(db: MockDb = getMockDb()): MockAiState {
  const withAi = db as MockDbWithAi;
  withAi.ai ??= seedAi(db);
  return withAi.ai;
}

function seedAi(db: MockDb): MockAiState {
  const usage: MockAiUsage[] = [];
  const spread = (name: string, entries: [string, number][]) => {
    const business = db.businesses.find((b) => b.name === name);
    if (business === undefined) return;
    const { start } = monthPeriod(Date.now(), business.timezone);
    const days = Math.max(1, Math.ceil((Date.now() - start) / DAY_MS));
    for (const [taskName, credits] of entries) {
      // Spread the credits over the days of this month so far, the remainder on the first day.
      const perDay = Math.floor(credits / days);
      for (let day = 0; day < days; day += 1) {
        const amount = perDay + (day === 0 ? credits - perDay * days : 0);
        if (amount === 0) continue;
        const at = Math.min(start + day * DAY_MS + 9 * 60 * 60_000, Date.now() - 60_000);
        usage.push({ businessId: business.id, task: taskName, credits: amount, at: iso(at) });
      }
    }
  };
  spread('Sunrise Dental', [
    ['content.website', 400],
    ['content.blog', 300],
    ['messaging.reply', 120],
  ]);
  spread('Green Leaf Café', [
    ['images.everyday', 650],
    ['content.complex', 300],
    ['content.everyday', 80],
  ]);
  return { paused: false, usage, reminders: [], jobs: [], starts: {} };
}

function isPaused(state: MockAiState): boolean {
  return state.paused || process.env.NEXT_PUBLIC_MOCK_AI_PAUSED === '1';
}

// ---- Time in the business's timezone ----------------------------------------------------------------

const iso = (ms: number) => new Date(ms).toISOString();

/** The local date and time parts of `ms` in `timezone`. */
function zoned(ms: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(ms);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
}

/** The UTC instant of local midnight on year-month-day in `timezone`. */
function localMidnight(year: number, month: number, day: number, timezone: string): number {
  const wanted = Date.UTC(year, month - 1, day);
  let guess = wanted;
  for (let i = 0; i < 2; i += 1) {
    const p = zoned(guess, timezone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += wanted - shown;
  }
  return guess;
}

/** This calendar month in `timezone`, as UTC instants: [start, end). */
function monthPeriod(now: number, timezone: string): { start: number; end: number } {
  const { year, month } = zoned(now, timezone);
  return {
    start: localMidnight(year, month, 1, timezone),
    end: localMidnight(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1, timezone),
  };
}

function localDate(ms: number, timezone: string): string {
  const { year, month, day } = zoned(ms, timezone);
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ---- Allowance (packages/ai: percentOf, levelOf, isBlocked) -----------------------------------------

function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 100;
  return Math.floor((part * 1000) / whole) / 10;
}

function levelOf(used: number, allowance: number): AiAllowanceLevel {
  if (allowance <= 0) return 'reached';
  const percent = percentOf(used, allowance);
  if (percent >= 100) return 'reached';
  if (percent >= 80) return 'warning';
  return 'ok';
}

function allowanceState(state: MockAiState, business: MockBusiness) {
  const period = monthPeriod(Date.now(), business.timezone);
  const entries = state.usage.filter((u) => {
    const at = Date.parse(u.at);
    return u.businessId === business.id && at >= period.start && at < period.end;
  });
  const creditsUsed = entries.reduce((sum, u) => sum + u.credits, 0);
  const allowanceCredits = MOCK_ALLOWANCE_CREDITS;
  return {
    period,
    entries,
    creditsUsed,
    allowanceCredits,
    level: levelOf(creditsUsed, allowanceCredits),
  };
}

function isMuted(state: MockAiState, businessId: string, userId: string, name: string): boolean {
  return state.reminders.some(
    (r) => r.businessId === businessId && r.userId === userId && r.task === name,
  );
}

export function estimateFor(
  state: MockAiState,
  business: MockBusiness,
  userId: string,
  name: string,
  units: number,
): { estimate: AiEstimate; config: MockAiTask; allowance: ReturnType<typeof allowanceState> } {
  const config = taskConfig(name);
  if (units > config.maxUnits) {
    throw validationError([
      {
        path: ['units'],
        code: 'too_big',
        message: `${config.label} takes 1 to ${String(config.maxUnits)} ${config.unit}s.`,
      },
    ]);
  }
  const allowance = allowanceState(state, business);
  const estimatedCredits = config.creditsPerUnit * units;
  const estimate: AiEstimate = {
    task: config.task,
    taskLabel: config.label,
    tier: config.tier,
    unit: config.unit,
    units,
    maxUnits: config.maxUnits,
    estimatedCredits,
    percentOfAllowance: percentOf(estimatedCredits, allowance.allowanceCredits),
    creditsUsed: allowance.creditsUsed,
    allowanceCredits: allowance.allowanceCredits,
    level: allowance.level,
    requiresConfirmation:
      config.tier === 'heavy' &&
      config.showsHeavyNotice &&
      !isMuted(state, business.id, userId, config.task),
    blocked: config.tier === 'heavy' && !config.revenueCritical && allowance.level === 'reached',
  };
  return { estimate, config, allowance };
}

/** The checks before AI work starts, in the API's order (packages/ai admit()). */
export function admit(
  state: MockAiState,
  business: MockBusiness,
  userId: string,
  name: string,
  confirmed: boolean,
): void {
  if (isPaused(state)) {
    throw new MockApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'AI is paused, our team has been notified.',
      {
        reason: 'ai_paused',
      },
    );
  }
  const { estimate, allowance } = estimateFor(state, business, userId, name, 1);
  if (estimate.blocked) {
    throw new MockApiError(
      402,
      'AI_ALLOWANCE_REACHED',
      "This month's AI allowance is used up. Heavy AI tasks are paused until next month.",
      {
        reason: 'allowance_reached',
        task: name,
        creditsUsed: allowance.creditsUsed,
        allowanceCredits: allowance.allowanceCredits,
        periodEnd: iso(allowance.period.end),
      },
    );
  }
  if (estimate.requiresConfirmation && !confirmed) {
    throw new MockApiError(
      428,
      'AI_CONFIRM_REQUIRED',
      'This AI task uses a large share of credits. Confirm to continue.',
      { reason: 'confirm_required', estimate },
    );
  }
  const now = Date.now();
  const recent = (state.starts[userId] ?? []).filter((at) => now - at < RATE_LIMIT.windowMs);
  recent.push(now);
  state.starts[userId] = recent;
  if (recent.length > RATE_LIMIT.max) {
    const oldest = recent[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + RATE_LIMIT.windowMs - now) / 1000));
    throw new MockApiError(
      429,
      'RATE_LIMITED',
      'Too many AI requests. Try again in a few minutes.',
      {
        reason: AI_RATE_LIMITED_REASON,
        retryAfterSeconds,
      },
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }
}

// ---- Jobs ------------------------------------------------------------------------------------------

function jobView(db: MockDb, state: MockAiState, job: MockAiJob, business: MockBusiness) {
  const name = job.name ?? 'ai.test';
  const age = Date.now() - Date.parse(job.createdAt);
  const { queuedMs, runningMs } = MOCK_JOB_TIMING;
  let jobState: JobState = 'completed';
  if (age < queuedMs) jobState = 'queued';
  else if (age < queuedMs + runningMs) jobState = 'running';
  const outcome = settleMockJob(db, job);
  if (outcome?.failureCode) jobState = 'failed';
  const finished = jobState === 'completed' || jobState === 'failed';
  const finishedAt = iso(Date.parse(job.createdAt) + queuedMs + runningMs);
  if (jobState === 'completed' && !job.charged) {
    job.charged = true;
    state.usage.push({
      businessId: job.businessId,
      task: name,
      credits: MOCK_AI_TASKS.find((t) => t.task === name)?.creditsPerUnit ?? 1,
      at: finishedAt,
    });
    saveMockDb();
  }
  return {
    id: job.id,
    name,
    state: jobState,
    attempts: jobState === 'queued' ? 0 : 1,
    createdAt: job.createdAt,
    finishedAt: finished ? finishedAt : null,
    failureCode: outcome?.failureCode ?? null,
    result:
      name === 'ai.test' && jobState === 'completed'
        ? {
            text: `AI is working for ${business.name}. This is a short test reply from the mock API.`,
          }
        : null,
    // Only Write with AI jobs carry `draft` (shared/ai.ts): null until done or when nothing was written.
    ...(name === 'brain.write' ? { draft: outcome?.draft ?? null } : {}),
  };
}

// ---- Handlers --------------------------------------------------------------------------------------

function context(request: Request, businessId: string) {
  const db = getMockDb();
  const auth = authenticate(request, db);
  const { business, role } = requireBusiness(db, auth, businessId);
  return { db, auth, business, role, state: getMockAi(db) };
}

export const aiHandlers = [
  http.get(`${API}/businesses/:businessId/ai/usage`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'business.read');
      const allowance = allowanceState(state, business);
      const byTask = new Map<string, number>();
      const byDate = new Map<string, number>();
      for (const entry of allowance.entries) {
        byTask.set(entry.task, (byTask.get(entry.task) ?? 0) + entry.credits);
        const date = localDate(Date.parse(entry.at), business.timezone);
        byDate.set(date, (byDate.get(date) ?? 0) + entry.credits);
      }
      const byFeature = [...byTask]
        .map(([name, credits]) => ({
          task: name,
          label: MOCK_AI_TASKS.find((t) => t.task === name)?.label ?? name,
          credits,
        }))
        .sort((a, b) => b.credits - a.credits || a.label.localeCompare(b.label));
      const byDay: { date: string; credits: number }[] = [];
      const today = localDate(Date.now(), business.timezone);
      for (let at = allowance.period.start; at < allowance.period.end; at += DAY_MS) {
        // Noon avoids a daylight-saving shift moving the date.
        const date = localDate(at + 12 * 60 * 60_000, business.timezone);
        if (date > today) break;
        if (byDay.at(-1)?.date !== date) byDay.push({ date, credits: byDate.get(date) ?? 0 });
      }
      return ok(aiUsageSchema, {
        periodStart: iso(allowance.period.start),
        periodEnd: iso(allowance.period.end),
        timezone: business.timezone,
        creditsUsed: allowance.creditsUsed,
        allowanceCredits: allowance.allowanceCredits,
        creditsRemaining: Math.max(allowance.allowanceCredits - allowance.creditsUsed, 0),
        percentUsed: percentOf(allowance.creditsUsed, allowance.allowanceCredits),
        level: allowance.level,
        aiPaused: isPaused(state),
        byFeature,
        byDay,
      });
    }),
  ),

  http.post(`${API}/businesses/:businessId/ai/estimate`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'business.read');
      const input = parseInput(aiEstimateRequestSchema, await readBody(request));
      const { estimate } = estimateFor(state, business, auth.userId, input.task, input.units);
      return ok(aiEstimateSchema, estimate);
    }),
  ),

  http.get(`${API}/businesses/:businessId/ai/reminders`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'business.read');
      const data = state.reminders
        .filter((r) => r.businessId === business.id && r.userId === auth.userId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((r) => ({
          task: r.task,
          taskLabel: MOCK_AI_TASKS.find((t) => t.task === r.task)?.label ?? r.task,
          createdAt: r.createdAt,
        }));
      return ok(aiReminderListSchema, { data });
    }),
  ),

  http.put(`${API}/businesses/:businessId/ai/reminders/:task`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const config = taskConfig(parseInput(aiTaskNameSchema, params.task));
      if (!config.showsHeavyNotice) {
        throw validationError([
          { path: ['task'], code: 'no_notice', message: `${config.label} shows no notice.` },
        ]);
      }
      if (!isMuted(state, business.id, auth.userId, config.task)) {
        state.reminders.push({
          businessId: business.id,
          userId: auth.userId,
          task: config.task,
          createdAt: iso(Date.now()),
        });
        saveMockDb();
      }
      return noContent();
    }),
  ),

  http.delete(`${API}/businesses/:businessId/ai/reminders/:task`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { auth, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'drafts.write');
      const config = taskConfig(parseInput(aiTaskNameSchema, params.task));
      state.reminders = state.reminders.filter(
        (r) =>
          !(r.businessId === business.id && r.userId === auth.userId && r.task === config.task),
      );
      saveMockDb();
      return noContent();
    }),
  ),

  http.post(`${API}/businesses/:businessId/ai/test`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, auth, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'business.settings');
      const input = parseInput(aiTestRequestSchema, (await readBody(request)) ?? {});
      admit(state, business, auth.userId, 'ai.test', input.confirmed === true);
      const job = addMockAiJob(db, {
        businessId: business.id,
        userId: auth.userId,
        name: 'ai.test',
      });
      saveMockDb();
      return ok(aiTestResponseSchema, { jobId: job.id }, 202);
    }),
  ),

  http.get(`${API}/businesses/:businessId/jobs/:jobId`, ({ request, params }) =>
    handle(async () => {
      await delay();
      const { db, business, role, state } = context(request, String(params.businessId));
      requirePermission(role, 'business.read');
      const job = state.jobs.find((j) => j.id === params.jobId && j.businessId === business.id);
      // Another business's job and a job older than 24 hours look the same: not found.
      if (job === undefined || Date.now() - Date.parse(job.createdAt) > DAY_MS) throw notFound();
      return ok(jobStatusSchema, jobView(db, state, job, business));
    }),
  ),
];
