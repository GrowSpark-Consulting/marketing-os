/**
 * The instant reply to a new lead (V1 plan 3.1; Week 7; D44; docs/api/week-7-contract-answers.md).
 *
 * We decide whether, when and on which channel; the messaging modules send. A module registers one LeadReplySender
 * (apps/worker/src/lead-reply-senders.ts).
 *
 * - `checkEligibility(ctx, { contactId, channel })`: may this contact get an instant reply on this channel now? Reads only.
 * - `consumer`: takes `lead.received` (D43). WhatsApp first, email when WhatsApp is not possible.
 *
 * One row per lead (`lead_replies`) keeps what happened, and the time from the lead to our first try. The row is written
 * before the module is asked to send, in a serializable transaction that also looks for an earlier reply: two leads of one
 * person at the same moment get one reply.
 *
 * This is not the AI: an approved template goes out as it is. The rules for it are still data: the approval policy
 * `lead.instant_reply` (D39) and the list of what goes on while an Owner has paused AI (D41).
 */
import { isStoppedByOwner } from '@marketing-os/ai';
import {
  LEAD_REPLY_CHANNELS,
  LEAD_REPLY_MAX_AGE_HOURS,
  LEAD_REPLY_RETURNING_HOURS,
  LEAD_REPLY_TARGET_MS,
  leadReceivedEventSchema,
  leadReplyReturningSchema,
  type LeadReceivedEvent,
  type LeadReplyChannel,
  type LeadReplyEligibility,
  type LeadReplyIneligibleReason,
  type LeadReplySkipReason,
} from '@marketing-os/contracts';
import {
  addEvent,
  ContextError,
  getContext,
  recordActivity,
  type ExecutionContext,
} from '@marketing-os/core';
import { runSerializable, type TenantTransaction } from '@marketing-os/db';
import { defineEventConsumer, failureCode, type EventConsumerArgs } from '@marketing-os/queue';
import { contactConsent } from './consent.js';
import { outcomeOf, policyOf, type PolicySource } from './policy-table.js';
import { LEAD_REPLY_RETURNING_SETTING, readSetting } from './settings.js';

const ACTION = 'lead.instant_reply';
const HOUR_MS = 60 * 60 * 1000;

export interface LeadReplyRequest {
  contactId: string;
  leadId: string;
  /**
   * The same for every try of this reply on this channel. The module must send once per key: when it already did, it
   * answers with the first result.
   */
  idempotencyKey: string;
}

export type LeadReplyResult =
  | { status: 'sent'; messageId: string | null }
  /** The channel cannot reach this person (not on WhatsApp, the address bounces). The next channel is tried. */
  | { status: 'undeliverable' };

/** What a messaging module gives us. Both run in the business's context, as the system. */
export interface LeadReplySender {
  readonly channel: LeadReplyChannel;
  /** An approved template for the instant reply exists and may be used now. */
  hasApprovedTemplate(ctx: ExecutionContext): Promise<boolean>;
  /** Sends it. Throws only when nothing was sent: we then try again later, with the same key. */
  send(ctx: ExecutionContext, request: LeadReplyRequest): Promise<LeadReplyResult>;
}

export interface LeadRepliesOptions {
  platform: PolicySource;
  senders: readonly LeadReplySender[];
  now?: () => Date;
}

type Skipped = Partial<Record<LeadReplyChannel, LeadReplySkipReason>>;
const no = (reason: LeadReplyIneligibleReason): LeadReplyEligibility => ({
  eligible: false,
  reason,
});

/** The contact got an instant reply (or is getting one) within the business's hours, for another lead. */
async function repliedRecently(
  db: Pick<TenantTransaction, 'leadReply' | 'businessSetting'>,
  contactId: string,
  now: Date,
  exceptLeadId?: string,
): Promise<boolean> {
  const hours =
    (await readSetting(LEAD_REPLY_RETURNING_SETTING, leadReplyReturningSchema, db))?.hours ??
    LEAD_REPLY_RETURNING_HOURS;
  const row = await db.leadReply.findFirst({
    where: {
      contactId,
      status: { in: ['sending', 'sent'] },
      firstAttemptAt: { gt: new Date(now.getTime() - hours * HOUR_MS) },
      ...(exceptLeadId === undefined ? {} : { leadId: { not: exceptLeadId } }),
    },
    select: { id: true },
  });
  return row !== null;
}

