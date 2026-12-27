/**
 * The ad's button (Week 3 plan day 18; D28): our values → Meta's `call_to_action.type`, and which ones go
 * with the way leads are collected. Read in Meta's docs on 27 Dec 2026 (Marketing API v27.0): the lead ads
 * guide names six values for an ad with an instant form; the call-to-action reference lists the rest.
 */
import { CALL_TO_ACTIONS, type CallToAction, type LeadMethod } from '@marketing-os/contracts';

export const CALL_TO_ACTION_CODES: Readonly<Record<CallToAction, string>> = {
  learn_more: 'LEARN_MORE',
  sign_up: 'SIGN_UP',
  get_quote: 'GET_QUOTE',
  apply_now: 'APPLY_NOW',
  subscribe: 'SUBSCRIBE',
  download: 'DOWNLOAD',
  contact_us: 'CONTACT_US',
  book_now: 'BOOK_NOW',
  get_offer: 'GET_OFFER',
  whatsapp_message: 'WHATSAPP_MESSAGE',
};

/** Lead ads with an instant form: Meta accepts only these. */
const INSTANT_FORM: readonly CallToAction[] = [
  'learn_more',
  'sign_up',
  'get_quote',
  'apply_now',
  'subscribe',
  'download',
];

const ALLOWED: Readonly<Record<LeadMethod, readonly CallToAction[]>> = {
  instant_form: INSTANT_FORM,
  landing_page: [...INSTANT_FORM, 'contact_us', 'book_now', 'get_offer'],
  whatsapp_chat: ['whatsapp_message'],
};

/** The buttons that go with any of these ways, in the order of the contract. */
export function callToActionsFor(methods: readonly LeadMethod[]): CallToAction[] {
  return CALL_TO_ACTIONS.filter((value) =>
    methods.some((method) => ALLOWED[method].includes(value)),
  );
}
