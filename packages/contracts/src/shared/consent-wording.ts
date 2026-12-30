/**
 * The words people agree to (V1 plan 9.1; D19). Approved by Raja, 30 Dec 2026: change them only with a new approval. They are
 * kept as proof, so every screen, form and import takes them from here.
 */
import type { CONSENT_BASES } from './contact-imports.js';
import type { ConsentChannel } from './contacts.js';

/** Asked once per channel before a contact import starts. */
export const IMPORT_CONSENT_QUESTION =
  'Have these contacts agreed to receive messages from your business?';

/** The two answers. `value` is the `basis` of the start request; "Yes" also needs `note`: how and when they agreed. */
export const IMPORT_CONSENT_OPTIONS = Object.freeze([
  {
    value: 'consented',
    label: 'Yes, they agreed, and I can show proof if asked',
    allowsMessages: true,
  },
  {
    value: 'unknown',
    label: "No / not sure: don't send them marketing messages",
    allowsMessages: false,
  },
] as const satisfies readonly {
  value: (typeof CONSENT_BASES)[number];
  label: string;
  allowsMessages: boolean;
}[]);

/** What the person who imports confirms with "Yes": show it to them. It is saved as the proof of every contact. */
export const importConsentStatement = (channel: ConsentChannel, businessName: string): string =>
  `I confirm these contacts agreed to receive ${channel === 'whatsapp' ? 'WhatsApp messages' : 'emails'} from ${businessName}, and I can provide proof on request.`;

/** The text of a form's consent box (lead forms and website forms). A box is never ticked beforehand. */
export const formConsentText = (channel: ConsentChannel, businessName: string): string =>
  channel === 'whatsapp'
    ? `Yes, ${businessName} may send me updates and offers on WhatsApp. I can stop anytime by replying STOP.`
    : `Yes, ${businessName} may email me updates and offers. I can unsubscribe anytime.`;
