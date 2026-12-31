/**
 * The building blocks of website content (Week 4 plan day 23; review W3, W4, W5): plain text, safe links, rich text and
 * pictures. Nothing here can hold HTML that runs: text is text (the renderer escapes it, and never uses
 * `dangerouslySetInnerHTML`), rich text is a fixed tree of allowed nodes, links are checked by parsing them, and a picture
 * is a media library ID in a draft and our own address only in a published snapshot.
 *
 * Owner: Developer B (`packages/contracts/src/modules/website/`).
 */
import { z } from 'zod';

// ---- Plain text ------------------------------------------------------------------------------------------------------

/** Control characters other than a line break and a tab: never in a text a visitor sees. */
// eslint-disable-next-line no-control-regex -- the point of this pattern is to find control characters
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/;

/** Text on one line, as typed, trimmed. `max` counts characters. */
export const lineText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !CONTROL_CHARACTERS.test(text) && !/[\r\n]/.test(text), {
      error: 'Use one line of plain text.',
    });

/** Text that may have line breaks (a paragraph a visitor reads), trimmed. */
export const multilineText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((text) => !CONTROL_CHARACTERS.test(text), { error: 'Use plain text.' });

// ---- Links -----------------------------------------------------------------------------------------------------------

/** The only kinds of link a customer site may have (Week 4 plan day 23; review W4). */
export const LINK_PROTOCOLS = ['http:', 'https:', 'mailto:', 'tel:'] as const;

export const LINK_MAX_LENGTH = 2000;

/** A path on the same site: `/`, `/services/cleaning`, `/offers/diwali#form`, `/contact?from=hero`. Never `//host`. */
const SAME_SITE_PATH =
  /^\/(?!\/)[A-Za-z0-9\-._~/%]*(?:\?[A-Za-z0-9\-._~%&=+]*)?(?:#[A-Za-z0-9\-._~]*)?$/;

/**
 * Whether `href` is a link we allow. It is parsed with `new URL`, and the parsed protocol is compared with the list, so
 * `JavaScript:`, `java\tscript:` and `data:` are all refused, however they are written. A path must start with one `/`.
 */
export function isSafeHref(href: string): boolean {
  if (href.length === 0 || href.length > LINK_MAX_LENGTH) return false;
  if (CONTROL_CHARACTERS.test(href) || /\s/.test(href)) return false;
  if (href.startsWith('/')) return SAME_SITE_PATH.test(href);
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (!(LINK_PROTOCOLS as readonly string[]).includes(url.protocol)) return false;
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    // No user name or password in a link: "https://bank.com@evil.example" shows one site and opens another.
    return url.hostname !== '' && url.username === '' && url.password === '';
  }
  return url.pathname !== '';
}

export const hrefSchema = z.string().trim().refine(isSafeHref, {
  error: 'Use a link that starts with https://, http://, mailto:, tel: or "/".',
});

/** A button or a text link: the words and where it goes. */
export const linkSchema = z.strictObject({
  label: lineText(60).pipe(z.string().min(1)),
  href: hrefSchema,
});
export type Link = z.infer<typeof linkSchema>;

// ---- Rich text -------------------------------------------------------------------------------------------------------

export const RICH_TEXT_LIMITS = Object.freeze({
  blocks: 50,
  inlinesPerBlock: 50,
  listItems: 30,
  textLength: 2000,
  /** All characters of one rich text together. */
  totalLength: 20_000,
});

/** A run of text, optionally bold and italic. */
export const richTextRunSchema = z.strictObject({
  type: z.literal('text'),
  text: multilineText(RICH_TEXT_LIMITS.textLength).pipe(z.string().min(1)),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
});

/** A link inside text. Its words are runs of text, not other links. */
export const richTextLinkSchema = z.strictObject({
  type: z.literal('link'),
  href: hrefSchema,
  children: z.array(richTextRunSchema).min(1).max(10),
});

export const richTextInlineSchema = z.discriminatedUnion('type', [
  richTextRunSchema,
  richTextLinkSchema,
]);
export type RichTextInline = z.infer<typeof richTextInlineSchema>;

const inlines = z.array(richTextInlineSchema).min(1).max(RICH_TEXT_LIMITS.inlinesPerBlock);

export const richTextBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('paragraph'), children: inlines }),
  /** Level 1 is the page's own title, so sections use 2 and 3. */
  z.strictObject({
    type: z.literal('heading'),
    level: z.union([z.literal(2), z.literal(3)]),
    children: inlines,
  }),
  z.strictObject({
    type: z.literal('list'),
    ordered: z.boolean(),
    items: z.array(inlines).min(1).max(RICH_TEXT_LIMITS.listItems),
  }),
]);
export type RichTextBlock = z.infer<typeof richTextBlockSchema>;

function richTextLength(blocks: readonly RichTextBlock[]): number {
  const inlineLength = (items: readonly RichTextInline[]) =>
    items.reduce(
      (sum, item) =>
        sum +
        (item.type === 'text'
          ? item.text.length
          : item.children.reduce((s, run) => s + run.text.length, 0)),
      0,
    );
  return blocks.reduce(
    (sum, block) =>
      sum +
      (block.type === 'list'
        ? block.items.reduce((s, item) => s + inlineLength(item), 0)
        : inlineLength(block.children)),
    0,
  );
}

/**
 * Structured rich text (Week 4 plan day 23: "stored as structured data"): paragraphs, headings and lists of text runs
 * and links, two levels deep at most. There is no HTML node, so there is nothing to clean: what does not match is refused.
 */
export const richTextSchema = z
  .array(richTextBlockSchema)
  .max(RICH_TEXT_LIMITS.blocks)
  .refine((blocks) => richTextLength(blocks) <= RICH_TEXT_LIMITS.totalLength, {
    error: `At most ${RICH_TEXT_LIMITS.totalLength} characters.`,
  });
export type RichText = z.infer<typeof richTextSchema>;

// ---- Pictures --------------------------------------------------------------------------------------------------------

/**
 * A picture in a draft: an image of this business's media library (review W5). Never an address. The API looks every
 * ID up in the current business when it saves, so another business's picture is a validation error. `alt` overrides the
 * media library's alt text for this place; empty: the library's.
 */
export const draftImageSchema = z.strictObject({
  mediaId: z.uuid(),
  alt: lineText(300).optional(),
});
export type DraftImage = z.infer<typeof draftImageSchema>;

/**
 * A picture in a published snapshot: the public address of the media library (D21), resolved when publishing. The
 * renderer asks for sizes that fit the screen from this address.
 */
export const publishedImageSchema = z.strictObject({
  src: z.url({ protocol: /^https$/ }),
  width: z.int().min(1),
  height: z.int().min(1),
  /** The alt text: of this place, else of the media library. Empty: decorative. */
  alt: z.string().max(300),
});
export type PublishedImage = z.infer<typeof publishedImageSchema>;
