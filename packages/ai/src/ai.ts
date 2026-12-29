/**
 * The one AI layer (CLAUDE.md rule 20; V1 plan 4.3, 9.8; Week 1 plan days 4–5).
 *
 *   const ai = createAi({ database, provider, logger, errorReporter, rateLimits, pauseQueue });
 *   await ai.generateText('content.everyday', { input, instructions });   // inside a business context
 *
 * Modules call a task name (data: ai_feature_tiers), never a model. Every call, in order:
 * 1. The task's tier, credits and default model (ai_feature_tiers + ai_model_defaults); a business can
 *    override the model per task (business setting `ai.model_overrides`).
 * 2. AI must not be paused for the deployment (platform setting `ai.paused`, set when OpenAI refuses
 *    our account): 503 with reason ai_paused.
 *    Nor by an Owner for this business (owner-pause.ts, D41): 409 with reason ai_paused_by_owner, except for
 *    the few tasks a customer waits for.
 * 3. The monthly allowance (business setting `ai.monthly_allowance_credits`, else the platform
 *    default), counted in the business's timezone: at 100% a heavy task is refused with 402
 *    AI_ALLOWANCE_REACHED. Light and medium tasks and revenue-critical work (instant lead replies)
 *    keep running.
 * 4. A call made directly for a signed-in user counts against the per-user AI rate limit
 *    (`ai.user_rate_limit`). Work queued for a user was counted when it was queued (`admit`).
 * 5. The provider call (official SDK, timeout, limited retries).
 * 6. One ai_usage row: task, provider, model, tokens / images / audio, our estimated cost in micro-USD
 *    (D14) and the credits charged (credits_per_unit × units). Users see credits only.
 *
 * Logs and Sentry get metadata only (task, model, tokens, credits, IDs): never prompts or outputs.
 *
 * Provider failures: rate limit or outage → 503 SERVICE_UNAVAILABLE (the job retries). OpenAI refusing
 * our account (no credit, spend limit, invalid key) → AI is paused for the deployment, our team is
 * alerted through Sentry (tag alert=ai_account; never the client) and the AI queue is paused until
 * `pnpm ai:resume`.
 */
import type {
  AiAllowanceLevel,
  AiEstimate,
  AiReminderList,
  AiUsage,
} from '@marketing-os/contracts';
import { AI_RATE_LIMITED_REASON } from '@marketing-os/contracts';
import {
  ContextError,
  getContext,
  InternalError,
  RateLimitedError,
  ServiceUnavailableError,
  ValidationError,
  type ErrorReporter,
  type ExecutionContext,
  type Logger,
} from '@marketing-os/core';
import type { AiTaskConfig, AiUsageStore, PlatformStore } from '@marketing-os/db';
import { z } from 'zod';
import { estimateCostMicros, modelPricesSchema, type ModelPrices } from './cost.js';
import {
  AiAllowanceReachedError,
  AiConfirmRequiredError,
  aiPausedError,
  AiProviderError,
} from './errors.js';
import { aiPausedByOwnerError, isStoppedByOwner, readOwnerPause } from './owner-pause.js';
import { daysSoFar, monthPeriod, type Period } from './period.js';
import type { AiProvider, JsonOutputSchema, ProviderUsage } from './provider.js';

/** Platform settings (global, data). */
export const PLATFORM_SETTING = {
  paused: 'ai.paused',
  defaultAllowance: 'ai.default_monthly_allowance_credits',
  userRateLimit: 'ai.user_rate_limit',
  modelPrices: 'ai.model_prices',
} as const;

/** Business settings (business_settings, data). */
export const BUSINESS_SETTING = {
  allowance: 'ai.monthly_allowance_credits',
  modelOverrides: 'ai.model_overrides',
} as const;

export const WARNING_PERCENT = 80;

/** `businessId`: the business whose call paused AI (day 6: `pnpm ai:resume` logs the resume there). */
export const aiPausedSettingSchema = z.object({
  since: z.string(),
  code: z.string().optional(),
  businessId: z.uuid().optional(),
});
const pausedSchema = aiPausedSettingSchema;
const LEVEL_RANK: Record<AiAllowanceLevel, number> = { ok: 0, warning: 1, reached: 2 };
const allowanceSchema = z.int().nonnegative();
const userRateLimitSchema = z.object({
  max: z.int().positive(),
  windowSeconds: z.int().positive(),
});
const modelOverridesSchema = z.record(z.string(), z.string().min(1).max(100));

