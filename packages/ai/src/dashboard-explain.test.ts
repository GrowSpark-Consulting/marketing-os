/** Day 21 (D31): which answers of the AI to "Explain" are used. The routes: apps/api meta-dashboard tests. */
import { describe, expect, it } from 'vitest';
import { readExplanation } from './dashboard-explain.js';

const FACTS = [
  'The period: 8 Jan 2027 to 14 Jan 2027, 7 days.',
  'cost per lead: ₹1,20,000.50',
  'up 33.3 %',
];
const read = (explanation: string, next_steps: unknown = []) =>
  readExplanation({ explanation, next_steps }, FACTS);

describe('readExplanation', () => {
  it('takes plain words with our numbers, and three suggestions at most', () => {
    expect(read('It is ₹1,20,000.50,\n up 33.3 % in 7 days.', ['a', 'b', 'c', 'd'])).toEqual({
      explanation: 'It is ₹1,20,000.50, up 33.3 % in 7 days.',
      nextSteps: ['a', 'b', 'c'],
    });
  });

  it.each([
    ['a number we did not give', 'It rose by 34 %.', []],
    ['a number we did not give, in a suggestion', 'It rose.', ['Spend ₹500 more.']],
    ['a link', 'See www.example.com.', []],
    ['no text', '  ', []],
    ['a text that is far too long', 'x'.repeat(1201), []],
    ['another shape', 'It rose.', 'do this'],
  ])('refuses %s', (_, explanation, steps) => {
    expect(read(explanation, steps)).toBeNull();
  });
});
