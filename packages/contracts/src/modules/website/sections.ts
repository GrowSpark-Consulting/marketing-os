/**
 * The section library (Week 4 plan day 23, decision D24 of that plan; review W3 to W6). A page is a list of sections, and
 * every section type has one strict schema with its own version. Anything that does not match is refused, also when it
 * comes from the AI: unknown fields, unknown types, a layout that is not on the list, a link we do not allow.
 *
 * The same schemas describe a draft (pictures are media IDs) and a published snapshot (pictures are resolved addresses):
 * `sectionContentSchemaFor(imageSchema)` builds both from one definition, so the two can never drift apart.
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import {
  draftImageSchema,
  lineText,
  linkSchema,
  multilineText,
  publishedImageSchema,
  richTextSchema,
} from './content.js';

/** The twelve section types of V1 (Week 4 plan D24), in the order the editor offers them. */
export const SECTION_TYPES = [
  'hero',
  'text',
  'features',
  'services',
  'testimonials',
  'pricing',
  'faq',
  'gallery',
  'contact_form',
  'cta',
  'map',
  'contact_details',
] as const;
export const sectionTypeSchema = z.enum(SECTION_TYPES);
export type SectionType = z.infer<typeof sectionTypeSchema>;

/** For the "Add a section" menu. */
export const SECTION_TYPE_OPTIONS = Object.freeze([
  { value: 'hero', label: 'Banner', description: 'A big heading, a short line and a button' },
  { value: 'text', label: 'Text', description: 'Paragraphs, headings and lists' },
  { value: 'features', label: 'Features', description: 'Short points with an icon' },
  { value: 'services', label: 'Services', description: 'What you offer, with pictures and prices' },
  { value: 'testimonials', label: 'Reviews', description: 'What customers say' },
  { value: 'pricing', label: 'Prices', description: 'Plans or packages side by side' },
  { value: 'faq', label: 'Questions', description: 'Questions and answers' },
  { value: 'gallery', label: 'Gallery', description: 'Pictures in a grid' },
  { value: 'contact_form', label: 'Form', description: 'A form that adds the person to Contacts' },
  { value: 'cta', label: 'Call to action', description: 'One line and a button' },
  { value: 'map', label: 'Map', description: 'Where to find you' },
  {
    value: 'contact_details',
    label: 'Contact details',
    description: 'Phone, email, address and hours',
  },
] as const satisfies readonly { value: SectionType; label: string; description: string }[]);

export const SECTION_LIMITS = Object.freeze({
  /** Cards in features, services, testimonials, pricing; questions in a FAQ. */
  items: 24,
  galleryImages: 30,
  pricingFeatures: 15,
});

/** Layout and look: a fixed list each, never free CSS. */
export const SECTION_BACKGROUNDS = ['plain', 'muted', 'brand'] as const;
export const HERO_LAYOUTS = ['centered', 'image_left', 'image_right', 'image_background'] as const;
export const GRID_COLUMNS = [2, 3, 4] as const;
export const GALLERY_LAYOUTS = ['grid', 'masonry'] as const;
/** Icons the renderer has; the names are ours, not an icon library's. */
export const FEATURE_ICONS = [
  'check',
  'star',
  'heart',
  'shield',
  'clock',
  'phone',
  'map_pin',
  'leaf',
  'sparkles',
  'users',
  'award',
  'thumbs_up',
  'tools',
  'truck',
  'wallet',
  'smile',
] as const;

const heading = lineText(120);
const subheading = multilineText(300);
const background = z.enum(SECTION_BACKGROUNDS).default('plain');
const columns = z.union([z.literal(2), z.literal(3), z.literal(4)]);
const filledRichText = richTextSchema.refine((blocks) => blocks.length > 0, {
  error: 'Write something.',
});
/** A money amount as people read it on a site (`₹1,500`, `From ₹999/month`). Text, not a calculation. */
const priceLabel = lineText(40);
const items = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(SECTION_LIMITS.items);