/** What the AI layer needs from the database: global reads and the usage-by-day report. */
export interface AiDatabase {
  platform: PlatformStore;
  aiUsage: AiUsageStore;
}

/** The month's usage reached a new level with the call that just finished. */
export interface AiAllowanceLevelChange {
  level: 'warning' | 'reached';
  creditsUsed: number;
  allowanceCredits: number;
  /** The month (business timezone) as UTC instants. */
  periodStart: string;
  periodEnd: string;
}

/** AI was paused for the deployment by the call that just failed (the first pause only). */
export interface AiPauseEvent {
  since: string;
  /** The provider's error code (e.g. insufficient_quota), never its message. */
  providerCode: string | undefined;
}

/**
 * Hooks for the activity log and notifications (day 6), run in the business context of the call.
 * A failing hook never fails the AI call (the provider is already paid): it is logged and reported.
 */
export interface AiEvents {
  /** After the call that took this month's usage to 80% (warning) or 100% (reached). */
  onAllowanceLevel?: (change: AiAllowanceLevelChange) => Promise<void>;
  /** After the call that paused AI. */
  onPaused?: (event: AiPauseEvent) => Promise<void>;
}

/** Same contract as the API's rate-limit store (Redis): one counter per key and window. */
export interface AiRateLimitStore {
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
}

export interface AiOptions {
  database: AiDatabase;
  provider: AiProvider;
  logger: Logger;
  errorReporter: ErrorReporter;
  /** Per-user rate limit. Without it (worker) the limit is not counted. */
  rateLimits?: AiRateLimitStore | undefined;
  /** Called once when AI is paused (the worker pauses the `ai` queue). */
  onPause?: (() => Promise<void>) | undefined;
  /** Activity log and notification hooks (day 6). */
  events?: AiEvents | undefined;
  now?: () => Date;
  /** How long task and price data is cached. Default 60 s. */
  cacheMs?: number;
}

export interface CallOptions {
  /** The BullMQ job making the call, stored with the usage. */
  jobId?: string | undefined;
}

export interface GenerateTextInput extends CallOptions {
  input: string;
  instructions?: string | undefined;
  maxOutputTokens?: number | undefined;
}

/** Structured output (day 9): see JsonOutputSchema (provider.ts). */
export interface GenerateJsonInput extends GenerateTextInput {
  schema: JsonOutputSchema;
}

export interface GenerateImageInput extends CallOptions {
  prompt: string;
  /** Images to generate; each is one unit. Default 1. */
  count?: number;
  size?: string | undefined;
}

export interface EmbedInput extends CallOptions {
  input: string[];
}

export interface TranscribeInput extends CallOptions {
  audio: Uint8Array;
  fileName: string;
  language?: string | undefined;
}

export interface AdmitInput {
  task: string;
  units?: number;
  /** The user confirmed the heavy-task notice. */
  confirmed?: boolean;
}

export interface Ai {
  generateText(task: string, input: GenerateTextInput): Promise<{ text: string; credits: number }>;
  /**
   * A text task whose answer is JSON matching `input.schema` (the model's structured output).
   * `json` is the parsed answer, or undefined when the text is not JSON. The answer is untrusted:
   * validate it with Zod. Metered like generateText (one unit).
   */
  generateJson(task: string, input: GenerateJsonInput): Promise<{ json: unknown; credits: number }>;
  generateImage(
    task: string,
    input: GenerateImageInput,
  ): Promise<{ images: string[]; credits: number }>;
  /**
   * `model` is `<provider>/<model>` (e.g. `openai/text-embedding-3-small`): store it with the vectors.
   * Vectors from different models (or from the fake provider) cannot be compared. Internal only:
   * never shown to users (D14).
   */
  embed(
    task: string,
    input: EmbedInput,
  ): Promise<{ vectors: number[][]; model: string; credits: number }>;
  transcribe(task: string, input: TranscribeInput): Promise<{ text: string; credits: number }>;
  /**
   * The `<provider>/<model>` that `embed` would use now for this embedding task in the current
   * business (same form as embed's `model`). No call, no charge. Internal only (D14).
   */
  embeddingModel(task: string): Promise<string>;

