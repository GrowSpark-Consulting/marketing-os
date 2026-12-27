/** The privacy policy link (Week 3 plan day 17): found by pattern, only the business's own page. */
import { describe, expect, it } from 'vitest';
import { readHtml } from './html.js';

const page = new URL('https://www.clinic.example/');
const found = (html: string, at = page) => readHtml(html, at).privacyPolicyUrl;

describe('privacyPolicyUrl', () => {
  it.each([
    ['by its words', '<a href="/p/12">Privacy Policy</a>', 'https://www.clinic.example/p/12'],
    ['just "Privacy"', '<a href="/p/12"> Privacy </a>', 'https://www.clinic.example/p/12'],
    [
      'by its address',
      '<a href="/legal/privacy-policy/">गोपनीयता</a>',
      'https://www.clinic.example/legal/privacy-policy/',
    ],
    [
      'on a subdomain or without www',
      '<a href="https://clinic.example/privacy.html">Read</a>',
      'https://clinic.example/privacy.html',
    ],
    [
      'on a policy service',
      '<a href="https://www.iubenda.com/privacy-policy/123">Privacy Policy</a>',
      'https://www.iubenda.com/privacy-policy/123',
    ],
  ])('%s', (_name, html, expected) => {
    expect(found(html)).toBe(expected);
  });

  it.each([
    ["another company's policy", '<a href="https://policies.google.com/privacy">Privacy</a>'],
    ['a look-alike host', '<a href="https://notclinic.example/privacy">Privacy policy</a>'],
    ['http', '<a href="http://www.clinic.example/privacy">Privacy policy</a>'],
    ['a jump on the same page', '<a href="#privacy">Privacy policy</a>'],
    ['an article about privacy', '<a href="/blog/why-privacy-matters">Why it matters</a>'],
    ['a different policy', '<a href="/cookies">Cookie policy</a>'],
    ['no link', '<p>Privacy policy</p>'],
  ])('ignores %s', (_name, html) => {
    expect(found(html)).toBeNull();
  });

  it('keeps the first one', () => {
    expect(found('<a href="/privacy">A</a><a href="/privacy-policy">B</a>')).toBe(
      'https://www.clinic.example/privacy',
    );
  });
});