/** Builds the twelve section schemas for one kind of picture (draft: media ID; snapshot: address). */
function sectionSchemas<I extends z.ZodType>(image: I) {
  const hero = z.strictObject({
    type: z.literal('hero'),
    version: z.literal(1),
    layout: z.enum(HERO_LAYOUTS).default('centered'),
    heading: heading.pipe(z.string().min(1)),
    subheading: subheading.optional(),
    image: image.nullable().default(null),
    primaryButton: linkSchema.nullable().default(null),
    secondaryButton: linkSchema.nullable().default(null),
  });

  const text = z.strictObject({
    type: z.literal('text'),
    version: z.literal(1),
    heading: heading.optional(),
    body: filledRichText,
    background,
  });

  const features = z.strictObject({
    type: z.literal('features'),
    version: z.literal(1),
    heading: heading.optional(),
    subheading: subheading.optional(),
    columns: columns.default(3),
    items: items(
      z.strictObject({
        icon: z.enum(FEATURE_ICONS).nullable().default(null),
        title: lineText(80).pipe(z.string().min(1)),
        text: multilineText(400).optional(),
      }),
    ),
    background,
  });

  const services = z.strictObject({
    type: z.literal('services'),
    version: z.literal(1),
    heading: heading.optional(),
    subheading: subheading.optional(),
    columns: columns.default(3),
    items: items(
      z.strictObject({
        title: lineText(80).pipe(z.string().min(1)),
        text: multilineText(600).optional(),
        image: image.nullable().default(null),
        price: priceLabel.optional(),
        link: linkSchema.nullable().default(null),
      }),
    ),
    background,
  });

  const testimonials = z.strictObject({
    type: z.literal('testimonials'),
    version: z.literal(1),
    heading: heading.optional(),
    items: items(
      z.strictObject({
        quote: multilineText(800).pipe(z.string().min(1)),
        name: lineText(80).pipe(z.string().min(1)),
        /** "Patient since 2019", "Chennai". */
        detail: lineText(80).optional(),
        rating: z.int().min(1).max(5).nullable().default(null),
        photo: image.nullable().default(null),
      }),
    ),
    background,
  });

  const pricing = z.strictObject({
    type: z.literal('pricing'),
    version: z.literal(1),
    heading: heading.optional(),
    subheading: subheading.optional(),
    items: z
      .array(
        z.strictObject({
          name: lineText(60).pipe(z.string().min(1)),
          price: priceLabel.pipe(z.string().min(1)),
          /** "per month", "one time". */
          period: lineText(30).optional(),
          description: multilineText(300).optional(),
          features: z
            .array(lineText(120).pipe(z.string().min(1)))
            .max(SECTION_LIMITS.pricingFeatures)
            .default([]),
          highlighted: z.boolean().default(false),
          button: linkSchema.nullable().default(null),
        }),
      )
      .min(1)
      .max(6),
    background,
  });

  const faq = z.strictObject({
    type: z.literal('faq'),
    version: z.literal(1),
    heading: heading.optional(),
    /** Also the FAQ schema markup of the page (Week 4 plan day 25). */
    items: items(
      z.strictObject({
        question: lineText(200).pipe(z.string().min(1)),
        answer: filledRichText,
      }),
    ),
    background,
  });

  const gallery = z.strictObject({
    type: z.literal('gallery'),
    version: z.literal(1),
    heading: heading.optional(),
    layout: z.enum(GALLERY_LAYOUTS).default('grid'),
    columns: columns.default(3),
    images: z
      .array(z.strictObject({ image, caption: lineText(150).optional() }))
      .min(1)
      .max(SECTION_LIMITS.galleryImages),
    background,
  });

  const contactForm = z.strictObject({
    type: z.literal('contact_form'),
    version: z.literal(1),
    heading: heading.optional(),
    subheading: subheading.optional(),
    /**
     * A form of this business (`forms.ts`). Its fields, consent boxes and success message are set in the form builder,
     * not here, so one form can sit on several pages. A form of another business is a validation error.
     */
    formId: z.uuid(),
    background,
  });

  const cta = z.strictObject({
    type: z.literal('cta'),
    version: z.literal(1),
    heading: heading.pipe(z.string().min(1)),
    text: multilineText(300).optional(),
    button: linkSchema,
    /**
     * Also offer "Chat on WhatsApp" with the site's WhatsApp number. The message is this page's (`pages.ts`), else the
     * site's.
     */
    whatsappButton: z.boolean().default(false),
    background: z.enum(SECTION_BACKGROUNDS).default('brand'),
  });

  /**
   * A map of an address. No embed code and no map address: the renderer builds the map from the address, so a section
   * cannot load another site's script.
   */
  const map = z.strictObject({
    type: z.literal('map'),
    version: z.literal(1),
    heading: heading.optional(),
    /** One line as a map search would take it. Empty: the address of the Brain. */
    address: lineText(300).optional(),
    zoom: z.int().min(10).max(19).default(15),
  });

  /**
   * Phone, email, address and opening hours. `fromBrain: true` shows the Brain's current details at publish time; false
   * shows the ones typed here.
   */
  const contactDetails = z.strictObject({
    type: z.literal('contact_details'),
    version: z.literal(1),
    heading: heading.optional(),
    fromBrain: z.boolean().default(true),
    phone: lineText(30).optional(),
    email: z.email().max(254).optional(),
    address: multilineText(300).optional(),
    hours: multilineText(300).optional(),
    showWhatsapp: z.boolean().default(true),
    background,
  });

  return [
    hero,
    text,
    features,
    services,
    testimonials,
    pricing,
    faq,
    gallery,
    contactForm,
    cta,
    map,
    contactDetails,
  ] as const;
}

