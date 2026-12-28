import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TermsContent, generateMetadata } from './page';

afterEach(cleanup);
const file = () => readFileSync(join(process.cwd(), 'content/legal/terms.md'), 'utf8');
const APPROVED = `Effective date: 1 February 2027

# Terms of Service

## 1. First section

Text of the section.`;

describe('the Terms of Service page', () => {
  it('says that the approved text is still missing, and makes no terms up', async () => {
    render(await TermsContent({}));
    expect(screen.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/Waiting for approved content/);
    expect(screen.queryByText(/Effective date/)).toBeNull();
    // Until Raja supplies it, the file has the title and nothing else.
    expect(file().trim()).toBe('# Terms of Service');
    expect((await generateMetadata()).robots).toEqual({ index: false });
  });

  it('shows the text of the file once it has its effective date', async () => {
    render(await TermsContent({ markdown: APPROVED }));
    expect(screen.getByText('Effective date: 1 February 2027')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '1. First section' })).toBeTruthy();
    expect(screen.getByText('Text of the section.')).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('keeps the notice over a text without a date: that is a draft', async () => {
    render(await TermsContent({ markdown: APPROVED.replace(/^Effective.*\n/, '') }));
    expect(screen.getByText('Text of the section.')).toBeTruthy();
    expect(screen.getByRole('note')).toBeTruthy();
  });
});
