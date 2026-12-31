import { describe, expect, it } from 'vitest';
import { at, entryFixture, snapshotFixture } from '../test/fixture';
import { canonicalUrl, findPage, whatsappUrl } from './pages';
import { pageMetadata, pageStructuredData, serializeJsonLd } from './seo';
import { buildSitemap } from './sitemap';
import { readableOn } from './theme';

describe('pages', () => {
  const snapshot = snapshotFixture();

  it('finds a page by path', () => {
    expect(findPage(entryFixture(), snapshot, '/services')?.title).toBe('Services');
    expect(findPage(entryFixture(), snapshot, '/nope')).toBeNull();
  });

  it('serves only /blog and /offers in folder mode', () => {
    const entry = entryFixture({ serve: 'folder' });
    expect(findPage(entry, snapshot, '/')).toBeNull();
    expect(findPage(entry, snapshot, '/offers/diwali')?.title).toBe('Diwali offer');
  });

  it('builds canonical and WhatsApp addresses', () => {
    expect(canonicalUrl(entryFixture(), '/')).toBe('https://www.sunrise.example/');
    expect(canonicalUrl(entryFixture(), '/services')).toBe('https://www.sunrise.example/services');
    expect(whatsappUrl('+919876543210', 'Hi & hello')).toBe(
      'https://wa.me/919876543210?text=Hi%20%26%20hello',
    );
    expect(whatsappUrl('+919876543210', '  ')).toBe('https://wa.me/919876543210');
  });
});

describe('seo', () => {
  const snapshot = snapshotFixture();
  const entry = entryFixture();

  it('sets title, description, canonical and robots', () => {
    const home = pageMetadata(entry, snapshot, at(snapshot.pages, 0));
    expect(home.title).toBe('Sunrise Dental in Bhavnagar');
    expect(home.description).toBe('Gentle dental care.');
    expect(home.alternates?.canonical).toBe('https://www.sunrise.example/');
    expect(home.robots).toEqual({ index: true, follow: true });

    const offer = pageMetadata(entry, snapshot, at(snapshot.pages, 2));
    expect(offer.title).toBe('Diwali offer | Sunrise Dental');
    expect(offer.robots).toEqual({ index: false, follow: false });
  });

  it('describes the business on the home page and the questions of FAQ sections', () => {
    const data = pageStructuredData(entry, snapshot, at(snapshot.pages, 0));
    expect(data.map((item) => item['@type'])).toEqual(['LocalBusiness', 'FAQPage']);
    expect(pageStructuredData(entry, snapshot, at(snapshot.pages, 1))).toEqual([]);
  });

  it('writes JSON-LD that cannot close its script element', () => {
    const data = pageStructuredData(entry, snapshot, at(snapshot.pages, 0));
    const json = serializeJsonLd(data[1]);
    expect(json).not.toContain('<');
    expect(json).not.toContain('>');
    expect(JSON.parse(json)).toEqual(data[1]);
  });

  it('lists only indexable pages in the sitemap, and only the folders in folder mode', () => {
    const full = buildSitemap(entry, snapshot);
    expect(full).toContain('<loc>https://www.sunrise.example/</loc>');
    expect(full).toContain('<loc>https://www.sunrise.example/services</loc>');
    expect(full).not.toContain('diwali');
    const folder = buildSitemap(entryFixture({ serve: 'folder' }), snapshot);
    expect(folder).not.toContain('/services');
  });

  it('picks readable text on the theme colours', () => {
    expect(readableOn('#ffffff')).toBe('#111111');
    expect(readableOn('#0f766e')).toBe('#ffffff');
  });
});