/** The content of a section in a draft: one of the twelve, discriminated by `type`. */
export const sectionContentSchema = z.discriminatedUnion('type', [
  ...sectionSchemas(draftImageSchema),
]);
export type SectionContent = z.infer<typeof sectionContentSchema>;
/** What a request or the AI may send: defaults are filled in by the server. */
export type SectionContentInput = z.input<typeof sectionContentSchema>;

/** The content of a section in a published snapshot: pictures are addresses. */
export const publishedSectionContentSchema = z.discriminatedUnion('type', [
  ...sectionSchemas(publishedImageSchema),
]);
export type PublishedSectionContent = z.infer<typeof publishedSectionContentSchema>;

/** The current version of each section type. A saved section of an older version is upgraded when it is next saved. */
export const SECTION_VERSIONS: Readonly<Record<SectionType, 1>> = Object.freeze({
  hero: 1,
  text: 1,
  features: 1,
  services: 1,
  testimonials: 1,
  pricing: 1,
  faq: 1,
  gallery: 1,
  contact_form: 1,
  cta: 1,
  map: 1,
  contact_details: 1,
});

/** A section on a page in a draft. `hidden` sections are kept in the draft but never published. */
export const sectionSchema = z.strictObject({
  id: z.uuid(),
  hidden: z.boolean(),
  content: sectionContentSchema,
});
export type Section = z.infer<typeof sectionSchema>;

/** The media IDs a section uses, so the API can check them in the current business and the publisher can resolve them. */
export function sectionMediaIds(content: SectionContent): string[] {
  switch (content.type) {
    case 'hero':
      return content.image ? [content.image.mediaId] : [];
    case 'services':
      return content.items.flatMap((item) => (item.image ? [item.image.mediaId] : []));
    case 'testimonials':
      return content.items.flatMap((item) => (item.photo ? [item.photo.mediaId] : []));
    case 'gallery':
      return content.images.map((entry) => entry.image.mediaId);
    default:
      return [];
  }
}
