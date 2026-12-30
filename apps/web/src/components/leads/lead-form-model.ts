/**
 * The lead form builder's draft and its way to the contract (shared/lead-forms.ts). The contract's
 * schema is the check; this file only turns its issues into sentences next to the right field.
 */
import {
  LEAD_FORM_LIMITS,
  createLeadFormRequestSchema,
  formConsentText,
  type LEAD_FORM_BUTTONS,
  type LEAD_FORM_LOCALES,
  type LEAD_FORM_STANDARD_QUESTIONS,
  type LEAD_FORM_STATUSES,
  type LeadForm,
} from '@marketing-os/contracts';
import type { BadgeTone } from '@/components/ui/badge';
import type { CreateLeadFormBody } from '@/lib/api/endpoints-lead-forms';

export type StandardQuestion = (typeof LEAD_FORM_STANDARD_QUESTIONS)[number];
export type LeadFormButton = (typeof LEAD_FORM_BUTTONS)[number];
type LeadFormLocale = (typeof LEAD_FORM_LOCALES)[number];

export const STANDARD_QUESTION_LABELS: Readonly<Record<StandardQuestion, string>> = {
  full_name: 'Full name',
  phone: 'Phone number',
  email: 'Email',
  city: 'City',
};

export const THANK_YOU_BUTTON_LABELS: Readonly<Record<LeadFormButton, string>> = {
  none: 'No button',
  view_website: 'Open a website',
  call_business: 'Call us',
};

export const FORM_STATUS_BADGES: Readonly<
  Record<(typeof LEAD_FORM_STATUSES)[number], { label: string; tone: BadgeTone }>
> = {
  active: { label: 'Active', tone: 'success' },
  archived: { label: 'Archived', tone: 'neutral' },
  draft: { label: 'Draft on Facebook', tone: 'neutral' },
  deleted: { label: 'Deleted', tone: 'neutral' },
  unknown: { label: 'Status unknown', tone: 'warning' },
};

/** Meta's own locale codes; two of them are not the region their letters say. */
const LOCALE_LABELS: Partial<Record<LeadFormLocale, string>> = {
  ar_AR: 'Arabic',
  es_LA: 'Spanish (Latin America)',
};

export function localeLabel(locale: LeadFormLocale): string {
  const own = LOCALE_LABELS[locale];
  if (own !== undefined) return own;
  return new Intl.DisplayNames(['en'], { type: 'language' }).of(locale.replace('_', '-')) ?? locale;
}

/** A lead's answer names a standard question by its type; custom ones by the question itself. */
export function answerLabel(question: string): string {
  return (STANDARD_QUESTION_LABELS as Readonly<Record<string, string>>)[question] ?? question;
}

export type CustomQuestionDraft = {
  /** Only for React's key and for moving; never sent. */
  id: string;
  type: 'custom';
  label: string;
  answer: 'text' | 'choice';
  /** One answer per line. */
  options: string;
  /** '' keeps the answer on the contact's timeline. */
  customFieldId: string;
};
export type QuestionDraft = { id: string; type: StandardQuestion } | CustomQuestionDraft;

export type LeadFormDraft = {
  pageId: string;
  name: string;
  locale: LeadFormLocale;
  questions: QuestionDraft[];
  consentIntro: string;
  whatsapp: { on: boolean; text: string };
  email: { on: boolean; text: string };
  privacyUrl: string;
  privacyLinkText: string;
  thankYouTitle: string;
  thankYouBody: string;
  button: LeadFormButton;
  buttonText: string;
  websiteUrl: string;
  phone: string;
};

