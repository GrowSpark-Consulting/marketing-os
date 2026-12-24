import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { LegalMarkdown, parseLegalMarkdown } from '@/components/legal/legal-markdown';
import { Card } from '@/components/ui/card';

export const metadata: Metadata = {
  title: 'Privacy Policy',
};

/**
 * The public Privacy Policy. All wording, with the effective date, comes from
 * content/legal/privacy.md: change the file, not this page
 * (docs/developer-b/legal-content-checklist.md).
 */
export async function PrivacyPolicyContent({ markdown }: { markdown?: string }) {
  const source =
    markdown ?? (await readFile(join(process.cwd(), 'content/legal/privacy.md'), 'utf8'));
  const { effectiveDate, blocks } = parseLegalMarkdown(source);

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <Card className="flex flex-col gap-4">
        {effectiveDate !== null && (
          <p className="text-caption font-medium text-fg-subtle">Effective date: {effectiveDate}</p>
        )}
        <div className="flex flex-col gap-3 text-body break-words text-fg-muted">
          <LegalMarkdown blocks={blocks} />
        </div>
      </Card>
    </main>
  );
}

export default function PrivacyPage() {
  return <PrivacyPolicyContent />;
}
