/** Rich text as plain words, for meta descriptions and FAQ markup. */
import type { RichText, RichTextInline } from '@marketing-os/contracts';

function inlineText(items: readonly RichTextInline[]): string {
  return items
    .map((item) =>
      item.type === 'text' ? item.text : item.children.map((run) => run.text).join(''),
    )
    .join('');
}

export function richTextToPlain(blocks: RichText): string {
  return blocks
    .map((block) =>
      block.type === 'list' ? block.items.map(inlineText).join('\n') : inlineText(block.children),
    )
    .join('\n\n');
}
