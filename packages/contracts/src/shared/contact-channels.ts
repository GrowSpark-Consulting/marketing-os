/**
 * A person who reaches the business on a channel, as a module hands them to `contacts.fromChannel`
 * (@marketing-os/gateway; D34). For the WhatsApp inbox (Week 6), email (Week 8) and people added by hand. Not an
 * HTTP contract. How to call it: docs/api/week-5-contract-answers.md.
 *
 * Meta leads, website forms and imports have their own entry points; all of them follow the same rules.
 *
 * The business is never in here: it is the one of the execution context. A `businessId`, or any other unknown
 * field, is refused.
 */
import { z } from 'zod';
import { consentChannelSchema } from './contacts.js';
import { touchUtmSchema } from './contact-touches.js';

/** How the person reached us. */
export const CONTACT_CHANNELS = ['whatsapp', 'email', 'manual'] as const;
export const contactChannelSchema = z.enum(CONTACT_CHANNELS);
export type ContactChannel = z.infer<typeof contactChannelSchema>;

const metaId = z.string().regex(/^[0-9]{1,32}$/);

export const channelContactSchema = z
  .strictObject({
    channel: contactChannelSchema,
    /** As received: normalised by the service. A WhatsApp number without its `+` is understood. */
    identifiers: z
      .strictObject({ phone: z.string().max(64).nullish(), email: z.string().max(320).nullish() })
      .refine((i) => (i.phone ?? '').trim() !== '' || (i.email ?? '').trim() !== '', {
        error: 'A phone number or an email is needed.',
      }),
    /** The profile name, when there is one. Fills an empty name, never replaces one. */
    name: z.string().max(1000).nullish(),
    city: z.string().max(1000).nullish(),
    /**
     * Only what the person clearly agreed to, with the exact wording. Writing to the business is NOT consent to
     * marketing: leave this out for an inbound message.
     */
    consents: z
      .array(
        z.strictObject({
          channel: consentChannelSchema,
          wording: z
            .string()
            .max(1000)
            .refine((text) => text.trim() !== '', 'The wording is empty.'),
        }),
      )
      .refine((c) => new Set(c.map((x) => x.channel)).size === c.length, {
        error: 'One consent per channel.',
      })
      .optional(),
    /**
     * Where the person came from: the source of a new contact and of the touch. Usually the channel; `manual` with
     * source `whatsapp` is a teammate typing in someone who wrote on WhatsApp.
     */
    source: contactChannelSchema,
    touch: z.strictObject({
      /**
       * Your ID of what happened, unique per source: the conversation, not each message. The same one again
       * returns the first result and writes nothing.
       */
      ref: z.string().trim().min(1).max(200),
      occurredAt: z.iso.datetime({ offset: false }),
      /** Click-to-WhatsApp: Meta's ad ID from the message's referral. Linked to our ad when it is one. */
      metaAdId: metaId.nullish(),
      utm: touchUtmSchema.nullish(),
    }),
  })
  .refine((c) => c.channel === 'manual' || c.source === c.channel, {
    error: 'The source of a WhatsApp or email contact is that channel.',
    path: ['source'],
  });
export type ChannelContact = z.input<typeof channelContactSchema>;

/** `no_contact`: no usable phone or email; nothing was written. */
export const CHANNEL_CONTACT_OUTCOMES = ['created', 'matched', 'no_contact'] as const;
export type ChannelContactOutcome = (typeof CHANNEL_CONTACT_OUTCOMES)[number];
