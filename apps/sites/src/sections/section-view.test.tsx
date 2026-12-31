import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PublishedSectionContent } from '@marketing-os/contracts';
import { at, snapshotFixture } from '../test/fixture';
import { SectionView } from './section-view';

const snapshot = snapshotFixture();
const page = at(snapshot.pages, 0);

function render(content: PublishedSectionContent, first = false): string {
  return renderToStaticMarkup(
    <SectionView content={content} context={{ snapshot, page, first }} />,
  );
}

describe('sections', () => {
  it('renders each of the twelve section types', () => {
    const html = page.sections
      .map((section, index) => render(section.content, index === 0))
      .join('\n');
    for (const text of [
      '<h1>Healthy smiles</h1>',
      'open on Sundays',
      'Sterile tools',
      '₹4,500',
      'Very kind',
      'per visit',
      'Do you open on Sunday?',
      'Our clinic',
      'Your name',
      'Ready?',
      'maps.google.com/maps?q=12%20MG%20Road%2C%20Bhavnagar',
      'hello@sunrise.example',
    ]) {
      expect(html).toContain(text);
    }
    expect(page.sections).toHaveLength(12);
  });

  it('uses h2 for a banner that is not first on the page', () => {
    expect(render(at(page.sections, 0).content, false)).toContain('<h2>Healthy smiles</h2>');
  });

  it('escapes text and never writes a script', () => {
    const html = render(at(page.sections, 6).content);
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;/script&gt;');
  });

  it('drops a link that is not http(s), mailto, tel or a path on the site', () => {
    const html = render({
      type: 'cta',
      version: 1,
      heading: 'Hi',
      // Never accepted by the schema; checked again when rendering.
      button: { label: 'Bad', href: 'javascript:alert(1)' },
      whatsappButton: false,
      background: 'brand',
    });
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<span class="s-button">Bad</span>');
  });

  it('marks links to other sites noopener and keeps the WhatsApp message', () => {
    const text = render(at(page.sections, 1).content);
    expect(text).toContain('href="https://maps.example.com/x" rel="noopener noreferrer"');
    const cta = render(at(page.sections, 9).content);
    expect(cta).toContain(
      'https://wa.me/919876543210?text=Hi%2C%20I%20would%20like%20an%20appointment',
    );
  });

  it('renders the form with unticked consent boxes and a hidden honeypot', () => {
    const html = render(at(page.sections, 8).content);
    expect(html).toContain('I agree to get WhatsApp messages from Sunrise Dental.');
    expect(html).toMatch(/<input type="checkbox" name="consent_whatsapp" value="yes"\/>/);
    expect(html).toContain('name="company_website"');
    expect(html).toContain('<option value="Cleaning">Cleaning</option>');
  });

  it('shows nothing for a form that is not in the snapshot', () => {
    expect(
      render({
        type: 'contact_form',
        version: 1,
        formId: '01970000-0000-7000-8000-0000000000ff',
        background: 'plain',
      }),
    ).toBe('');
  });
});
