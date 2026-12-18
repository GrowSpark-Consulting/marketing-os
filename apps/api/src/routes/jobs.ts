/**
 * GET /businesses/{businessId}/jobs/{jobId} (Week 1 plan day 5): the state of a background job of
 * this business. A job of another business, or one that does not exist (completed jobs are kept for
 * a day), is 404 with no data (CLAUDE.md rule 4). A job still waiting in this business's outbox (the
 * relay queues it within a second or two) shows as `queued`.
 *
 * Shows the result only for jobs whose result a member may see (the AI test). A `brain.write` job
 * (Write with AI, day 9) shows `draft` once completed: the draft it wrote, or null when there was
 * nothing to write. Failures show an error code, never a message.
 */
import { brainJobDraftSchema, jobStatusSchema, type JobStatus } from '@marketing-os/contracts';
import { getContext, NotFoundError } from '@marketing-os/core';
import { aiTestJob, brainWriteJob, findJob } from '@marketing-os/queue';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { sendJson } from '../http.js';
import type { RouteDependencies } from './deps.js';

const visibleResults: Readonly<Record<string, z.ZodType<{ text: string }>>> = {
  [aiTestJob.name]: z.object({ text: z.string() }).transform(({ text }) => ({ text })),
};

export function getJobHandler(deps: RouteDependencies): RequestHandler<{ jobId: string }> {
  return async (req, res) => {
    const businessId = getContext().requireBusinessId();
    const job = await findJob(deps.queues, req.params.jobId);
    if (job === undefined) {
      const waiting = await getContext().db.outboxEvent.findFirst({
        where: { jobId: req.params.jobId, sentAt: null },
        select: { jobId: true, jobName: true, createdAt: true },
      });
      if (waiting === null) throw new NotFoundError();
      sendJson(res, jobStatusSchema, {
        id: waiting.jobId,
        name: waiting.jobName,
        state: 'queued',
        attempts: 0,
        createdAt: waiting.createdAt.toISOString(),
        finishedAt: null,
        failureCode: null,
        result: null,
      });
      return;
    }
    if (job.businessId !== businessId) throw new NotFoundError();

    const resultSchema = visibleResults[job.name];
    const parsed = resultSchema?.safeParse(job.returnValue);
    const body: JobStatus = {
      id: job.id,
      name: job.name,
      state: job.state,
      attempts: job.attempts,
      createdAt: job.createdAt.toISOString(),
      finishedAt: job.finishedAt?.toISOString() ?? null,
      failureCode: job.failureCode ?? null,
      result: parsed?.success === true ? parsed.data : null,
    };
    if (job.name === brainWriteJob.name && job.state === 'completed') {
      const written = z
        .object({ draft: brainJobDraftSchema.nullable() })
        .safeParse(job.returnValue);
      body.draft = written.success ? written.data.draft : null;
    }
    sendJson(res, jobStatusSchema, body);
  };
}
