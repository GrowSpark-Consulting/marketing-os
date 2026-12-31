/** Structured rich text (contracts `richTextSchema`) as elements. There is no HTML in it, so nothing is set as HTML. */
import type { RichText as RichTextValue, RichTextInline } from '@marketing-os/contracts';
import { SiteLink } from './site-link';

function Inlines({ items }: { items: readonly RichTextInline[] }) {
  return items.map((item, index) => {
    if (item.type === 'link') {
      return (
        <SiteLink key={index} href={item.href}>
          <Inlines items={item.children} />
        </SiteLink>
      );
    }
    let node: React.ReactNode = item.text;
    if (item.italic === true) node = <em>{node}</em>;
    if (item.bold === true) node = <strong>{node}</strong>;
    return <span key={index}>{node}</span>;
  });
}

export function RichText({ blocks, className }: { blocks: RichTextValue; className?: string }) {
  return (
    <div className={className === undefined ? 's-rich' : `s-rich ${className}`}>
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          const Heading = block.level === 2 ? 'h2' : 'h3';
          return (
            <Heading key={index}>
              <Inlines items={block.children} />
            </Heading>
          );
        }
        if (block.type === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <Inlines items={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={index}>
            <Inlines items={block.children} />
          </p>
        );
      })}
    </div>
  );
}
