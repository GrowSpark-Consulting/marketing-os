import type { SiteFacts } from '@marketing-os/core/fetch';
import { describe, expect, it } from 'vitest';
import { foundItemsFromFacts, hexColour } from './site-facts.js';

const facts = (over: Partial<SiteFacts> = {}): SiteFacts => ({
  siteName: null,
  title: null,
  description: null,
  social: {},
  phones: [],
  emails: [],
  whatsappNumbers: [],
  metaPixel: false,
  googleAnalytics4: false,
  whatsappButton: false,
  platform: 'other',
  themeColor: null,
  logoUrl: null,
  fonts: [],
  privacyPolicyUrl: null,
  ...over,
});

describe('foundItemsFromFacts', () => {
  it('reports tracking and platform even when absent, and the site address', () => {
    const items = foundItemsFromFacts(facts(), 'https://example.in/', 'IN');
    expect(items.map((item) => [item.target, item.value])).toEqual([
      [{ type: 'field', key: 'links.website' }, 'https://example.in/'],
      [{ type: 'field', key: 'website.platform' }, 'other'],
      [{ type: 'field', key: 'website.metaPixel' }, false],
      [{ type: 'field', key: 'website.googleAnalytics4' }, false],
      [{ type: 'field', key: 'website.whatsappButton' }, false],
    ]);
  });

  it('suggests the privacy policy page, https only (Meta requires it on lead forms)', () => {
    const found = (privacyPolicyUrl: string | null) =>
      foundItemsFromFacts(facts({ privacyPolicyUrl }), 'https://example.in/', 'IN').find(
        (item) => item.target.type === 'field' && item.target.key === 'links.privacyPolicy',
      );
    expect(found('https://example.in/privacy-policy')).toMatchObject({
      group: 'social',
      label: 'Privacy policy page',
      value: 'https://example.in/privacy-policy',
      confidence: 'high',
    });
    expect(found('http://example.in/privacy-policy')).toBeUndefined();
    expect(found(null)).toBeUndefined();
  });

  it('keeps the first valid phone and email; reads phones in the business country', () => {
    const items = foundItemsFromFacts(
      facts({
        phones: ['12345', '020 7946 0958'],
        emails: ['not-an-email', 'Info@Example.CO.UK'],
        whatsappNumbers: ['00', '447946000000'],
      }),
      'https://example.co.uk/',
      'GB',
    );
    const value = (key: string) =>
      items.find((item) => item.target.type === 'field' && item.target.key === key)?.value;
    expect(value('contact.phone')).toBe('+442079460958');
    expect(value('contact.email')).toBe('info@example.co.uk');
    expect(value('contact.whatsapp')).toBe('+447946000000'); // the first valid one
  });

  it('marks brand hints low confidence and drops invalid ones', () => {
    const items = foundItemsFromFacts(
      facts({
        themeColor: '#ABC',
        fonts: ['Poppins', 'Open Sans', 'Lato', 'Roboto'],
        logoUrl: 'javascript:x',
      }),
      'https://example.in/',
      'IN',
    );
    const brand = items.filter((item) => item.group === 'business');
    expect(brand.map((item) => [item.label, item.value, item.confidence])).toEqual([
      ['Brand colours', ['#aabbcc'], 'low'],
      [expect.any(String), ['Poppins', 'Open Sans', 'Lato'], 'low'],
    ]);
  });
});

describe('hexColour', () => {
  it('normalises #rrggbb and #rgb, refuses the rest', () => {
    expect(hexColour('#1A73E8')).toBe('#1a73e8');
    expect(hexColour(' #abc ')).toBe('#aabbcc');
    expect(hexColour('rgb(0,0,0)')).toBeUndefined();
    expect(hexColour(null)).toBeUndefined();
  });
});
