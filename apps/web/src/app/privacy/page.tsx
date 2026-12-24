import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { Card } from '@/components/ui/card';

export const metadata: Metadata = {
  title: 'Privacy Policy',
};

type Block =
  | { kind: 'h1' | 'h2' | 'h3'; text: string }
  | { kind: 'quote' | 'p'; text: string }
  | { kind: 'ul'; items: string[] };

function parsePrivacyMarkdown(raw: string): { effectiveDate: string | null; blocks: Block[] } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let effectiveDate: string | null = null;
  const blocks: Block[] = [];
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ kind: 'ul', items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '') {
      flushList();
      continue;
    }
    if (effectiveDate === null && line.toLowerCase().startsWith('effective date:')) {
      effectiveDate = line.slice('effective date:'.length).trim();
      continue;
    }
    if (line.startsWith('- ')) {
      listItems.push(line.slice(2).trim());
      continue;
    }
    flushList();
    if (line.startsWith('### ')) {
      blocks.push({ kind: 'h3', text: line.slice(4).trim() });
    } else if (line.startsWith('## ')) {
      blocks.push({ kind: 'h2', text: line.slice(3).trim() });
    } else if (line.startsWith('# ')) {
      blocks.push({ kind: 'h1', text: line.slice(2).trim() });
    } else if (line.startsWith('> ')) {
      blocks.push({ kind: 'quote', text: line.slice(2).trim() });
    } else {
      blocks.push({ kind: 'p', text: line });
    }
  }
  flushList();
  return { effectiveDate, blocks };
}

function renderInlineBold(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={index} className="font-semibold text-fg">
        {part.slice(2, -2)}
      </strong>
    ) : (
      part
    ),
  );
}

export async function PrivacyPolicyContent({ markdown }: { markdown?: string }) {
  const source =
    markdown ?? (await readFile(join(process.cwd(), 'content/legal/privacy.md'), 'utf8'));
  const { effectiveDate, blocks } = parsePrivacyMarkdown(source);

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <Card className="flex flex-col gap-4">
        {effectiveDate !== null && (
          <p className="text-caption font-medium text-fg-subtle">
            Effective date: {effectiveDate}
          </p>
        )}
        <div className="flex flex-col gap-3 text-body text-fg-muted">
          {blocks.map((block, index) => {
            switch (block.kind) {
              case 'h1':
                return (
                  <h1 key={index} className="text-title font-semibold text-fg">
                    {renderInlineBold(block.text)}
                  </h1>
                );
              case 'h2':
                return (
                  <h2 key={index} className="mt-2 text-subtitle font-semibold text-fg">
                    {renderInlineBold(block.text)}
                  </h2>
                );
              case 'h3':
                return (
                  <h3 key={index} className="text-body font-semibold text-fg">
                    {renderInlineBold(block.text)}
                  </h3>
                );
              case 'quote':
                return (
                  <p
                    key={index}
                    className="rounded-md bg-surface-subtle px-3 py-2 text-caption text-fg-muted"
                  >
                    {renderInlineBold(block.text)}
                  </p>
                );
              case 'ul':
                return (
                  <ul key={index} className="list-disc space-y-1.5 ps-5">
                    {block.items.map((item, itemIdx) => (
                      <li key={itemIdx}>{renderInlineBold(item)}</li>
                    ))}
                  </ul>
                );
              case 'p':
                return <p key={index}>{renderInlineBold(block.text)}</p>;
            }
          })}
        </div>
      </Card>
    </main>
  );
}

export default function PrivacyPage() {
  return <PrivacyPolicyContent />;
}
