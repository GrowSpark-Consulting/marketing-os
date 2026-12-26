/**
 * Worker handlers for the day 16 lead jobs. The worker builds one MetaLeads service (vault and Meta
 * client) and passes it here. Logs carry IDs and counts only.
 */
import { defineJob, failureCode, leadReceivedJob } from '@marketing-os/queue';
import { metaLeadProcessJob, metaLeadsCleanupJob, metaLeadsSafetyNetJob } from './jobs.js';
import type { MetaLeads } from './leads.js';

/** One lead announced by the webhook. On the last failed attempt the webhook event says so. */
export function metaLeadProcessHandler(leads: MetaLeads) {
  return defineJob(metaLeadProcessJob, async ({ payload, logger, willRetry }) => {
    try {
      return {
        outcome: await leads.process({
          metaLeadId: payload.metaLeadId,
          pageId: payload.pageId,
          webhookEventId: payload.webhookEventId,
          logger,
        }),
      };
    } catch (error) {
      if (!willRetry(error))
        await leads.markEventFailed(payload.webhookEventId, failureCode(error));
      throw error;
    }
  });
}

/** The 15-minute safety net (hidden task); it repeats itself while a Page sends leads. */
export function metaLeadsSafetyNetHandler(leads: MetaLeads) {
  return defineJob(metaLeadsSafetyNetJob, async ({ payload, logger }) =>
    leads.safetyNet({ taskId: payload.scheduledTaskId, logger }),
  );
}

/** Deletes raw lead payloads and webhook events after 30 days (Week 3 plan D18). */
export function metaLeadsCleanupHandler(leads: MetaLeads) {
  return defineJob(metaLeadsCleanupJob, async ({ payload, logger }) => {
    const counts = await leads.cleanup(payload.scheduledTaskId);
    logger.info(counts, 'raw lead data cleaned up');
    return counts;
  });
}

/**
 * `lead.received` (outbox): nothing consumes it yet. The WhatsApp instant reply (Developer B, later)
 * replaces this with its own handler; until then the event is accepted and logged by ID.
 */
export function leadReceivedHandler() {
  return defineJob(leadReceivedJob, ({ payload, logger }) => {
    logger.info({ eventId: payload.event.id, leadId: payload.event.entityId }, 'lead.received');
    return Promise.resolve({ consumers: 0 });
  });
}
