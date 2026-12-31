/**
 * The public form endpoint (Week 4 plan day 27; contracts modules/website/forms.ts; review F1 to F11). The first route a
 * visitor's browser calls: no sign-in, base `/api/v1/public/forms`.
 *
 * - The business and the site come from the request's `Origin`, through the live host claims (`@marketing-os/db/site-hosts`,
 *   D38), never from the body (F1). The form is then looked up in that business's own context, in the site's **live**
 *   version (F2): an unknown host, a form of another business, or one that is not live are all 404.
 * - CORS: only that origin, never `*` and never credentials (F9). An origin we do not know gets no CORS header at all.
 * - Spam (honeypot, faster than the minimum fill time, a missing, broken or old start token) gets the same answer as a good
 *   submission, and is stored with its reason only: no answers, no IP address (F7, F8).
 * - Limits: per IP and form, and per form (F5); the body is at most 64 KB (F10). The answers are checked against the live
 *   form's fields, and an unknown one is refused (F10).
 * - A good submission goes through `contacts.fromWebsiteForm` (F4); our own submission row and the team's alert are written
 *   in the same transaction. The answer never says what happened to the contact (F8).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  FORM_LIMITS,
  formStartResponseSchema,
  publicFormSubmitRequestSchema,
  publicFormSubmitResponseSchema,
  publishedFormSchema,
  type ConsentChannel,
  type PublicFormSubmitRequest,
  type PublishedForm,
} from '@marketing-os/contracts';
import type { FORM_SPAM_REASONS } from '@marketing-os/contracts';
import {
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
  ValidationError,
  getContext,
} from '@marketing-os/core';
import type { TenantDatabase } from '@marketing-os/core';
import type { SiteHostStore } from '@marketing-os/db/site-hosts';
import type { TenantTransaction } from '@marketing-os/db';
import { asSystemIn, contacts, notifyRoles } from '@marketing-os/gateway';
import {
  FORM_SUBMISSION_PRIVACY_DAYS,
  formPrivacyCleanupJob,
  scheduleTask,
} from '@marketing-os/queue';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { RateLimitStore } from '../../auth/rate-limit.js';
import { sendJson } from '../../http.js';

/** Under `/api/v1`. */
export const PUBLIC_FORMS_PATH = '/api/v1/public/forms';

type FormSpamReason = (typeof FORM_SPAM_REASONS)[number];

export interface PublicFormLimits {
  /** Submissions a minute from one IP address to one form. */
  perIpAndFormPerMinute: number;
  /** Submissions a minute to one form, from anywhere. */
  perFormPerMinute: number;
  /** Faster than this from `start` to submit is spam. */
  minFillSeconds: number;
  /** A start token is good for this long. */
  startTokenHours: number;
}

/** The defaults of review F5 and F7. */
export const PUBLIC_FORM_LIMITS: PublicFormLimits = {
  perIpAndFormPerMinute: 5,
  perFormPerMinute: 60,
  minFillSeconds: FORM_LIMITS.minFillSeconds,
  startTokenHours: FORM_LIMITS.startTokenHours,
};

export interface PublicFormDependencies {
  database: TenantDatabase;
  siteHosts: SiteHostStore;
  rateLimits: RateLimitStore;
  /** Signs the start tokens. Null: the routes answer 503 (FORMS_TOKEN_SECRET is not set). */
  tokenKey: Buffer | null;
  limits?: PublicFormLimits;
  now?: () => Date;
}

export class FormTokenConfigError extends Error {}

/** FORMS_TOKEN_SECRET: at least 32 characters. Locally, without it, a key of this process only. */
export function formTokenKeyFromEnv(
  env: NodeJS.ProcessEnv,
  appEnv: string,
  warn: (message: string) => void,
): Buffer | null {
  const secret = env.FORMS_TOKEN_SECRET?.trim() ?? '';
  if (secret.length >= 32) return Buffer.from(secret, 'utf8');
  if (secret !== '')
    throw new FormTokenConfigError('FORMS_TOKEN_SECRET must be at least 32 characters.');
  if (appEnv === 'local') {
    warn('FORMS_TOKEN_SECRET is not set: website forms use a key of this process only.');
    return Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  }
  warn('FORMS_TOKEN_SECRET is not set: website forms answer 503 SERVICE_UNAVAILABLE.');
  return null;
}

// ---- Start tokens ---------------------------------------------------------------------------------------------------

const TOKEN_VERSION = 'v1';

