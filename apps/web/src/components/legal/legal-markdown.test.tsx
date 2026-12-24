import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LegalMarkdown, parseLegalMarkdown, safeHref } from './legal-markdown';

describe('parseLegalMarkdown', () => {
  it('reads the effective date, wrapped paragraphs, quotes and both kinds of list', () => {
    const { effectiveDate, blocks } = parseLegalMarkdown(
      [
        '\uFEFFEffective date: 1 March 2027',
        '',
        '# Title',
        'First line',
        'second line.',
        '',
        '> Quote one',
        '> quote two',
        '',
        '- A',
        '  wrapped',
        '- B',
        '1. One',
        '2. Two',
        '',
        '### Small',
      ].join('\r\n'),
    );
    expect(effectiveDate).toBe('1 March 2027');
    expect(blocks).toEqual([
      { kind: 'h1', text: 'Title' },
      { kind: 'p', text: 'First line second line.' },
      { kind: 'quote', text: 'Quote one quote two' },
      { kind: 'ul', items: ['A wrapped', 'B'] },
      { kind: 'ol', start: 1, items: ['One', 'Two'] },
      { kind: 'h3', text: 'Small' },
    ]);
  });

  it('keeps a paragraph line that starts with a year, and the numbers of a split list', () => {
    expect(parseLegalMarkdown('Valid until March\n2027. Then it ends.').blocks).toEqual([
      { kind: 'p', text: 'Valid until March 2027. Then it ends.' },
    ]);
    expect(parseLegalMarkdown('1. One\n\n2. Two').blocks[1]).toEqual({
      kind: 'ol',
      start: 2,
      items: ['Two'],
    });
  });
});

describe('LegalMarkdown', () => {
  it('links only web, email and same-site addresses', () => {
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHref('mailto:help@example.com')).toBe('mailto:help@example.com');
    expect(safeHref('/meta/data-deletion')).toBe('/meta/data-deletion');
    for (const href of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//evil.example',
      '/\\evil',
      'http://x.example',
      'x',
    ]) {
      expect(safeHref(href), href).toBeNull();
    }
  });

  it('shows markup and unsafe links as text', () => {
    const { blocks } = parseLegalMarkdown(
      '<img src=x onerror=alert(1)> **Bold** [bad](javascript:void) [good](https://example.com)',
    );
    const { container } = render(<LegalMarkdown blocks={blocks} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.textContent).toContain('[bad](javascript:void)');
    expect(screen.getByText('Bold').tagName).toBe('STRONG');
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
