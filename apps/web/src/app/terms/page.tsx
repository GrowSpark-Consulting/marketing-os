import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { LegalMarkdown, parseLegalMarkdown } from '@/components/legal/legal-markdown';
import { Card } from '@/components/ui/card';

const readTerms = () => readFile(join(process.cwd(), 'content/legal/terms.md'), 'utf8');

/** Kept out of search engines until there are terms to find. */
export async function generateMetadata(): Promise<Metadata> {
  const { effectiveDate } = parseLegalMarkdown(await readTerms());
  return { title: 'Terms of Service', ...(effectiveDate === null && { robots: { index: false } }) };
}

/**
 * The public Terms of Service. All wording, with the effective date, comes from content/legal/terms.md:
 * change the file, not this page (docs/developer-b/legal-content-checklist.md). The approved text has a line
 * "Effective date: …"; without it the page says that it waits for approval, whatever else the file has.
 */
export async function TermsContent({ markdown }: { markdown?: string }) {
  const { effectiveDate, blocks } = parseLegalMarkdown(markdown ?? (await readTerms()));
  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <Card className="flex flex-col gap-4">
        {effectiveDate === null ? (
          <div role="note" className="rounded-md bg-warning-tint p-3 text-body text-fg">
            <p className="font-semibold">Waiting for approved content</p>
            <p>The Terms of Service have not been published yet.</p>
          </div>
        ) : (
          <p className="text-caption font-medium text-fg-subtle">Effective date: {effectiveDate}</p>
        )}
        <div className="flex flex-col gap-3 text-body break-words text-fg-muted">
          <LegalMarkdown blocks={blocks} />
        </div>
      </Card>
    </main>
  );
}

export default function TermsPage() {
  return <TermsContent />;
}