function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function startToken(
  key: Buffer,
  businessId: string,
  formId: string,
  issuedAt: number,
): string {
  return `${TOKEN_VERSION}.${issuedAt}.${sign(key, `${TOKEN_VERSION}.${businessId}.${formId}.${issuedAt}`)}`;
}

/** When the token was issued, or null when it is not ours for this business and form. */
export function tokenIssuedAt(
  key: Buffer,
  token: string,
  businessId: string,
  formId: string,
): number | null {
  const [version, issued, signature, ...rest] = token.split('.');
  if (
    version !== TOKEN_VERSION ||
    rest.length > 0 ||
    issued === undefined ||
    signature === undefined
  )
    return null;
  if (!/^\d{1,16}$/.test(issued)) return null;
  const expected = Buffer.from(sign(key, `${TOKEN_VERSION}.${businessId}.${formId}.${issued}`));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Number(issued);
}

// ---- Origin and form ------------------------------------------------------------------------------------------------

/** The host of a browser's `Origin`, or null. Only https, and http for local hosts. */
export function originHost(origin: string | undefined): string | null {
  if (origin === undefined || origin === 'null') return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return url.host;
}

interface LiveForm {
  businessId: string;
  siteId: string;
  siteVersionId: string;
  form: PublishedForm;
}

/** Runs in the business's context: the site's live version, and the form in it. */
async function liveForm(businessId: string, siteId: string, formId: string): Promise<LiveForm> {
  const db = getContext().db;
  const site = await db.site.findFirst({
    where: { id: siteId, deletedAt: null },
    select: { liveVersionId: true },
  });
  if (site?.liveVersionId === null || site === null) throw new NotFoundError();
  const version = await db.siteVersion.findFirst({
    where: { id: site.liveVersionId },
    select: { id: true, forms: true },
  });
  const forms = publishedFormSchema.array().safeParse(version?.forms);
  const form = forms.success ? forms.data.find((f) => f.id === formId) : undefined;
  if (version === null || form === undefined) throw new NotFoundError();
  return { businessId, siteId, siteVersionId: version.id, form };
}

// ---- Answers --------------------------------------------------------------------------------------------------------

const emailSchema = z.email();
const dateSchema = z.iso.date();

/** Plain words per field key; empty when every answer fits the form. */
export function answerProblems(
  form: PublishedForm,
  answers: Record<string, string>,
): Record<string, string> {
  const problems: Record<string, string> = {};
  const known = new Set(form.fields.map((f) => f.id));
  for (const key of Object.keys(answers)) {
    if (!known.has(key)) problems[key] = 'This question is not on the form.';
  }
  for (const field of form.fields) {
    const value = (answers[field.id] ?? '').trim();
    if (value === '') {
      if (field.required) problems[field.id] = 'Please fill this in.';
      continue;
    }
    switch (field.type) {
      case 'text':
        if (value.length > 500 || /[\r\n]/.test(value))
          problems[field.id] = 'Please keep this to one short line.';
        break;
      case 'long_text':
        break;
      case 'phone': {
        const digits = value.replace(/\D/g, '');
        if (!/^\+?[\d\s().-]+$/.test(value) || digits.length < 6 || digits.length > 15)
          problems[field.id] = 'Please enter a phone number.';
        break;
      }
      case 'email':
        if (!emailSchema.safeParse(value).success)
          problems[field.id] = 'Please enter an email address.';
        break;
      case 'number':
        if (!/^-?\d{1,15}([.,]\d{1,6})?$/.test(value))
          problems[field.id] = 'Please enter a number.';
        break;
      case 'choice':
        if (!(field.options ?? []).includes(value))
          problems[field.id] = 'Please choose one of the options.';
        break;
      case 'date':
        if (!dateSchema.safeParse(value).success) problems[field.id] = 'Please enter a date.';
        break;
    }
  }
  return problems;
}

const UTM_KEYS = ['source', 'medium', 'campaign', 'content', 'term'] as const;

/** The path and the five `utm_*` values of the page's address. Nothing else of it is kept. */
export function pageOf(
  pageUrl: string,
): { path: string; utm: Record<(typeof UTM_KEYS)[number], string | null> } | null {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const utm = Object.fromEntries(
    UTM_KEYS.map((key) => {
      const value = url.searchParams.get(`utm_${key}`)?.trim() ?? '';
      return [key, value === '' ? null : value.slice(0, 200)];
    }),
  ) as Record<(typeof UTM_KEYS)[number], string | null>;
  return { path: url.pathname.slice(0, 2000), utm };
}

