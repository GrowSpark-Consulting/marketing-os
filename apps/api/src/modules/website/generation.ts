/**
 * Website module routes, day 24 (Week 4 plan; contracts modules/website/publishing.ts, ai-section.ts): AI generation of a
 * site's draft and Write with AI for one section.
 *
 * - Generate is the gateway action `site.generate` (not approval-class: it writes a draft only). Its `check` admits the
 *   heavy task `content.website` for the pages it will write (428 AI_CONFIRM_REQUIRED with the estimate until the user
 *   has seen it); its `inTransaction` creates the site_generations row, one running generation per site. The job
 *   (apps/worker jobs/website/generate.ts) holds the row's ID only; the instruction stays in the row.
 * - Write with AI rewrites the words of one section with `content.everyday` and answers a proposal. Nothing is saved:
 *   the user takes it with PATCH …/sections/{sectionId}. Pictures, links and the form are kept from the section.
 */
import { randomUUIDv7 } from 'node:crypto';
import { readBrainTextSources, type Ai } from '@marketing-os/ai';
import {
  AI_SECTION_TEXT_JSON_SCHEMA,
  SECTION_WRITE_AI_TASK,
  SITE_GENERATE_AI_TASK,
  aiSectionPrompt,
  fromAiSection,
  generateSiteRequestSchema,
  isAiWritableSection,
  planGeneratedPages,
  readAiSectionText,
  siteGenerationSchema,
  toAiSectionText,
  writeSectionWithAiRequestSchema,
  writeSectionWithAiResponseSchema,
  type SiteGeneration,
} from '@marketing-os/contracts';
import { ConflictError, NotFoundError, ValidationError, getContext } from '@marketing-os/core';
import type { TenantClient, TenantTransaction } from '@marketing-os/db';
import { defineAction, type ActionDefinition } from '@marketing-os/gateway';
import { siteGenerateJob } from '@marketing-os/queue';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson } from '../../http.js';
import type { RouteDependencies } from '../../routes/deps.js';
import { draftChanged, pageOrNotFound, sectionsOf, siteOrNotFound } from './store.js';

export const SITE_GENERATE_ACTION = 'site.generate';

/** A generation not finished after this long has lost its job (a crash): a new one may start. */
export const GENERATION_STALE_MS = 30 * 60 * 1000;
const RUNNING_STATES = ['queued', 'planning', 'writing'] as const;

const idParam = z.uuid();

export const siteGenerateInputSchema = z.strictObject({
  siteId: z.uuid(),
  /** The site_generations row's ID, chosen by the server (UUID v7). */
  generationId: z.uuid(),
  /** The pages the job will write: the units of `content.website`. */
  pages: z.int().positive(),
  confirmed: z.boolean().optional(),
  replaceExisting: z.boolean(),
  instruction: z.string().max(500).optional(),
});
export type SiteGenerateInput = z.infer<typeof siteGenerateInputSchema>;

const generationRunning = () =>
  new ConflictError('AI is already writing this website. Wait for it to finish.', {
    details: { reason: 'generation_running' },
  });

type GenerationRow = {
  id: string;
  state: SiteGeneration['state'];
  pagesPlanned: number;
  pagesWritten: number;
  sectionsLeftEmpty: number;
  failureReason: string | null;
  creditsUsed: { toNumber(): number } | number;
  startedAt: Date;
  finishedAt: Date | null;
};

