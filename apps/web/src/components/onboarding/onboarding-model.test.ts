import { describe, expect, it } from 'vitest';
import {
  formatAnswer,
  missingRequired,
  normaliseUrl,
  validateAnswer,
  type OnboardingQuestion,
} from './onboarding-model';

// Test fixtures only (UI types); the real questions come from Dev A's contract.
const NAME: OnboardingQuestion = {
  id: 'name',
  prompt: 'What is your business called?',
  label: 'Business name',
  kind: 'plain',
  required: true,
  maxLength: 10,
};
const WEBSITE: OnboardingQuestion = {
  id: 'website',
  prompt: 'Website?',
  label: 'Website',
  kind: 'url',
  required: false,
};
const LANGUAGES: OnboardingQuestion = {
  id: 'languages',
  prompt: 'Languages?',
  label: 'Languages',
  kind: 'choice',
  required: false,
  multiple: true,
  options: [
    { value: 'en', label: 'English' },
    { value: 'ta', label: 'Tamil' },
  ],
};
const GOAL: OnboardingQuestion = { ...LANGUAGES, id: 'goal', label: 'Goal', multiple: false };

describe('normaliseUrl', () => {
  it('adds https:// when the scheme is missing', () => {
    expect(normaliseUrl(' smiledental.in ')).toBe('https://smiledental.in/');
  });

  it('keeps http and https addresses', () => {
    expect(normaliseUrl('http://example.in/about')).toBe('http://example.in/about');
  });

  it.each(['', 'not a url', 'localhost', 'ftp://example.in', 'javascript:alert(1)', 'example.'])(
    'refuses %j',
    (input) => {
      expect(normaliseUrl(input)).toBeNull();
    },
  );
});

describe('validateAnswer', () => {
  it('needs text for a plain question and respects its maximum length', () => {
    expect(validateAnswer(NAME, '  ')).toBe('Type an answer.');
    expect(validateAnswer(NAME, 'Smile Dental Clinic')).toBe('Keep it under 10 characters.');
    expect(validateAnswer(NAME, 'Smile')).toBeNull();
  });

  it('needs a web address for a url question', () => {
    expect(validateAnswer(WEBSITE, 'my site')).toMatch(/web address/);
    expect(validateAnswer(WEBSITE, 'smiledental.in')).toBeNull();
  });

  it('needs at least one known chip, and only one for a single choice', () => {
    expect(validateAnswer(LANGUAGES, [])).toBe('Pick at least one option.');
    expect(validateAnswer(GOAL, [])).toBe('Pick an option.');
    expect(validateAnswer(GOAL, ['en', 'ta'])).toBe('Pick one option.');
    expect(validateAnswer(LANGUAGES, ['fr'])).toBe('Pick one of the options shown.');
    expect(validateAnswer(LANGUAGES, ['en', 'ta'])).toBeNull();
  });
});

describe('formatAnswer', () => {
  it('shows chip labels, not values', () => {
    expect(formatAnswer(LANGUAGES, ['en', 'ta'])).toBe('English, Tamil');
    expect(formatAnswer(GOAL, 'ta')).toBe('Tamil');
    expect(formatAnswer(NAME, 'Smile')).toBe('Smile');
  });
});

describe('missingRequired', () => {
  it('lists required questions that are unanswered or skipped', () => {
    expect(missingRequired([NAME, WEBSITE], {})).toEqual([NAME]);
    expect(missingRequired([NAME, WEBSITE], { name: { status: 'skipped' } })).toEqual([NAME]);
    expect(
      missingRequired([NAME, WEBSITE], {
        name: { status: 'answered', value: 'Smile', source: 'typed' },
      }),
    ).toEqual([]);
  });
});