/** The hidden task that clears IP addresses and browsers after 90 days (F11): one per business while any are kept. */
async function ensurePrivacyCleanup(tx: TenantTransaction, from: Date): Promise<void> {
  const waiting = await tx.scheduledTask.findFirst({
    where: {
      kind: formPrivacyCleanupJob.name,
      hidden: true,
      status: { in: ['scheduled', 'running'] },
    },
    select: { id: true },
  });
  if (waiting !== null) return;
  const ctx = getContext();
  await scheduleTask(
    tx,
    formPrivacyCleanupJob,
    { businessId: ctx.requireBusinessId(), correlationId: ctx.correlationId },
    {
      runAt: new Date(from.getTime() + (FORM_SUBMISSION_PRIVACY_DAYS * 24 + 1) * 60 * 60 * 1000),
      module: 'website',
      title: 'Clear visitors’ IP addresses from website form submissions after 90 days',
      hidden: true,
    },
  );
}

// ---- Routes ---------------------------------------------------------------------------------------------------------

function allowOrigin(res: Response, origin: string): void {
  res.set('Access-Control-Allow-Origin', origin);
  res.set('Vary', 'Origin');
}

export async function overLimit(
  store: RateLimitStore,
  req: Request,
  formId: string,
  limits: PublicFormLimits,
): Promise<number | null> {
  let hits;
  try {
    hits = await Promise.all([
      store.hit(`rl:public-form:ip:${req.ip ?? 'unknown'}:${formId}`, 60_000),
      store.hit(`rl:public-form:form:${formId}`, 60_000),
    ]);
  } catch (error) {
    // Fail open: a lead is worth more, and the honeypot and the fill time still apply.
    req.log.warn({ err: error }, 'rate-limit store unavailable; form limits skipped');
    return null;
  }
  const [byIp, byForm] = hits;
  const over = [
    byIp.count > limits.perIpAndFormPerMinute ? byIp : undefined,
    byForm.count > limits.perFormPerMinute ? byForm : undefined,
  ].filter((hit) => hit !== undefined);
  return over.length === 0 ? null : Math.max(...over.map((hit) => hit.resetMs));
}

const formIdParam = z.uuid();

function spamReasonOf(
  key: Buffer,
  body: PublicFormSubmitRequest,
  live: LiveForm,
  now: number,
  limits: PublicFormLimits,
): FormSpamReason | null {
  if (body.honeypot.trim() !== '') return 'honeypot';
  const issuedAt = tokenIssuedAt(key, body.startToken, live.businessId, live.form.id);
  if (issuedAt === null || issuedAt > now || now - issuedAt > limits.startTokenHours * 3_600_000)
    return 'bad_token';
  if (now - issuedAt < limits.minFillSeconds * 1000) return 'too_fast';
  return null;
}

/**
 * Router for `/api/v1/public/forms`. The app parses its body with a limit of 64 KB before the general JSON parser, and
 * leaves it out of the app's own CORS (it answers CORS itself).
 */