export function createLeadReplies({
  platform,
  senders,
  now = () => new Date(),
}: LeadRepliesOptions) {
  const byChannel = new Map(senders.map((sender) => [sender.channel, sender]));
  if (byChannel.size !== senders.length) throw new Error('Two senders for one lead reply channel.');

  async function check(
    ctx: ExecutionContext,
    { contactId, channel }: { contactId: string; channel: LeadReplyChannel },
    exceptLeadId?: string,
  ): Promise<LeadReplyEligibility> {
    const [excluded] = (await contactConsent.filterEligible([contactId], channel)).excluded;
    if (excluded !== undefined) return no(excluded.reason);
    if (await isStoppedByOwner(platform, { action: ACTION })) return no('ai_paused');
    const business = await ctx.db.business.findFirst({ select: { autonomyLevel: true } });
    const policy = await policyOf(platform, { type: ACTION, needsApproval: false });
    if (outcomeOf(policy, business?.autonomyLevel ?? 'manual', 'system') !== 'runs') {
      return no('needs_approval');
    }
    if (await repliedRecently(ctx.db, contactId, now(), exceptLeadId))
      return no('replied_recently');
    const sender = byChannel.get(channel);
    if (sender === undefined) return no('no_sender');
    if (!(await sender.hasApprovedTemplate(ctx))) return no('no_template');
    return { eligible: true, reason: null };
  }

  /** Takes the reply for this lead and channel, unless the contact got one meanwhile. */
  async function take(
    { leadId, contactId, receivedAt }: { leadId: string; contactId: string; receivedAt: Date },
    channel: LeadReplyChannel,
    skipped: Skipped,
  ): Promise<{ id: string; firstAttemptMs: number } | null> {
    const ctx = getContext();
    return runSerializable(ctx.db, async (tx) => {
      const at = now();
      if (await repliedRecently(tx, contactId, at, leadId)) return null;
      const before = await tx.leadReply.findFirst({ where: { leadId } });
      const firstAttemptAt = before?.firstAttemptAt ?? at;
      const firstAttemptMs = Math.max(0, firstAttemptAt.getTime() - receivedAt.getTime());
      const data = { status: 'sending' as const, channel, skipped, firstAttemptAt, firstAttemptMs };
      const { id } =
        before === null
          ? await tx.leadReply.create({
              data: {
                businessId: ctx.requireBusinessId(),
                leadId,
                contactId,
                leadReceivedAt: receivedAt,
                ...data,
              },
              select: { id: true },
            })
          : await tx.leadReply.update({
              where: { id: before.id },
              data,
              select: { id: true },
            });
      return { id, firstAttemptMs };
    });
  }

  async function markSent(
    id: string,
    {
      leadId,
      contactId,
      firstAttemptMs,
    }: Record<'leadId' | 'contactId', string> & {
      firstAttemptMs: number;
    },
    channel: LeadReplyChannel,
    messageId: string | null,
  ): Promise<void> {
    await getContext().db.$transaction(async (tx) => {
      await tx.leadReply.update({
        where: { id },
        data: {
          status: 'sent',
          sentAt: now(),
          messageId: messageId?.slice(0, 200) ?? null,
          lastError: null,
        },
      });
      await addEvent(tx, contactId, 'lead.reply_sent', { leadId, channel });
      await recordActivity(
        'contact.lead_reply_sent',
        { type: 'contact', id: contactId },
        null,
        { leadId, channel, firstAttemptMs },
        tx,
      );
    });
  }

  /** No channel was possible. The team is told about the lead either way (lead-alerts.ts). */
  async function skip(event: LeadReceivedEvent, skipped: Skipped): Promise<void> {
    const ctx = getContext();
    const { leadId, contactId } = event.data;
    await ctx.db.$transaction(async (tx) => {
      // An erased contact has nothing to keep a row for.
      if (
        (await tx.contact.findFirst({ where: { id: contactId }, select: { id: true } })) === null
      ) {
        return;
      }
      const before = await tx.leadReply.findFirst({ where: { leadId }, select: { id: true } });
      const data = { status: 'skipped' as const, skipped };
      if (before === null) {
        await tx.leadReply.create({
          data: {
            businessId: ctx.requireBusinessId(),
            leadId,
            contactId,
            leadReceivedAt: new Date(event.occurredAt),
            ...data,
          },
        });
      } else {
        await tx.leadReply.update({ where: { id: before.id }, data });
      }
      await recordActivity(
        'contact.lead_reply_skipped',
        { type: 'contact', id: contactId },
        null,
        { leadId, reasons: skipped },
        tx,
      );
    });
  }

  async function reply({
    event,
    willRetry,
    logger,
    ctx,
  }: EventConsumerArgs<LeadReceivedEvent>): Promise<void> {
    const { leadId, contactId } = event.data;
    const receivedAt = new Date(event.occurredAt);
    const before = await ctx.db.leadReply.findFirst({
      where: { leadId },
      select: { status: true },
    });
    if (before?.status === 'sent' || before?.status === 'skipped') return;
    if (now().getTime() - receivedAt.getTime() > LEAD_REPLY_MAX_AGE_HOURS * HOUR_MS) {
      await skip(event, { whatsapp: 'too_late', email: 'too_late' });
      return;
    }
    const skipped: Skipped = {};
    for (const channel of LEAD_REPLY_CHANNELS) {
      const { eligible, reason } = await check(ctx, { contactId, channel }, leadId);
      const sender = byChannel.get(channel);
      if (!eligible || sender === undefined) {
        skipped[channel] = reason ?? 'no_sender';
        continue;
      }
      const taken = await take({ leadId, contactId, receivedAt }, channel, skipped);
      if (taken === null) {
        skipped[channel] = 'replied_recently';
        continue;
      }
      let result: LeadReplyResult;
      try {
        result = await sender.send(ctx, {
          contactId,
          leadId,
          idempotencyKey: `lead-reply-${taken.id}-${channel}`,
        });
      } catch (error) {
        await ctx.db.leadReply.update({
          where: { id: taken.id },
          data: {
            lastError: failureCode(error),
            ...(willRetry(error) ? {} : { status: 'failed' as const }),
          },
        });
        throw error;
      }
      if (result.status === 'sent') {
        const { firstAttemptMs } = taken;
        await markSent(taken.id, { leadId, contactId, firstAttemptMs }, channel, result.messageId);
        logger.info(
          { leadId, channel, firstAttemptMs, inTime: firstAttemptMs <= LEAD_REPLY_TARGET_MS },
          'instant reply sent',
        );
        return;
      }
      skipped[channel] = 'undeliverable';
    }
    await skip(event, skipped);
    logger.info({ leadId, reasons: skipped }, 'no instant reply');
  }

  return {
    async checkEligibility(
      ctx: ExecutionContext,
      input: { contactId: string; channel: LeadReplyChannel },
    ): Promise<LeadReplyEligibility> {
      // Everything here works in the current context: a stored one of another request must not slip in.
      if (ctx.requireBusinessId() !== getContext().requireBusinessId()) {
        throw new ContextError('leadReply.checkEligibility: this is not the current context.');
      }
      return check(ctx, input);
    },
    consumer: defineEventConsumer<LeadReceivedEvent>({
      name: 'lead_reply',
      type: 'lead.received',
      versions: { 1: leadReceivedEventSchema },
      handle: reply,
    }),
  };
}
export type LeadReplies = ReturnType<typeof createLeadReplies>;

export interface LeadReplyTimes {
  /** Leads we tried to answer. */
  answered: number;
  /** Of these, the first try came within the target of V1 3.1. */
  inTime: number;
  /** Null: none. */
  medianMs: number | null;
  skipped: number;
}

/** From the lead to our first try, for the leads received since then. At most the latest 5,000. */
export async function leadReplyTimes(since: Date): Promise<LeadReplyTimes> {
  const rows = await getContext().db.leadReply.findMany({
    where: { leadReceivedAt: { gte: since } },
    orderBy: { leadReceivedAt: 'desc' },
    take: 5000,
    select: { firstAttemptMs: true },
  });
  const times = rows
    .flatMap((row) => (row.firstAttemptMs === null ? [] : [row.firstAttemptMs]))
    .sort((a, b) => a - b);
  return {
    answered: times.length,
    inTime: times.filter((ms) => ms <= LEAD_REPLY_TARGET_MS).length,
    medianMs: times[Math.floor((times.length - 1) / 2)] ?? null,
    skipped: rows.length - times.length,
  };
}
