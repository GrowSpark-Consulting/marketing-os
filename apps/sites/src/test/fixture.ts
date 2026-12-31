/** A published snapshot and host map entry with one of every section, checked against the contracts. */
import {
  hostMapEntrySchema,
  siteSnapshotSchema,
  type HostMapEntry,
  type SiteSnapshot,
} from '@marketing-os/contracts';

export const SITE_ID = '01970000-0000-7000-8000-0000000000a1';
export const FORM_ID = '01970000-0000-7000-8000-0000000000f1';
const image = (name: string) => ({
  src: `https://media.example.com/${name}.jpg`,
  width: 1200,
  height: 800,
  alt: `${name} picture`,
});
const sectionId = (n: number) => `01970000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export function snapshotFixture(
  versionNumber = 1,
  overrides: Partial<SiteSnapshot> = {},
): SiteSnapshot {
  return siteSnapshotSchema.parse({
    schemaVersion: 1,
    siteId: SITE_ID,
    versionNumber,
    publishedAt: '2026-12-31T10:00:00.000Z',
    apiOrigin: 'https://api.example.com',
    site: {
      name: 'Sunrise Dental',
      language: 'en',
      theme: {
        primaryColor: '#0f766e',
        accentColor: '#f59e0b',
        font: 'inter',
        logo: image('logo'),
      },
      tracking: { metaPixelId: '1234567890', ga4Id: 'G-ABC1234' },
      whatsappNumber: '+919876543210',
    },
    business: {
      name: 'Sunrise Dental',
      phone: '+91 98765 43210',
      email: 'hello@sunrise.example',
      address: '12 MG Road, Bhavnagar',
      hours: 'Mon to Sat, 9 to 7',
      city: 'Bhavnagar',
    },
    menu: [
      { title: 'Home', path: '/' },
      { title: 'Services', path: '/services' },
    ],
    pages: [
      {
        path: '/',
        title: 'Home',
        kind: 'page',
        seo: {
          title: 'Sunrise Dental in Bhavnagar',
          description: 'Gentle dental care.',
          noIndex: false,
          shareImage: null,
        },
        whatsappMessage: 'Hi, I would like an appointment',
        sections: [
          {
            id: sectionId(1),
            content: {
              type: 'hero',
              version: 1,
              layout: 'image_right',
              heading: 'Healthy smiles',
              subheading: 'Gentle care for the whole family',
              image: image('hero'),
              primaryButton: { label: 'Book a visit', href: '/contact' },
              secondaryButton: null,
            },
          },
          {
            id: sectionId(2),
            content: {
              type: 'text',
              version: 1,
              body: [
                {
                  type: 'paragraph',
                  children: [
                    { type: 'text', text: 'We are ', bold: false },
                    { type: 'text', text: 'open on Sundays', bold: true },
                    {
                      type: 'link',
                      href: 'https://maps.example.com/x',
                      children: [{ type: 'text', text: ' map' }],
                    },
                  ],
                },
                { type: 'list', ordered: false, items: [[{ type: 'text', text: 'Cleaning' }]] },
              ],
              background: 'plain',
            },
          },
          {
            id: sectionId(3),
            content: {
              type: 'features',
              version: 1,
              heading: 'Why us',
              columns: 3,
              items: [{ icon: 'shield', title: 'Safe', text: 'Sterile tools' }],
              background: 'muted',
            },
          },
          {
            id: sectionId(4),
            content: {
              type: 'services',
              version: 1,
              heading: 'Services',
              columns: 2,
              items: [
                {
                  title: 'Root canal',
                  text: 'Painless',
                  image: image('rc'),
                  price: '₹4,500',
                  link: { label: 'More', href: '/services/root-canal' },
                },
              ],
              background: 'plain',
            },
          },
          {
            id: sectionId(5),
            content: {
              type: 'testimonials',
              version: 1,
              items: [
                { quote: 'Very kind', name: 'Asha', detail: 'Bhavnagar', rating: 4, photo: null },
              ],
              background: 'plain',
            },
          },
          {
            id: sectionId(6),
            content: {
              type: 'pricing',
              version: 1,
              items: [
                {
                  name: 'Check-up',
                  price: '₹500',
                  period: 'per visit',
                  features: ['X-ray'],
                  highlighted: true,
                  button: null,
                },
              ],
              background: 'plain',
            },
          },
          {
            id: sectionId(7),
            content: {
              type: 'faq',
              version: 1,
              heading: 'Questions',
              items: [
                {
                  question: 'Do you open on Sunday?',
                  answer: [
                    {
                      type: 'paragraph',
                      children: [{ type: 'text', text: 'Yes </script><script>alert(1)</script>' }],
                    },
                  ],
                },
              ],
              background: 'plain',
            },
          },
          {
            id: sectionId(8),
            content: {
              type: 'gallery',
              version: 1,
              layout: 'grid',
              columns: 3,
              images: [{ image: image('clinic'), caption: 'Our clinic' }],
              background: 'plain',
            },
          },
          {
            id: sectionId(9),
            content: {
              type: 'contact_form',
              version: 1,
              heading: 'Write to us',
              formId: FORM_ID,
              background: 'plain',
            },
          },
          {
            id: sectionId(10),
            content: {
              type: 'cta',
              version: 1,
              heading: 'Ready?',
              button: { label: 'Call now', href: 'tel:+919876543210' },
              whatsappButton: true,
              background: 'brand',
            },
          },
          { id: sectionId(11), content: { type: 'map', version: 1, heading: 'Find us', zoom: 15 } },
          {
            id: sectionId(12),
            content: {
              type: 'contact_details',
              version: 1,
              fromBrain: true,
              showWhatsapp: true,
              background: 'plain',
            },
          },
        ],
      },
      {
        path: '/services',
        title: 'Services',
        kind: 'page',
        seo: { title: '', description: '', noIndex: false, shareImage: null },
        whatsappMessage: '',
        sections: [],
      },
      {
        path: '/offers/diwali',
        title: 'Diwali offer',
        kind: 'landing',
        seo: { title: '', description: '', noIndex: true, shareImage: null },
        whatsappMessage: '',
        sections: [],
      },
    ],
    forms: [
      {
        id: FORM_ID,
        name: 'Contact',
        fields: [
          { id: 'name', label: 'Your name', type: 'text', required: true, contactField: 'name' },
          { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
          {
            id: 'topic',
            label: 'Topic',
            type: 'choice',
            required: false,
            options: ['Cleaning', 'Braces'],
            contactField: null,
          },
        ],
        consents: [
          { channel: 'whatsapp', wording: 'I agree to get WhatsApp messages from Sunrise Dental.' },
        ],
        submitLabel: 'Send',
        successMessage: 'Thank you, we will call you soon.',
        continueOnWhatsapp: { message: 'Hi, I just sent the form' },
      },
    ],
    ...overrides,
  });
}

export function entryFixture(overrides: Partial<HostMapEntry> = {}): HostMapEntry {
  return hostMapEntrySchema.parse({
    host: 'sunrise.sites.example.com',
    siteId: SITE_ID,
    versionNumber: 1,
    serve: 'full_site',
    originHost: null,
    canonicalOrigin: 'https://www.sunrise.example',
    updatedAt: '2026-12-31T10:00:00.000Z',
    ...overrides,
  });
}

export const encode = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));

/** `list[index]`, failing the test when it is missing. */
export function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item ${String(index)}`);
  return item;
}
