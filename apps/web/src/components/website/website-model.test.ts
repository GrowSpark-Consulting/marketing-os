import { describe, expect, it } from 'vitest';
import { menuOf } from '@/app/b/[businessId]/website/[siteId]/site-pages';
import { slugForPath } from './page-path';
import { plainToRichText, richTextToPlain } from './rich-text';

describe('website editor helpers', () => {
  it('turns a title into a page address', () => {
    expect(slugForPath('About us')).toBe('/about-us');
    expect(slugForPath('  Prices & Offers!! ')).toBe('/prices-offers');
    expect(slugForPath('!!')).toBe('');
  });

  it('keeps paragraphs, lists and headings through plain text', () => {
    const text = '## Our story\n\nWe opened in 2019.\n\n- Friendly\n- Close by';
    expect(richTextToPlain(plainToRichText(text))).toBe(text);
  });

  it('lists the menu pages in menu order', () => {
    const page = (id: string, menuOrder: number | null) => ({
      id,
      siteId: 's',
      path: `/${id}`,
      title: id,
      kind: 'page' as const,
      hidden: false,
      menuOrder,
      sectionCount: 0,
      updatedAt: '2026-12-31T00:00:00.000Z',
    });
    expect(menuOf([page('b', 1), page('x', null), page('a', 0)]).map((p) => p.id)).toEqual([
      'a',
      'b',
    ]);
  });
});
