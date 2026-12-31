/**
 * Handler of `site.generate` (packages/queue jobs/website.ts; Week 4 plan day 24): writes a site's draft pages with the
 * heavy AI task `content.website`, one call (one unit) per page.
 *
 * - Reads the site_generations row (the user's instruction stays there), the accepted Brain (never drafts) and the
 *   accepted services. The pages are Home, About, Services, Contact and one per service (contracts ai-section.ts).
 * - Pages that already have sections are kept unless `replaceExisting`. With it, the draft's pages are replaced; the
 *   published version stays as it is.
 * - The AI writes words only, in a small text shape; each section is checked against the section library. A section that
 *   does not fit is left out and counted; a page without any section is kept empty for the user.
 * - Every page is written first, then the draft changes in one transaction (its version goes up once), so a failure
 *   half way leaves the draft as it was. The Contact page also gets the business's contact details from the Brain.
 * - A run after the generation finished writes nothing. On the last failed attempt, or when the worker crashed twice, the
 *   row says so in a sentence.
 */
import { randomUUIDv7 } from 'node:crypto';
import { readBrainTextSources, type Ai } from '@marketing-os/ai';
import {
  AI_PAGE_JSON_SCHEMA,
  SITE_GENERATE_AI_TASK,
  aiPagePrompt,
  fromAiSection,
  planGeneratedPages,
  readAiPage,
  sectionContentSchema,
  type GeneratedPagePlan,
  type Section,
  type SectionContent,
} from '@marketing-os/contracts';
import { getContext, recordActivity } from '@marketing-os/core';
import { defineJob, siteGenerateJob } from '@marketing-os/queue';
import type { JsonInput } from '../brain/rows.js';

export interface SiteGenerateDependencies {
  ai: Pick<Ai, 'generateJson'>;
  now?: () => Date;
}

export interface SiteGenerateResult {
  pagesWritten: number;
  sectionsLeftEmpty: number;
}

const AI_REASON = 'AI generation of the website draft, asked for by a member of the business.';
const FAILED = 'AI could not write the website this time. Nothing was changed; try again later.';

interface WrittenPage {
  plan: GeneratedPagePlan;
  sections: Section[];
}

const contactDetails = (): SectionContent =>
  sectionContentSchema.parse({ type: 'contact_details', version: 1, heading: 'Get in touch' });

/** One page's sections, or null when the model's answer did not fit twice. Also the sections it had to leave out. */
async function writePage(
  ai: SiteGenerateDependencies['ai'],
  input: { plan: GeneratedPagePlan; facts: string[]; wish: string | null; jobId: string },
): Promise<{ sections: Section[]; leftOut: number; credits: number }> {
  let credits = 0;
  for (const retry of [false, true]) {
    const prompt = aiPagePrompt({ page: input.plan, facts: input.facts, wish: input.wish, retry });
    const answer = await ai.generateJson(SITE_GENERATE_AI_TASK, {
      ...prompt,
      schema: AI_PAGE_JSON_SCHEMA,
      maxOutputTokens: 4000,
      jobId: input.jobId,
    });
    credits += answer.credits;
    const page = readAiPage(answer.json);
    if (page === null) continue;
    const contents = page.map((s) => fromAiSection(s.type, s.text));
    const sections = contents
      .filter((content): content is SectionContent => content !== null)
      .map((content) => ({ id: randomUUIDv7(), hidden: false, content }));
    return { sections, leftOut: contents.length - sections.length, credits };
  }
  return { sections: [], leftOut: 0, credits };
}