  /** This month's usage card (GET …/ai/usage). */
  usage(): Promise<AiUsage>;
  /** The heavy-task notice (POST …/ai/estimate). No side effects. */
  estimate(task: string, units?: number): Promise<AiEstimate>;
  /**
   * Before queueing AI work for a signed-in user: AI not paused, the heavy task confirmed (unless the
   * user turned the notice off), the allowance, and the per-user rate limit. Returns the estimate.
   */
  admit(input: AdmitInput): Promise<AiEstimate>;

  /** The signed-in user's "don't remind me" choices in this business. */
  listReminders(): Promise<AiReminderList>;
  /** "Don't remind me for this task" (heavy-notice tasks only). Idempotent. */
  muteReminder(task: string): Promise<void>;
  /** Show the notice again. Idempotent. */
  unmuteReminder(task: string): Promise<void>;

  /** True while AI is paused for the deployment (not: by the Owner of a business, owner-pause.ts). */
  isPaused(): Promise<boolean>;
}

interface Cached<T> {
  value: T;
  at: number;
}

interface AllowanceState {
  period: Period;
  timezone: string;
  creditsUsed: number;
  allowanceCredits: number;
  percentUsed: number;
  level: AiAllowanceLevel;
}

/** Percent with one decimal, rounded down. An allowance of 0 counts as 100% used. */
/** The parsed structured answer, or undefined when the text is not JSON. */
export function parseJsonAnswer(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 100;
  return Math.floor((part * 1000) / whole) / 10;
}

export function levelOf(creditsUsed: number, allowanceCredits: number): AiAllowanceLevel {
  if (allowanceCredits <= 0) return 'reached';
  const percent = percentOf(creditsUsed, allowanceCredits);
  if (percent >= 100) return 'reached';
  if (percent >= WARNING_PERCENT) return 'warning';
  return 'ok';
}

function unknownTask(task: string): ValidationError {
  return new ValidationError('The request is invalid.', {
    details: {
      issues: [{ path: 'task', code: 'unknown_task', message: `Unknown AI task: ${task}` }],
    },
  });
}

