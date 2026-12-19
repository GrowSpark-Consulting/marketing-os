/**
 * Onboarding helpers without a database: URL and Instagram handle normalisation, the question order
 * and the next open question.
 */
import { ONBOARDING_QUESTIONS, onboardingQuestion } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  firstOpen,
  normaliseAnswer,
  normaliseUrl,
  questionOrder,
  wordCount,
  type StoredAnswer,
} from './onboarding.js';

const answered: StoredAnswer = {
  value: 'x',
  given: 'typed',
  answeredAt: '2026-12-19T10:00:00.000Z',
  answeredByType: 'user',
  answeredByUserId: null,
};

describe('normaliseUrl', () => {
  it('adds https:// when no scheme is given and keeps one that is', () => {
    expect(normaliseUrl('growspark.tech', 'website')).toBe('https://growspark.tech');
    expect(normaliseUrl(' http://growspark.tech/a ', 'website')).toBe('http://growspark.tech/a');
  });

  it('turns an Instagram handle into its profile link, but not a web address', () => {
    expect(normaliseUrl('@chai.corner', 'instagram')).toBe('https://www.instagram.com/chai.corner');
    expect(normaliseUrl('chaicorner', 'instagram')).toBe('https://www.instagram.com/chaicorner');
    expect(normaliseUrl('instagram.com/chaicorner', 'instagram')).toBe(
      'https://instagram.com/chaicorner',
    );
    expect(normaliseUrl('chaicorner', 'website')).toBe('https://chaicorner');
  });
});

describe('normaliseAnswer', () => {
  it('refuses a web address without a domain and a non-http scheme', () => {
    expect(() => normaliseAnswer(onboardingQuestion('website'), 'chaicorner', 'IN')).toThrow();
    expect(() =>
      normaliseAnswer(onboardingQuestion('website'), 'ftp://growspark.tech', 'IN'),
    ).toThrow();
  });

  it('reads a phone number in the business country', () => {
    expect(normaliseAnswer(onboardingQuestion('phone'), '098400 11111', 'IN')).toBe(
      '+919840011111',
    );
    expect(normaliseAnswer(onboardingQuestion('phone'), '+1 650 253 0000', 'IN')).toBe(
      '+16502530000',
    );
  });
});

describe('question order', () => {
  it('asks Instagram only after the website was skipped', () => {
    expect(questionOrder([]).map((q) => q.id)).not.toContain('instagram');
    const without = questionOrder(['website']).map((q) => q.id);
    expect(without.slice(0, 3)).toEqual(['business_name', 'website', 'instagram']);
    expect(without).toHaveLength(ONBOARDING_QUESTIONS.length);
  });

  it('the next question is the first neither answered nor skipped', () => {
    const order = questionOrder(['website']);
    expect(firstOpen(order, { business_name: answered }, ['website'])).toBe('instagram');
    const all = Object.fromEntries(order.map((q) => [q.id, answered]));
    expect(firstOpen(order, all, [])).toBeNull();
  });

  it('counts words', () => {
    expect(wordCount('  We fix   teeth ')).toBe(3);
    expect(wordCount('')).toBe(0);
  });
});
