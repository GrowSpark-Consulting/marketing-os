/**
 * The one way from a channel into contacts (V1 plan 9.1; D34): the WhatsApp inbox, email and people added by hand by a
 * module. Those modules never touch the contact tables themselves.
 *
 *   contacts.fromChannel(ctx, { channel, identifiers, name, consents, source, touch }, { inTransaction })
 *
 * The same rules as a website form (website-leads.ts), because it is the same path (`findOrCreateContact`):
 * normalise, match on phone then email, fill only empty fields, flag duplicates, Lost → New, and consent only where
 * the person clearly gave it. With it, in one serializable transaction, are written the touch, the timeline entry
 * `channel.received` and an activity entry with IDs only.
 *
 * - An inbound message is NOT consent to marketing: nothing is inferred from the channel.
 * - No `lead.received`: that event starts the instant reply, and this person is already talking to the business.
 * - The same `touch.ref` again returns the first contact and writes nothing.
 */
import {
  channelContactSchema,
  type ChannelContact,
  type ChannelContactOutcome,
  type LeadStatus,
} from '@marketing-os/contracts';
import {
  addEvent,
  ContextError,
  findOrCreateContact,
  getContext,
  ownCampaignOf,
  recordActivity,
  touchData,
  type ExecutionContext,
  type TouchFacts,
} from '@marketing-os/core';
import { classifyDatabaseError, runSerializable, type TenantTransaction } from '@marketing-os/db';
import type { z } from 'zod';

export interface ChannelContactResult {
  outcome: ChannelContactOutcome;
  /** Null only for `no_contact`. */
  contactId: string | null;
  touchId: string | null;
  /** This raised a possible duplicate, which waits for review in Contacts. */
  duplicateFlagged: boolean;
  /** What an existing contact was before; Lost has become New. Null for a new one, and for a repeat. */
  previousLeadStatus: LeadStatus | null;
  /** This `touch.ref` was stored before: nothing was written now. */
  repeated: boolean;
}

export interface ChannelContactOptions {
  /**
   * Runs last in the same transaction, for every outcome except a repeat. Throwing undoes all of it. It may run more
   * than once (the transaction is tried again), so it may only write through `tx`.
   */
  inTransaction?: (tx: TenantTransaction, result: ChannelContactResult) => Promise<void>;
}

/** WhatsApp gives a number in full, without `+`: read as a local one, `6591234567` would be someone else in India. */
function phoneOf(input: z.output<typeof channelContactSchema>): string | null {
  const phone = input.identifiers.phone?.trim() ?? '';
  if (phone === '') return null;
  return input.channel === 'whatsapp' && /^[1-9]\d{6,14}$/.test(phone) ? `+${phone}` : phone;
}

async function storeOnce(
  input: z.output<typeof channelContactSchema>,
  { inTransaction }: ChannelContactOptions,
): Promise<ChannelContactResult> {
  return runSerializable(getContext().db, async (tx) => {
    const { channel, source } = input;
    const before = await tx.contactTouch.findFirst({
      where: { source, ref: input.touch.ref },
      select: { id: true, contactId: true },
    });
    if (before !== null) {
      return {
        outcome: 'matched',
        contactId: before.contactId,
        touchId: before.id,
        duplicateFlagged: false,
        previousLeadStatus: null,
        repeated: true,
      };
    }
    const metaAdId = input.touch.metaAdId ?? null;
    const touch: TouchFacts = {
      source,
      ref: input.touch.ref,
      occurredAt: new Date(input.touch.occurredAt),
      metaAdId,
      ...(await ownCampaignOf(tx, { metaAdId })),
      utm: input.touch.utm ?? {},
    };
    const consents = input.consents ?? [];
    const found = await findOrCreateContact(tx, {
      name: input.name ?? null,
      phone: phoneOf(input),
      email: input.identifiers.email ?? null,
      city: input.city ?? null,
      source,
      consents: consents.map((consent) => ({ ...consent, source: channel })),
      touch,
    });
    const { contact, touchId } = found;
    if (contact === null || touchId === null) {
      const nothing: ChannelContactResult = {
        outcome: 'no_contact',
        contactId: null,
        touchId: null,
        duplicateFlagged: false,
        previousLeadStatus: null,
        repeated: false,
      };
      await inTransaction?.(tx, nothing);
      return nothing;
    }
    const previousLeadStatus = found.returning?.previousLeadStatus ?? null;
    await addEvent(tx, contact.id, 'channel.received', {
      channel,
      source,
      outcome: found.outcome,
      touch: touchData(touchId, touch),
      consentGiven: {
        whatsapp: consents.some((c) => c.channel === 'whatsapp'),
        email: consents.some((c) => c.channel === 'email'),
      },
      ...(found.invalid.length === 0 ? {} : { invalid: found.invalid }),
      ...(previousLeadStatus === null ? {} : { previousLeadStatus }),
    });
    await recordActivity(
      'contact.channel_received',
      { type: 'contact', id: contact.id },
      getContext().actorType === 'ai' ? 'The person reached the business on a channel.' : null,
      { channel, source, touchId, contactOutcome: found.outcome },
      tx,
    );
    const result: ChannelContactResult = {
      outcome: found.outcome,
      contactId: contact.id,
      touchId,
      duplicateFlagged: found.duplicateFlagged,
      previousLeadStatus,
      repeated: false,
    };
    await inTransaction?.(tx, result);
    return result;
  });
}

export async function fromChannel(
  ctx: ExecutionContext,
  contact: ChannelContact,
  options: ChannelContactOptions = {},
): Promise<ChannelContactResult> {
  // Everything below works in the current context: a stored one of another request must not slip in.
  if (ctx.requireBusinessId() !== getContext().requireBusinessId()) {
    throw new ContextError('contacts.fromChannel: this is not the current context.');
  }
  const input = channelContactSchema.parse(contact);
  try {
    return await storeOnce(input, options);
  } catch (error) {
    // The same event twice at the same moment: the second one now finds the first.
    if (classifyDatabaseError(error) !== 'conflict') throw error;
    return storeOnce(input, options);
  }
}