export function toGeneration(row: GenerationRow): SiteGeneration {
  return {
    id: row.id,
    state: row.state,
    pagesPlanned: row.pagesPlanned,
    pagesWritten: row.pagesWritten,
    sectionsLeftEmpty: row.sectionsLeftEmpty,
    failureReason: row.failureReason,
    creditsUsed: typeof row.creditsUsed === 'number' ? row.creditsUsed : row.creditsUsed.toNumber(),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** A generation of this site that may still be running (queued, planning or writing, and not stale). */
async function runningGeneration(
  tx: Pick<TenantTransaction, 'siteGeneration'>,
  siteId: string,
  now: Date,
): Promise<{ id: string } | null> {
  return tx.siteGeneration.findFirst({
    where: {
      siteId,
      state: { in: [...RUNNING_STATES] },
      startedAt: { gt: new Date(now.getTime() - GENERATION_STALE_MS) },
    },
    select: { id: true },
  });
}

export function siteGenerateAction(deps: {
  ai: Pick<Ai, 'admit'>;
  now: () => Date;
}): ActionDefinition {
  return defineAction({
    type: SITE_GENERATE_ACTION,
    permission: 'drafts.write',
    needsApproval: false,
    input: siteGenerateInputSchema,
    job: siteGenerateJob,
    toJobPayload: (input, base) => ({
      businessId: base.businessId,
      correlationId: base.correlationId,
      ...(base.userId === undefined ? {} : { userId: base.userId }),
      generationId: input.generationId,
    }),
    describe: (input) => ({
      title: 'Write the website with AI',
      summary: `AI writes ${String(input.pages)} ${input.pages === 1 ? 'page' : 'pages'} of the website's draft.`,
      details: [],
    }),
    check: async (input) => {
      await deps.ai.admit({
        task: SITE_GENERATE_AI_TASK,
        units: input.pages,
        confirmed: input.confirmed === true,
      });
    },
    inTransaction: async (tx, input) => {
      if ((await runningGeneration(tx, input.siteId, deps.now())) !== null) {
        throw generationRunning();
      }
      const ctx = getContext();
      await tx.siteGeneration.create({
        data: {
          id: input.generationId,
          businessId: ctx.requireBusinessId(),
          siteId: input.siteId,
          state: 'queued',
          pagesPlanned: input.pages,
          replaceExisting: input.replaceExisting,
          instruction: input.instruction ?? null,
          requestedByUserId: ctx.userId ?? null,
        },
      });
    },
  });
}

/** The pages a generation would write now: all of them, or those missing or still empty. */
export async function pagesToWrite(
  db: Pick<TenantClient, 'brainService' | 'sitePage'>,
  siteId: string,
  replaceExisting: boolean,
): Promise<number> {
  const [services, pages] = await Promise.all([
    db.brainService.findMany({
      where: { status: 'accepted', deletedAt: null },
      orderBy: { id: 'asc' },
      select: { name: true },
    }),
    db.sitePage.findMany({ where: { siteId }, select: { path: true, sections: true } }),
  ]);
  const plan = planGeneratedPages(services.map((s) => s.name));
  if (replaceExisting) return plan.length;
  const filled = new Set(
    pages.filter((p) => Array.isArray(p.sections) && p.sections.length > 0).map((p) => p.path),
  );
  return plan.filter((page) => !filled.has(page.path)).length;
}

/** POST …/sites/{siteId}/generate (drafts.write, Idempotency-Key): 202 with the new generation. */
export function generateSiteHandler(deps: RouteDependencies): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const body = parseInput(generateSiteRequestSchema, req.body);
    const db = getContext().db;
    const site = await siteOrNotFound(db, siteId);
    if (site.draftVersion !== body.draftVersion) throw draftChanged(site.draftVersion);
    if ((await runningGeneration(db, siteId, deps.now())) !== null) throw generationRunning();
    const pages = await pagesToWrite(db, siteId, body.replaceExisting);
    if (pages === 0) {
      throw new ValidationError('The request is invalid.', {
        details: {
          issues: [
            {
              path: 'replaceExisting',
              code: 'nothing_to_generate',
              message:
                'Every page already has sections. Choose to replace them to write them again.',
            },
          ],
        },
      });
    }
    const generationId = randomUUIDv7();
    const result = await deps.gateway.execute({
      type: SITE_GENERATE_ACTION,
      input: {
        siteId,
        generationId,
        pages,
        replaceExisting: body.replaceExisting,
        ...(body.confirmed === undefined ? {} : { confirmed: body.confirmed }),
        ...(body.instruction === undefined ? {} : { instruction: body.instruction }),
      },
    });
    if (result.outcome !== 'queued') throw new Error('AI generation never waits for approval.');
    const row = await db.siteGeneration.findFirst({ where: { id: generationId } });
    if (row === null) throw new Error('The generation was not stored.');
    sendJson(res, siteGenerationSchema, toGeneration(row), 202);
  };
}

/** GET …/sites/{siteId}/generation: the site's latest generation, or 404 when there is none. */
export const getGenerationHandler: RequestHandler = async (req, res) => {
  const siteId = parseInput(idParam, req.params.siteId);
  const db = getContext().db;
  await siteOrNotFound(db, siteId);
  const row = await db.siteGeneration.findFirst({
    where: { siteId },
    orderBy: { startedAt: 'desc' },
  });
  if (row === null) throw new NotFoundError();
  sendJson(res, siteGenerationSchema, toGeneration(row));
};

/** POST …/sections/{sectionId}/write-with-ai (drafts.write): a proposal, nothing saved. */
export function writeSectionWithAiHandler(deps: Pick<RouteDependencies, 'ai'>): RequestHandler {
  return async (req, res) => {
    const siteId = parseInput(idParam, req.params.siteId);
    const pageId = parseInput(idParam, req.params.pageId);
    const sectionId = parseInput(idParam, req.params.sectionId);
    const db = getContext().db;
    const site = await siteOrNotFound(db, siteId);
    const page = await pageOrNotFound(db, siteId, pageId);
    const section = sectionsOf(page).find((s) => s.id === sectionId);
    if (section === undefined) throw new NotFoundError();
    const body = parseInput(writeSectionWithAiRequestSchema, req.body);
    if (site.draftVersion !== body.draftVersion) throw draftChanged(site.draftVersion);
    const type = section.content.type;
    if (!isAiWritableSection(type)) {
      throw new ValidationError('The request is invalid.', {
        details: {
          issues: [
            {
              path: 'sectionId',
              code: 'section_not_ai_writable',
              message:
                'AI does not write customer quotes, prices, pictures or maps. Change this section yourself.',
            },
          ],
        },
      });
    }
    const facts = (await readBrainTextSources()).map((source) => source.text);
    let credits = 0;
    for (const retry of [false, true]) {
      const prompt = aiSectionPrompt({
        type,
        current: toAiSectionText(section.content),
        facts,
        wish: body.instruction,
        retry,
      });
      const answer = await deps.ai.generateJson(SECTION_WRITE_AI_TASK, {
        ...prompt,
        schema: AI_SECTION_TEXT_JSON_SCHEMA,
        maxOutputTokens: 2000,
      });
      credits += answer.credits;
      const text = readAiSectionText(answer.json);
      const content = text === null ? null : fromAiSection(type, text, section.content);
      if (content !== null) {
        sendJson(res, writeSectionWithAiResponseSchema, { content, creditsUsed: credits });
        return;
      }
    }
    throw new ConflictError(
      'AI could not rewrite this section. Try other words, or change it yourself.',
      {
        details: { reason: 'ai_no_proposal' },
      },
    );
  };
}