export function publicFormsRouter(deps: PublicFormDependencies): Router {
  const limits = deps.limits ?? PUBLIC_FORM_LIMITS;
  const now = deps.now ?? (() => new Date());
  const router = Router();

  /** The business and site of the request's origin, with CORS for it; 404 for any other. */
  const resolve: RequestHandler = async (req, res, next) => {
    const origin = req.get('origin');
    const host = originHost(origin);
    const claim = host === null ? null : await deps.siteHosts.resolveBusinessByHost(host);
    if (claim === null || claim.siteId === null || origin === undefined) throw new NotFoundError();
    allowOrigin(res, origin);
    // helmet's default (same-origin) is for our app; this answer is for the site's own pages.
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.locals.claim = { businessId: claim.businessId, siteId: claim.siteId };
    next();
  };

  const preflight: RequestHandler = (_req, res) => {
    res.set('Access-Control-Allow-Methods', 'POST');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '600');
    res.status(204).end();
  };

  const keyOrUnavailable = (): Buffer => {
    if (deps.tokenKey === null) throw new ServiceUnavailableError();
    return deps.tokenKey;
  };

  router.options('/:formId/start', resolve, preflight);
  router.options('/:formId/submissions', resolve, preflight);

  router.post('/:formId/start', resolve, async (req, res) => {
    const key = keyOrUnavailable();
    const formId = formIdParam.safeParse(req.params.formId);
    if (!formId.success) throw new NotFoundError();
    const { businessId, siteId } = res.locals.claim as { businessId: string; siteId: string };
    await asSystemIn(deps.database, businessId, getContext().requestId, () =>
      liveForm(businessId, siteId, formId.data),
    );
    sendJson(res, formStartResponseSchema, {
      token: startToken(key, businessId, formId.data, now().getTime()),
    });
  });

  router.post('/:formId/submissions', resolve, async (req, res) => {
    const key = keyOrUnavailable();
    const formId = formIdParam.safeParse(req.params.formId);
    if (!formId.success) throw new NotFoundError();
    const { businessId, siteId } = res.locals.claim as { businessId: string; siteId: string };
    const resetMs = await overLimit(deps.rateLimits, req, formId.data, limits);
    if (resetMs !== null) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(resetMs / 1000))));
      throw new RateLimitedError();
    }
    const body = publicFormSubmitRequestSchema.parse(req.body);
    const page = pageOf(body.pageUrl);
    if (page === null) {
      throw new ValidationError('The page address is not valid.', {
        details: { fields: { pageUrl: 'The page address is not valid.' } },
      });
    }
    await asSystemIn(deps.database, businessId, getContext().requestId, async () => {
      const ctx = getContext();
      const live = await liveForm(businessId, siteId, formId.data);
      const db = ctx.db;
      // The same submission again: nothing more, the same answer (F6).
      const earlier = await db.formSubmission.findFirst({
        where: { submissionId: body.submissionId },
        select: { id: true },
      });
      if (earlier !== null) return;

      const base = {
        businessId: ctx.requireBusinessId(),
        submissionId: body.submissionId,
        formId: live.form.id,
        siteId: live.siteId,
        siteVersionId: live.siteVersionId,
        pagePath: page.path,
        utm: page.utm,
      };
      const spam = spamReasonOf(key, body, live, now().getTime(), limits);
      if (spam !== null) {
        // Kept with its reason only: no answers, no address (F7).
        await db.formSubmission
          .create({
            data: { ...base, answers: [], consents: [], outcome: 'spam', spamReason: spam },
          })
          .catch((error: unknown) => {
            if ((error as { code?: unknown }).code !== 'P2002') throw error;
          });
        req.log.info({ formId: live.form.id, reason: spam }, 'website form spam');
        return;
      }

      const problems = answerProblems(live.form, body.answers);
      if (Object.keys(problems).length > 0) {
        throw new ValidationError('Please check the answers.', { details: { fields: problems } });
      }
      const answered = live.form.fields.flatMap((field) => {
        const value = (body.answers[field.id] ?? '').trim();
        return value === '' ? [] : [{ field, value }];
      });
      // Only ticked boxes that the live form shows, with its wording, never the browser's (F2).
      const ticked = new Set<ConsentChannel>(body.consents);
      const consents = live.form.consents
        .filter((c) => ticked.has(c.channel))
        .map((c) => ({ channel: c.channel, wording: c.wording }));
      const userAgent = req.get('user-agent')?.slice(0, 500) ?? null;
      const ip = req.ip ?? null;

      await contacts.fromWebsiteForm(
        ctx,
        {
          submissionId: body.submissionId,
          siteId: live.siteId,
          formId: live.form.id,
          formName: live.form.name,
          pagePath: page.path,
          fields: answered.map(({ field, value }) => ({
            label: field.label,
            value,
            contactField: field.contactField,
            ...(field.customFieldId === undefined ? {} : { customFieldId: field.customFieldId }),
          })),
          consents,
          utm: page.utm,
          ip,
          userAgent,
        },
        {
          inTransaction: async (tx, result) => {
            await tx.formSubmission.create({
              data: {
                ...base,
                answers: answered.map(({ field, value }) => ({
                  fieldId: field.id,
                  label: field.label,
                  value,
                })),
                consents: consents.map((c) => c.channel),
                outcome: result.outcome,
                contactId: result.contactId,
                ip,
                userAgent,
              },
            });
            if (ip !== null || userAgent !== null) await ensurePrivacyCleanup(tx, now());
            if (result.contactId === null) return;
            await notifyRoles(
              ['owner', 'admin'],
              {
                type: 'lead.new',
                title:
                  result.previousLeadStatus === null
                    ? 'New lead from your website'
                    : 'Someone enquired again',
                // Never the person's name or answers.
                body: `A lead came in from "${live.form.name}".`,
                path: `/contacts/${result.contactId}`,
                entity: { type: 'contact', id: result.contactId },
                dedupeKey: `lead.new:${body.submissionId}`,
              },
              tx,
            );
          },
        },
      );
    });
    sendJson(res, publicFormSubmitResponseSchema, { status: 'received' }, 202);
  });
  return router;
}
