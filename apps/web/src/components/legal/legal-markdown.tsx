import { type ReactNode } from 'react';

/**
 * The small Markdown subset the legal pages use: headings, paragraphs, quotes, bulleted and
 * numbered lists, **bold** and [links](https://…). Everything is rendered as React text, never as
 * HTML, so markup in the file shows as plain characters.
 */
export type LegalBlock =
  | { kind: 'h1' | 'h2' | 'h3' | 'quote' | 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] };

export type LegalDocument = { effectiveDate: string | null; blocks: LegalBlock[] };

const EFFECTIVE_DATE = /^effective date:\s*(.*)$/i;
const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;
const NUMBERED = /^(\d{1,3})[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;

export function parseLegalMarkdown(raw: string): LegalDocument {
  const blocks: LegalBlock[] = [];
  let effectiveDate: string | null = null;
  /** The block the next line may continue; a blank line or a heading ends it. */
  let open: LegalBlock | null = null;
  const add = (block: LegalBlock) => {
    blocks.push(block);
    open = block;
  };

  for (const rawLine of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') {
      open = null;
      continue;
    }
    const previous = open as LegalBlock | null;

    const date: RegExpExecArray | null = effectiveDate === null ? EFFECTIVE_DATE.exec(line) : null;
    if (date) {
      effectiveDate = date[1] ?? '';
      open = null;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const kind = (['h1', 'h2', 'h3'] as const)[(heading[1] ?? '#').length - 1] ?? 'h3';
      blocks.push({ kind, text: heading[2] ?? '' });
      open = null;
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      if (previous?.kind === 'ul') previous.items.push(bullet[1] ?? '');
      else add({ kind: 'ul', items: [bullet[1] ?? ''] });
      continue;
    }
    const numbered = NUMBERED.exec(line);
    // Inside a paragraph a line may start with a number ("… of\n2026. We …"): that is not a list.
    if (numbered && previous?.kind !== 'p') {
      if (previous?.kind === 'ol') previous.items.push(numbered[2] ?? '');
      else add({ kind: 'ol', start: Number(numbered[1]), items: [numbered[2] ?? ''] });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      const text = quote[1] ?? '';
      if (previous?.kind === 'quote') previous.text = `${previous.text} ${text}`.trim();
      else add({ kind: 'quote', text });
      continue;
    }
    // Any other line continues the open block (a wrapped paragraph or list item).
    if (previous?.kind === 'ul' || previous?.kind === 'ol') {
      const last = previous.items.length - 1;
      previous.items[last] = `${previous.items[last] ?? ''} ${line}`;
    } else if (previous?.kind === 'p' || previous?.kind === 'quote') {
      previous.text = `${previous.text} ${line}`;
    } else {
      add({ kind: 'p', text: line });
    }
  }
  return { effectiveDate, blocks };
}

/** Only web, email and same-site addresses become links; anything else stays plain text. */
export function safeHref(href: string): string | null {
  if (/^\/(?![/\\])/.test(href)) return href;
  try {
    const { protocol } = new URL(href);
    return protocol === 'https:' || protocol === 'mailto:' ? href : null;
  } catch {
    return null;
  }
}

const INLINE = /(\*\*[^*]+\*\*|\[[^\]]+\]\([^()\s]+\))/g;

function renderInline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-fg">
          {part.slice(2, -2)}
        </strong>
      );
    }
    const link = /^\[([^\]]+)\]\(([^()\s]+)\)$/.exec(part);
    const href = link ? safeHref(link[2] ?? '') : null;
    if (link && href !== null) {
      const external = href.startsWith('https:');
      return (
        <a
          key={index}
          href={href}
          className="font-semibold text-brand underline"
          {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        >
          {link[1]}
        </a>
      );
    }
    return part;
  });
}

export function LegalMarkdown({ blocks }: { blocks: readonly LegalBlock[] }) {
  return blocks.map((block, index) => {
    switch (block.kind) {
      case 'h1':
        return (
          <h1 key={index} className="text-title-2 font-semibold text-fg">
            {renderInline(block.text)}
          </h1>
        );
      case 'h2':
        return (
          <h2 key={index} className="mt-2 text-subtitle font-semibold text-fg">
            {renderInline(block.text)}
          </h2>
        );
      case 'h3':
        return (
          <h3 key={index} className="text-body font-semibold text-fg">
            {renderInline(block.text)}
          </h3>
        );
      case 'quote':
        return (
          <p
            key={index}
            className="rounded-md bg-surface-subtle px-3 py-2 text-caption text-fg-muted"
          >
            {renderInline(block.text)}
          </p>
        );
      case 'ul':
        return (
          <ul key={index} className="list-disc space-y-1.5 ps-5">
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item)}</li>
            ))}
          </ul>
        );
      case 'ol':
        return (
          <ol key={index} start={block.start} className="list-decimal space-y-1.5 ps-5">
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item)}</li>
            ))}
          </ol>
        );
      case 'p':
        return <p key={index}>{renderInline(block.text)}</p>;
    }
  });
}
