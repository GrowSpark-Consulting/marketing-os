/**
 * Our starter section templates (Week 4 plan day 23: "plus our starter templates"). The same for every business, so
 * they are code, not rows: a global table would need a decision (docs/global-tables.md). Their IDs never change.
 */
import { sectionContentSchema, type SectionTemplate } from '@marketing-os/contracts';

const CREATED_AT = '2026-12-31T00:00:00.000Z';
const text = (value: string) => [{ type: 'paragraph', children: [{ type: 'text', text: value }] }];

const starters: readonly { id: string; name: string; content: unknown }[] = [
  {
    id: '019b7400-0000-7000-8000-000000000001',
    name: 'Welcome banner',
    content: {
      type: 'hero',
      version: 1,
      heading: 'Care you can trust, close to home',
      subheading: 'Tell visitors in one line what you do and for whom.',
      primaryButton: { label: 'Book a visit', href: '/contact' },
    },
  },
  {
    id: '019b7400-0000-7000-8000-000000000002',
    name: 'Why choose us',
    content: {
      type: 'features',
      version: 1,
      heading: 'Why people choose us',
      items: [
        { icon: 'award', title: 'Experienced team', text: 'Say how long you have done this.' },
        { icon: 'clock', title: 'On time', text: 'Say how you respect their time.' },
        { icon: 'wallet', title: 'Fair prices', text: 'Say what is included.' },
      ],
    },
  },
  {
    id: '019b7400-0000-7000-8000-000000000003',
    name: 'Questions people ask',
    content: {
      type: 'faq',
      version: 1,
      heading: 'Questions people ask',
      items: [
        { question: 'When are you open?', answer: text('Give your days and hours.') },
        {
          question: 'Do I need to book?',
          answer: text('Say how people book and how fast you reply.'),
        },
      ],
    },
  },
  {
    id: '019b7400-0000-7000-8000-000000000004',
    name: 'Call to action',
    content: {
      type: 'cta',
      version: 1,
      heading: 'Ready to get started?',
      text: 'One line on what happens when they get in touch.',
      button: { label: 'Contact us', href: '/contact' },
      whatsappButton: true,
    },
  },
  {
    id: '019b7400-0000-7000-8000-000000000005',
    name: 'Contact details',
    content: { type: 'contact_details', version: 1, heading: 'Find us', fromBrain: true },
  },
];

export const STARTER_TEMPLATES: readonly SectionTemplate[] = Object.freeze(
  starters.map(({ id, name, content }) => {
    const parsed = sectionContentSchema.parse(content);
    return {
      id,
      name,
      source: 'starter' as const,
      type: parsed.type,
      content: parsed,
      createdAt: CREATED_AT,
    };
  }),
);

export const starterTemplate = (id: string) => STARTER_TEMPLATES.find((t) => t.id === id) ?? null;