export function createAi(options: AiOptions): Ai {
  const { database, provider, logger, errorReporter } = options;
  const now = options.now ?? (() => new Date());
  const cacheMs = options.cacheMs ?? 60_000;
  let tasksCache: Cached<Map<string, AiTaskConfig>> | undefined;
  let pricesCache: Cached<ModelPrices> | undefined;

  async function tasks(): Promise<Map<string, AiTaskConfig>> {
    const at = Date.now();
    if (tasksCache !== undefined && at - tasksCache.at < cacheMs) return tasksCache.value;
    const list = await database.platform.listAiTasks();
    tasksCache = { value: new Map(list.map((t) => [t.task, t])), at };
    return tasksCache.value;
  }

  async function prices(): Promise<ModelPrices> {
    const at = Date.now();
    if (pricesCache !== undefined && at - pricesCache.at < cacheMs) return pricesCache.value;
    const parsed = modelPricesSchema.safeParse(
      await database.platform.getSetting(PLATFORM_SETTING.modelPrices),
    );
    const value = parsed.success ? parsed.data : {};
    if (!parsed.success) logger.error('ai.model_prices platform setting is missing or invalid');
    pricesCache = { value, at };
    return value;
  }

  async function taskConfig(task: string): Promise<AiTaskConfig> {
    const config = (await tasks()).get(task);
    if (config === undefined) throw unknownTask(task);
    return config;
  }

  async function businessSetting(ctx: ExecutionContext, key: string): Promise<unknown> {
    const row = await ctx.db.businessSetting.findFirst({ where: { key }, select: { value: true } });
    return row === null ? undefined : row.value;
  }

  async function paused(): Promise<boolean> {
    const value = await database.platform.getSetting(PLATFORM_SETTING.paused);
    return pausedSchema.safeParse(value).success;
  }

  /** First the Owner's switch: it ends a queued job, where our own pause would let it wait. */
  async function assertNotPaused(task: string): Promise<void> {
    if (await isStoppedByOwner(database.platform, { task })) throw aiPausedByOwnerError();
    if (await paused()) throw aiPausedError();
  }

  async function allowanceState(ctx: ExecutionContext): Promise<AllowanceState> {
    const business = await ctx.db.business.findFirst({ select: { timezone: true } });
    if (business === null) throw new ContextError('The business of the context does not exist.');
    const timezone = business.timezone;
    const period = monthPeriod(now(), timezone);
    const [sum, own, platformDefault] = await Promise.all([
      ctx.db.aiUsage.aggregate({
        where: { createdAt: { gte: period.start, lt: period.end } },
        _sum: { credits: true },
      }),
      businessSetting(ctx, BUSINESS_SETTING.allowance),
      database.platform.getSetting(PLATFORM_SETTING.defaultAllowance),
    ]);
    const ownAllowance = allowanceSchema.safeParse(own);
    const defaultAllowance = allowanceSchema.safeParse(platformDefault);
    if (!defaultAllowance.success && !ownAllowance.success) {
      logger.error('ai.default_monthly_allowance_credits platform setting is missing or invalid');
    }
    const allowanceCredits = ownAllowance.success
      ? ownAllowance.data
      : defaultAllowance.success
        ? defaultAllowance.data
        : 0;
    const creditsUsed = sum._sum.credits ?? 0;
    return {
      period,
      timezone,
      creditsUsed,
      allowanceCredits,
      percentUsed: percentOf(creditsUsed, allowanceCredits),
      level: levelOf(creditsUsed, allowanceCredits),
    };
  }

  /** Is the heavy task blocked at this allowance level? Revenue-critical work never is. */
  function isBlocked(config: AiTaskConfig, state: AllowanceState): boolean {
    return config.tier === 'heavy' && !config.revenueCritical && state.level === 'reached';
  }

  function assertAllowed(config: AiTaskConfig, state: AllowanceState): void {
    if (isBlocked(config, state)) {
      throw new AiAllowanceReachedError({
        task: config.task,
        creditsUsed: state.creditsUsed,
        allowanceCredits: state.allowanceCredits,
        periodEnd: state.period.end.toISOString(),
      });
    }
  }

  async function membershipId(ctx: ExecutionContext): Promise<string | undefined> {
    if (ctx.userId === undefined) return undefined;
    const membership = await ctx.db.membership.findFirst({
      where: { userId: ctx.userId, status: 'active', removedAt: null },
      select: { id: true },
    });
    return membership?.id;
  }

  async function requireMembershipId(ctx: ExecutionContext): Promise<string> {
    const id = await membershipId(ctx);
    // requireBusiness has already checked the membership; missing here is a bug.
    if (id === undefined) throw new ContextError('No active membership for the signed-in user.');
    return id;
  }

  async function muted(ctx: ExecutionContext, task: string): Promise<boolean> {
    const id = await membershipId(ctx);
    if (id === undefined) return false;
    const row = await ctx.db.aiNoticePreference.findFirst({
      where: { membershipId: id, task },
      select: { id: true },
    });
    return row !== null;
  }

  function checkUnits(config: AiTaskConfig, units: number): void {
    if (!Number.isInteger(units) || units < 1 || units > config.maxUnits) {
      throw new ValidationError('The request is invalid.', {
        details: {
          issues: [
            {
              path: 'units',
              code: 'too_big',
              message: `${config.label} takes 1 to ${String(config.maxUnits)} ${config.unit}s.`,
            },
          ],
        },
      });
    }
  }

  async function estimateIn(
    ctx: ExecutionContext,
    task: string,
    units: number,
  ): Promise<{ estimate: AiEstimate; config: AiTaskConfig; state: AllowanceState }> {
    const config = await taskConfig(task);
    checkUnits(config, units);
    const [state, isMuted] = await Promise.all([allowanceState(ctx), muted(ctx, task)]);
    const estimatedCredits = config.creditsPerUnit * units;
    const estimate: AiEstimate = {
      task,
      taskLabel: config.label,
      tier: config.tier,
      unit: config.unit,
      units,
      maxUnits: config.maxUnits,
      estimatedCredits,
      percentOfAllowance: percentOf(estimatedCredits, state.allowanceCredits),
      creditsUsed: state.creditsUsed,
      allowanceCredits: state.allowanceCredits,
      level: state.level,
      requiresConfirmation: config.tier === 'heavy' && config.showsHeavyNotice && !isMuted,
      blocked: isBlocked(config, state),
    };
    return { estimate, config, state };
  }

  async function checkUserRate(ctx: ExecutionContext): Promise<void> {
    if (options.rateLimits === undefined || ctx.userId === undefined) return;
    const parsed = userRateLimitSchema.safeParse(
      await database.platform.getSetting(PLATFORM_SETTING.userRateLimit),
    );
    if (!parsed.success) return;
    const { max, windowSeconds } = parsed.data;
    let hit: { count: number; resetMs: number };
    try {
      hit = await options.rateLimits.hit(`rl:ai:user:${ctx.userId}`, windowSeconds * 1000);
    } catch (error) {
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
    if (hit.count > max) {
      throw new RateLimitedError('Too many AI requests. Try again in a few minutes.', {
        details: {
          reason: AI_RATE_LIMITED_REASON,
          retryAfterSeconds: Math.max(1, Math.ceil(hit.resetMs / 1000)),
        },
      });
    }
  }

  /** Runs an event hook; a failure is logged and reported, never thrown. */
  async function fireEvent(name: string, ctx: ExecutionContext, run: () => Promise<void>) {
    try {
      await run();
    } catch (hookError) {
      errorReporter.captureException(hookError, {
        requestId: ctx.requestId,
        tags: { alert: 'ai_event_failed', event: name, businessId: ctx.businessId ?? 'none' },
      });
      logger.error({ err: hookError, event: name }, 'ai event hook failed');
    }
  }

  async function pauseAi(error: AiProviderError, ctx: ExecutionContext): Promise<void> {
    if (!(await paused())) {
      const since = now().toISOString();
      await database.platform.setSetting(PLATFORM_SETTING.paused, {
        since,
        ...(error.providerCode === undefined ? {} : { code: error.providerCode }),
        ...(ctx.businessId === undefined ? {} : { businessId: ctx.businessId }),
      });
      const onPaused = options.events?.onPaused;
      if (onPaused !== undefined) {
        await fireEvent('paused', ctx, () => onPaused({ since, providerCode: error.providerCode }));
      }
    }
    // Our team is alerted (Sentry alert rule on alert=ai_account); the client only sees "paused".
    errorReporter.captureException(error, {
      requestId: ctx.requestId,
      tags: {
        alert: 'ai_account',
        providerCode: error.providerCode ?? 'unknown',
        businessId: ctx.businessId ?? 'none',
      },
    });
    logger.error(
      { providerCode: error.providerCode, status: error.status },
      'AI paused: the provider refused our account; run pnpm ai:resume once it is fixed',
    );
    if (options.onPause !== undefined) {
      try {
        await options.onPause();
      } catch (pauseError) {
        logger.error({ err: pauseError }, 'could not pause the AI queue');
      }
    }
  }

  /** Maps a provider failure to the error the caller sees; pauses AI on an account problem. */
  async function providerFailure(
    error: unknown,
    ctx: ExecutionContext,
    task: string,
  ): Promise<Error> {
    if (!(error instanceof AiProviderError))
      return error instanceof Error ? error : new InternalError();
    switch (error.kind) {
      case 'unavailable':
        return new ServiceUnavailableError(undefined, { cause: error });
      case 'account':
        await pauseAi(error, ctx);
        return aiPausedError(error);
      case 'configuration':
        errorReporter.captureException(error, {
          requestId: ctx.requestId,
          tags: { alert: 'ai_configuration', task, providerCode: error.providerCode ?? 'unknown' },
        });
        return new InternalError(undefined, { cause: error });
      case 'invalid_request':
        return new InternalError(undefined, { cause: error });
    }
  }

  async function modelFor(ctx: ExecutionContext, config: AiTaskConfig): Promise<string> {
    const overrides = modelOverridesSchema.safeParse(
      await businessSetting(ctx, BUSINESS_SETTING.modelOverrides),
    );
    return overrides.success ? (overrides.data[config.task] ?? config.model) : config.model;
  }

  /**
   * Runs one metered call: steps 1–6 in the header. `units` is the number of units charged.
   */
  async function metered<R>(
    task: string,
    capability: AiTaskConfig['capability'],
    units: number,
    callOptions: CallOptions,
    call: (model: string) => Promise<R & { usage: ProviderUsage; imageCount?: number }>,
  ): Promise<R & { credits: number }> {
    const ctx = getContext();
    const businessId = ctx.requireBusinessId();
    const config = await taskConfig(task);
    if (config.capability !== capability) {
      throw new InternalError(undefined, {
        cause: new Error(`AI task ${task} is a ${config.capability} task, not ${capability}.`),
      });
    }
    checkUnits(config, units);
    await assertNotPaused(task);
    const before = await allowanceState(ctx);
    assertAllowed(config, before);
    if (ctx.actorType === 'user') await checkUserRate(ctx);

    const model = await modelFor(ctx, config);
    const meta = { task, tier: config.tier, model, provider: provider.name, businessId };
    const started = Date.now();
    let result: R & { usage: ProviderUsage; imageCount?: number };
    try {
      result = await call(model);
    } catch (error) {
      const failure = await providerFailure(error, ctx, task);
      logger.warn(
        {
          ...meta,
          durationMs: Date.now() - started,
          kind: error instanceof AiProviderError ? error.kind : 'unexpected',
          providerCode: error instanceof AiProviderError ? error.providerCode : undefined,
        },
        'ai call failed',
      );
      throw failure;
    }

    const credits = config.creditsPerUnit * units;
    const costMicros = estimateCostMicros(await prices(), model, result.usage);
    if (costMicros === undefined)
      logger.error({ model }, 'no price for AI model; cost recorded as 0');
    try {
      await ctx.db.aiUsage.create({
        data: {
          businessId,
          userId: ctx.userId ?? null,
          task,
          tier: config.tier,
          provider: provider.name,
          model,
          inputTokens: result.usage.inputTokens,
          cachedInputTokens: result.usage.cachedInputTokens,
          outputTokens: result.usage.outputTokens,
          images: result.imageCount ?? 0,
          audioSeconds: result.usage.audioSeconds,
          units,
          estimatedCostMicros: costMicros ?? 0,
          costCurrency: 'USD',
          credits,
          jobId: callOptions.jobId ?? null,
          correlationId: ctx.correlationId,
        },
      });
    } catch (error) {
      // The provider has already been paid: do not fail (a retry would pay again). Alert the team.
      errorReporter.captureException(error, {
        requestId: ctx.requestId,
        tags: { alert: 'ai_usage_not_recorded', task, businessId },
      });
      logger.error({ ...meta, credits }, 'ai usage could not be recorded');
    }
    // 80% and 100% of the month (V1 plan 9.8): tell the hooks once the call crossed a level. Usage
    // read before the call can be a little stale under concurrency; the hooks deduplicate.
    const afterLevel = levelOf(before.creditsUsed + credits, before.allowanceCredits);
    const onAllowanceLevel = options.events?.onAllowanceLevel;
    if (
      onAllowanceLevel !== undefined &&
      afterLevel !== 'ok' &&
      LEVEL_RANK[afterLevel] > LEVEL_RANK[before.level]
    ) {
      await fireEvent('allowance_level', ctx, () =>
        onAllowanceLevel({
          level: afterLevel,
          creditsUsed: before.creditsUsed + credits,
          allowanceCredits: before.allowanceCredits,
          periodStart: before.period.start.toISOString(),
          periodEnd: before.period.end.toISOString(),
        }),
      );
    }
    logger.info(
      {
        ...meta,
        durationMs: Date.now() - started,
        inputTokens: result.usage.inputTokens,
        cachedInputTokens: result.usage.cachedInputTokens,
        outputTokens: result.usage.outputTokens,
        audioSeconds: result.usage.audioSeconds,
        images: result.imageCount ?? 0,
        units,
        credits,
        costMicros,
        jobId: callOptions.jobId,
      },
      'ai call',
    );
    const { usage: _usage, imageCount: _imageCount, ...rest } = result;
    return { ...(rest as R), credits };
  }

  return {
    generateText(task, input) {
      return metered(task, 'text', 1, input, (model) =>
        provider.generateText({
          model,
          input: input.input,
          instructions: input.instructions,
          maxOutputTokens: input.maxOutputTokens,
        }),
      );
    },

    generateJson(task, input) {
      return metered(task, 'text', 1, input, async (model) => {
        const result = await provider.generateText({
          model,
          input: input.input,
          instructions: input.instructions,
          maxOutputTokens: input.maxOutputTokens,
          jsonSchema: input.schema,
        });
        return { json: parseJsonAnswer(result.text), usage: result.usage };
      });
    },

    generateImage(task, input) {
      const count = input.count ?? 1;
      return metered(task, 'image', count, input, async (model) => {
        const result = await provider.generateImage({
          model,
          prompt: input.prompt,
          count,
          size: input.size,
        });
        return { images: result.images, usage: result.usage, imageCount: result.images.length };
      });
    },

    embed(task, input) {
      return metered(task, 'embedding', 1, input, async (model) => {
        const result = await provider.embed({ model, input: input.input });
        return { vectors: result.vectors, usage: result.usage, model: `${provider.name}/${model}` };
      });
    },

    async embeddingModel(task) {
      const config = await taskConfig(task);
      if (config.capability !== 'embedding') {
        throw new InternalError(undefined, {
          cause: new Error(`AI task ${task} is a ${config.capability} task, not embedding.`),
        });
      }
      return `${provider.name}/${await modelFor(getContext(), config)}`;
    },

    transcribe(task, input) {
      return metered(task, 'transcription', 1, input, (model) =>
        provider.transcribe({
          model,
          audio: input.audio,
          fileName: input.fileName,
          language: input.language,
        }),
      );
    },

    async usage() {
      const ctx = getContext();
      const businessId = ctx.requireBusinessId();
      const state = await allowanceState(ctx);
      const [byTask, daily, taskMap, isPaused, ownerPause] = await Promise.all([
        ctx.db.aiUsage.groupBy({
          by: ['task'],
          where: { createdAt: { gte: state.period.start, lt: state.period.end } },
          _sum: { credits: true },
        }),
        database.aiUsage.creditsByDay(
          businessId,
          state.period.start,
          state.period.end,
          state.timezone,
        ),
        tasks(),
        paused(),
        readOwnerPause(),
      ]);
      const dailyMap = new Map(daily.map((d) => [d.date, d.credits]));
      const byFeature = byTask
        .map((row) => ({
          task: row.task,
          label: taskMap.get(row.task)?.label ?? row.task,
          credits: row._sum.credits ?? 0,
        }))
        .sort((a, b) => b.credits - a.credits || a.label.localeCompare(b.label));
      return {
        periodStart: state.period.start.toISOString(),
        periodEnd: state.period.end.toISOString(),
        timezone: state.timezone,
        creditsUsed: state.creditsUsed,
        allowanceCredits: state.allowanceCredits,
        creditsRemaining: Math.max(state.allowanceCredits - state.creditsUsed, 0),
        percentUsed: state.percentUsed,
        level: state.level,
        aiPaused: isPaused,
        aiPausedByOwner: ownerPause !== null,
        byFeature,
        byDay: daysSoFar(state.period, now(), state.timezone).map((date) => ({
          date,
          credits: dailyMap.get(date) ?? 0,
        })),
      };
    },

    async estimate(task, units = 1) {
      return (await estimateIn(getContext(), task, units)).estimate;
    },

    async admit({ task, units = 1, confirmed = false }) {
      const ctx = getContext();
      await assertNotPaused(task);
      const { estimate, config, state } = await estimateIn(ctx, task, units);
      assertAllowed(config, state);
      if (estimate.requiresConfirmation && !confirmed) throw new AiConfirmRequiredError(estimate);
      await checkUserRate(ctx);
      return estimate;
    },

    async listReminders() {
      const ctx = getContext();
      const id = await requireMembershipId(ctx);
      const [rows, taskMap] = await Promise.all([
        ctx.db.aiNoticePreference.findMany({
          where: { membershipId: id },
          orderBy: { createdAt: 'asc' },
          select: { task: true, createdAt: true },
        }),
        tasks(),
      ]);
      return {
        data: rows.map((row) => ({
          task: row.task,
          taskLabel: taskMap.get(row.task)?.label ?? row.task,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },

    async muteReminder(task) {
      const ctx = getContext();
      const config = await taskConfig(task);
      if (!config.showsHeavyNotice) {
        throw new ValidationError('The request is invalid.', {
          details: {
            issues: [
              { path: 'task', code: 'no_notice', message: `${config.label} shows no notice.` },
            ],
          },
        });
      }
      const businessId = ctx.requireBusinessId();
      const id = await requireMembershipId(ctx);
      await ctx.db.aiNoticePreference.upsert({
        where: { businessId_membershipId_task: { businessId, membershipId: id, task } },
        create: { businessId, membershipId: id, task },
        update: {},
      });
    },

    async unmuteReminder(task) {
      const ctx = getContext();
      await taskConfig(task);
      const id = await requireMembershipId(ctx);
      await ctx.db.aiNoticePreference.deleteMany({ where: { membershipId: id, task } });
    },

    isPaused: paused,
  };
}
