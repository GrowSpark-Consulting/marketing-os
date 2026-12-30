/** The approved texts, written down a second time: a change needs Raja's approval, not only a commit (D18, D19, D26). */
import { describe, expect, it } from 'vitest';
import { AD_BUDGET_OPTIONS } from './brain.js';
import { SPECIAL_AD_CATEGORIES, SPECIAL_AD_CATEGORY_OPTIONS } from './campaign-drafts.js';
import {
  formConsentText,
  IMPORT_CONSENT_OPTIONS,
  IMPORT_CONSENT_QUESTION,
  importConsentStatement,
} from './consent-wording.js';
import { LEAD_FORM_LIMITS } from './lead-forms.js';

describe('approved wording (Raja, 30 Dec 2026)', () => {
  it('contact import', () => {
    expect(IMPORT_CONSENT_QUESTION).toBe(
      'Have these contacts agreed to receive messages from your business?',
    );
    expect(IMPORT_CONSENT_OPTIONS.map(({ value, label }) => [value, label])).toEqual([
      ['consented', 'Yes, they agreed, and I can show proof if asked'],
      ['unknown', "No / not sure: don't send them marketing messages"],
    ]);
    expect(importConsentStatement('whatsapp', 'Asha Dental')).toBe(
      'I confirm these contacts agreed to receive WhatsApp messages from Asha Dental, and I can provide proof on request.',
    );
    expect(importConsentStatement('email', 'Asha Dental')).toBe(
      'I confirm these contacts agreed to receive emails from Asha Dental, and I can provide proof on request.',
    );
  });

  it('consent boxes of forms; they fit a lead form with the longest business name', () => {
    expect(formConsentText('whatsapp', 'Asha Dental')).toBe(
      'Yes, Asha Dental may send me updates and offers on WhatsApp. I can stop anytime by replying STOP.',
    );
    expect(formConsentText('email', 'Asha Dental')).toBe(
      'Yes, Asha Dental may email me updates and offers. I can unsubscribe anytime.',
    );
    for (const channel of ['whatsapp', 'email'] as const) {
      expect(formConsentText(channel, 'x'.repeat(100)).length).toBeLessThanOrEqual(
        LEAD_FORM_LIMITS.consentTextMax,
      );
    }
  });

  it('special ad categories, in this order, one for each of Meta’s', () => {
    expect(SPECIAL_AD_CATEGORY_OPTIONS.map(({ label }) => label)).toEqual([
      'Housing: homes, plots or rentals',
      'Jobs: job openings or hiring',
      'Credit and money: loans, cards, insurance or investments',
      'Social issues, elections or politics',
      'None of these',
    ]);
    expect(SPECIAL_AD_CATEGORY_OPTIONS.map(({ value }) => value).sort()).toEqual(
      [...SPECIAL_AD_CATEGORIES].sort(),
    );
  });

  it('monthly ad budgets: from under ₹10,000 to over ₹1,00,000', () => {
    expect(AD_BUDGET_OPTIONS.map(({ label }) => label)).toEqual([
      // Not in the approved list; D18 asks Raja about these two.
      'No ads yet',
      'Under ₹10,000',
      '₹10,000 – ₹25,000',
      '₹25,000 – ₹50,000',
      '₹50,000 – ₹1,00,000',
      'Over ₹1,00,000',
      'Not sure yet',
    ]);
  });
});