/** A new form. Both consent boxes are off; their words are the approved ones (D19). */
export function emptyLeadForm(start: {
  pageId: string;
  privacyUrl: string;
  businessName: string;
}): LeadFormDraft {
  return {
    pageId: start.pageId,
    name: '',
    locale: 'en_US',
    questions: [
      { id: 'full_name', type: 'full_name' },
      { id: 'phone', type: 'phone' },
    ],
    consentIntro: '',
    whatsapp: { on: false, text: formConsentText('whatsapp', start.businessName) },
    email: { on: false, text: formConsentText('email', start.businessName) },
    privacyUrl: start.privacyUrl,
    privacyLinkText: '',
    thankYouTitle: '',
    thankYouBody: '',
    button: 'none',
    buttonText: '',
    websiteUrl: '',
    phone: '',
  };
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** `{ [key]: text }` when there is text, else nothing: the contract refuses empty strings. */
function optional<K extends string>(key: K, text: string): Partial<Record<K, string>> {
  const value = text.trim();
  return value === '' ? {} : ({ [key]: value } as Record<K, string>);
}

export function toCreateLeadFormBody(draft: LeadFormDraft): CreateLeadFormBody {
  const consent = {
    ...optional('intro', draft.consentIntro),
    ...(draft.whatsapp.on ? { whatsapp: { text: draft.whatsapp.text } } : {}),
    ...(draft.email.on ? { email: { text: draft.email.text } } : {}),
  };
  const withButton = draft.button !== 'none';
  return {
    pageId: draft.pageId,
    name: draft.name,
    locale: draft.locale,
    questions: draft.questions.map((question) =>
      question.type === 'custom'
        ? {
            type: 'custom' as const,
            label: question.label,
            ...(question.answer === 'choice' ? { options: lines(question.options) } : {}),
            ...optional('customFieldId', question.customFieldId),
          }
        : { type: question.type },
    ),
    ...(draft.whatsapp.on || draft.email.on ? { consent } : {}),
    // Left out: the server uses the Business Brain's accepted link, or says that one is needed.
    ...(draft.privacyUrl.trim() === ''
      ? {}
      : {
          privacyPolicy: {
            url: draft.privacyUrl.trim(),
            ...optional('linkText', draft.privacyLinkText),
          },
        }),
    thankYou: {
      title: draft.thankYouTitle,
      ...optional('body', draft.thankYouBody),
      button: draft.button,
      ...(withButton ? optional('buttonText', draft.buttonText) : {}),
      ...(draft.button === 'view_website' ? optional('websiteUrl', draft.websiteUrl) : {}),
      ...(draft.button === 'call_business'
        ? optional('phone', draft.phone.replace(/[\s()-]/g, ''))
        : {}),
    },
  };
}

const L = LEAD_FORM_LIMITS;
const upTo = (max: number) => `up to ${String(max)} characters`;

/** Our sentence for a field the contract refused; the index of a question is replaced by `*`. */
const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  pageId: 'Choose a Facebook Page.',
  name: `Give the form a name, ${upTo(L.nameMax)}.`,
  'questions.*.label': `Write the question, ${upTo(L.labelMax)}.`,
  'questions.*.options': `Give ${String(L.optionsMin)} to ${String(L.optionsMax)} answers, one per line, each ${upTo(L.optionMax)}.`,
  'consent.intro': `Keep it ${upTo(L.consentIntroMax)}.`,
  'consent.whatsapp.text': `Write ${String(L.consentTextMin)} to ${String(L.consentTextMax)} characters.`,
  'consent.email.text': `Write ${String(L.consentTextMin)} to ${String(L.consentTextMax)} characters.`,
  'privacyPolicy.url': 'Use a full address that starts with https://.',
  'privacyPolicy.linkText': `Keep it ${upTo(L.privacyLinkTextMax)}.`,
  'thankYou.title': `Write a title, ${upTo(L.thankYouTitleMax)}.`,
  'thankYou.body': `Keep it ${upTo(L.thankYouBodyMax)}.`,
  'thankYou.buttonText': `Keep it ${upTo(L.buttonTextMax)}.`,
  'thankYou.websiteUrl': 'Use a full address that starts with https://.',
  'thankYou.phone': 'Use the full number with the country code, for example +919876543210.',
};

export type LeadFormErrors = Readonly<Record<string, string>>;

/** The draft's problems by path (`questions.1.label`), empty when it can be sent. */
export function leadFormErrors(draft: LeadFormDraft): LeadFormErrors {
  const parsed = createLeadFormRequestSchema.safeParse(toCreateLeadFormBody(draft));
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const full = issue.path.map(String);
    // `questions.1.options.0` belongs to the field `questions.1.options`.
    const path = full[0] === 'questions' ? full.slice(0, 3).join('.') : full.join('.');
    const key = path.replace(/^questions\.\d+/, 'questions.*');
    errors[path] ??= FIELD_MESSAGES[key] ?? issue.message;
  }
  return errors;
}

/** Up or down by one; the same list when it is already at that end. */
export function move<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const next = [...list];
  const item = next[index];
  const other = next[index + by];
  if (item === undefined || other === undefined) return next;
  next[index] = other;
  next[index + by] = item;
  return next;
}

/** What to say about consent on a form in the list. */
export function consentText(form: LeadForm): string {
  if (form.origin === 'meta') return 'Made in Meta’s tools: never records consent';
  const channels = [
    ...(form.consent?.whatsapp ? ['WhatsApp'] : []),
    ...(form.consent?.email ? ['email'] : []),
  ];
  return channels.length === 0
    ? 'Does not ask for consent'
    : `Asks consent for ${channels.join(' and ')}`;
}
