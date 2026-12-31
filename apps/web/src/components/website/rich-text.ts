/**
 * Plain text to structured rich text and back (contracts modules/website/content.ts). The editor shows rich text as
 * plain text: an empty line starts a new paragraph, lines that start with "- " make a list, and a line that starts
 * with "## " is a heading. Bold, italic and links typed elsewhere stay as they were until the text is changed.
 */
import type { RichText, RichTextBlock, RichTextInline } from '@marketing-os/contracts';

const inlineText = (items: readonly RichTextInline[]) =>
  items
    .map((item) => (item.type === 'text' ? item.text : item.children.map((c) => c.text).join('')))
    .join('');

export function richTextToPlain(blocks: RichText): string {
  return blocks
    .map((block) => {
      if (block.type === 'heading') return `## ${inlineText(block.children)}`;
      if (block.type === 'list')
        return block.items.map((item) => `- ${inlineText(item)}`).join('\n');
      return inlineText(block.children);
    })
    .join('\n\n');
}

const run = (text: string): RichTextInline[] => [{ type: 'text', text }];

export function plainToRichText(text: string): RichText {
  const blocks: RichTextBlock[] = [];
  for (const chunk of text.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
    const lines = chunk
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    if (lines.length === 0) continue;
    if (lines.every((line) => line.startsWith('- '))) {
      blocks.push({
        type: 'list',
        ordered: false,
        items: lines.map((line) => run(line.slice(2).trim() || '-')),
      });
    } else if (lines.length === 1 && lines[0]?.startsWith('## ')) {
      blocks.push({ type: 'heading', level: 2, children: run(lines[0].slice(3).trim() || '-') });
    } else {
      blocks.push({ type: 'paragraph', children: run(lines.join('\n')) });
    }
  }
  return blocks;
}