export function siteGenerateHandler(deps: SiteGenerateDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(
    siteGenerateJob,
    async ({ payload, jobId, ctx, willRetry }): Promise<SiteGenerateResult> => {
      const generation = await ctx.db.siteGeneration.findFirst({
        where: { id: payload.generationId },
      });
      if (generation === null || generation.state === 'done' || generation.state === 'failed') {
        return {
          pagesWritten: generation?.pagesWritten ?? 0,
          sectionsLeftEmpty: generation?.sectionsLeftEmpty ?? 0,
        };
      }
      const site = await ctx.db.site.findFirst({
        where: { id: generation.siteId, deletedAt: null },
      });
      if (site === null) {
        await ctx.db.siteGeneration.update({
          where: { id: generation.id },
          data: { state: 'failed', failureReason: 'The website was deleted.', finishedAt: now() },
        });
        return { pagesWritten: 0, sectionsLeftEmpty: 0 };
      }

      await ctx.db.siteGeneration.update({
        where: { id: generation.id },
        data: { state: 'planning' },
      });
      const [services, existing, sources] = await Promise.all([
        ctx.db.brainService.findMany({
          where: { status: 'accepted', deletedAt: null },
          orderBy: { id: 'asc' },
          select: { name: true },
        }),
        ctx.db.sitePage.findMany({ where: { siteId: site.id } }),
        readBrainTextSources(),
      ]);
      const filled = new Set(
        existing
          .filter((p) => Array.isArray(p.sections) && p.sections.length > 0)
          .map((p) => p.path),
      );
      const plan = planGeneratedPages(services.map((s) => s.name)).filter(
        (page) => generation.replaceExisting || !filled.has(page.path),
      );
      await ctx.db.siteGeneration.update({
        where: { id: generation.id },
        data: { state: 'writing', pagesPlanned: plan.length },
      });

      const facts = sources.map((source) => source.text);
      const written: WrittenPage[] = [];
      let leftOut = 0;
      let credits = 0;
      try {
        for (const page of plan) {
          const result = await writePage(deps.ai, {
            plan: page,
            facts,
            wish: generation.instruction,
            jobId,
          });
          credits += result.credits;
          leftOut += result.leftOut;
          const sections =
            page.path === '/contact'
              ? [
                  ...result.sections,
                  { id: randomUUIDv7(), hidden: false, content: contactDetails() },
                ]
              : result.sections;
          written.push({ plan: page, sections });
          await ctx.db.siteGeneration.update({
            where: { id: generation.id },
            data: {
              pagesWritten: written.length,
              sectionsLeftEmpty: leftOut,
              creditsUsed: credits,
            },
          });
        }
      } catch (error) {
        // The last attempt: say so on the row. A retry starts the pages again.
        if (!willRetry(error)) {
          await ctx.db.siteGeneration.updateMany({
            where: { id: generation.id, state: { in: ['queued', 'planning', 'writing'] } },
            data: { state: 'failed', failureReason: FAILED, finishedAt: now() },
          });
        }
        throw error;
      }

      return ctx.db.$transaction(async (tx) => {
        const businessId = getContext().requireBusinessId();
        const pages = await tx.sitePage.findMany({ where: { siteId: site.id } });
        const byPath = new Map(pages.map((p) => [p.path, p]));
        let nextMenu =
          pages.reduce((max, p) => (p.menuOrder === null ? max : Math.max(max, p.menuOrder)), -1) +
          1;
        for (const { plan: page, sections } of written) {
          const current = byPath.get(page.path);
          if (current !== undefined) {
            await tx.sitePage.update({
              where: { id: current.id },
              data: { sections: sections as unknown as JsonInput },
            });
            continue;
          }
          await tx.sitePage.create({
            data: {
              businessId,
              siteId: site.id,
              path: page.path,
              title: page.title,
              kind: 'page',
              menuOrder: page.inMenu ? nextMenu++ : null,
              seo: { title: '', description: '', noIndex: false, shareImage: null },
              sections: sections as unknown as JsonInput,
            },
          });
        }
        await tx.site.update({ where: { id: site.id }, data: { draftVersion: { increment: 1 } } });
        const at = now();
        await tx.siteGeneration.update({
          where: { id: generation.id },
          data: {
            state: 'done',
            pagesWritten: written.length,
            sectionsLeftEmpty: leftOut,
            creditsUsed: credits,
            finishedAt: at,
          },
        });
        await recordActivity(
          'site.generated',
          { type: 'site', id: site.id },
          AI_REASON,
          { generationId: generation.id, pages: written.length },
          tx,
        );
        return { pagesWritten: written.length, sectionsLeftEmpty: leftOut };
      });
    },
    ({ payload, ctx }) =>
      ctx.db.siteGeneration.updateMany({
        where: { id: payload.generationId, state: { in: ['queued', 'planning', 'writing'] } },
        data: { state: 'failed', failureReason: FAILED, finishedAt: now() },
      }),
  );
}
