import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PrivacyPolicyContent } from './page';

describe('PrivacyPage', () => {
  it('renders effective date and McCarthy Labs Pte. Ltd. from content/legal/privacy.md', async () => {
    const markdown = readFileSync(join(process.cwd(), 'content/legal/privacy.md'), 'utf8');
    render(await PrivacyPolicyContent({ markdown }));

    expect(screen.getByText(/Effective date: 24 December 2026/)).toBeDefined();
    expect(screen.getByRole('heading', { name: 'Privacy Policy' })).toBeDefined();
    expect(screen.getAllByText(/McCarthy Labs Pte\. Ltd\./).length).toBeGreaterThanOrEqual(2);
  });
});
