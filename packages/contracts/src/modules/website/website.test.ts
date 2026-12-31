import { describe, expect, it } from 'vitest';
import { hrefSchema, isSafeHref, richTextSchema } from './content.js';
import {
  addDomainRequestSchema,
  DOMAIN_CHECK_PATH,
  domainCheckBody,
  domainNotReadyReason,
  domainRewriteRules,
  normaliseHostName,
} from './domains.js';
import { createFormRequestSchema, publicFormSubmitRequestSchema } from './forms.js';
import { createPageRequestSchema, pagePathProblem, pagePathSchema } from './pages.js';
import { publishSiteRequestSchema } from './publishing.js';
import {
  SECTION_TYPES,
  SECTION_VERSIONS,
  sectionContentSchema,
  sectionMediaIds,
  type SectionType,
} from './sections.js';
import {
  ga4IdSchema,
  metaPixelIdSchema,
  siteSlugSchema,
  updateSiteRequestSchema,
} from './sites.js';
import { siteSnapshotSchema } from './snapshot.js';

const uuid = '0193b8a0-0000-7000-8000-000000000001';
const uuid2 = '0193b8a0-0000-7000-8000-000000000002';
const paragraph = (text: string) => ({ type: 'paragraph', children: [{ type: 'text', text }] });

/** One valid section of every type, as the editor or the AI would send it. */
const oneOfEach: Record<SectionType, Record<string, unknown>> = {
  hero: {
    type: 'hero',
    version: 1,
    heading: 'Gentle dental care in Anna Nagar',
    image: { mediaId: uuid },
    primaryButton: { label: 'Book a visit', href: '/contact' },
  },
  text: { type: 'text', version: 1, body: [paragraph('We have cared for families since 2009.')] },
  features: {
    type: 'features',
    version: 1,
    items: [{ icon: 'shield', title: 'Painless', text: 'Modern anaesthesia.' }],
  },
  services: {
    type: 'services',
    version: 1,
    items: [{ title: 'Root canal', price: 'From ₹4,500', image: { mediaId: uuid2 } }],
  },
  testimonials: {
    type: 'testimonials',
    version: 1,
    items: [{ quote: 'Best clinic in town.', name: 'Asha R.', rating: 5 }],
  },
  pricing: {
    type: 'pricing',
    version: 1,
    items: [{ name: 'Check-up', price: '₹999', features: ['X-ray', 'Cleaning'] }],
  },
  faq: {
    type: 'faq',
    version: 1,
    items: [{ question: 'Do you open on Sundays?', answer: [paragraph('Yes, 10 to 2.')] }],
  },
  gallery: { type: 'gallery', version: 1, images: [{ image: { mediaId: uuid } }] },
  contact_form: { type: 'contact_form', version: 1, formId: uuid },
  cta: {
    type: 'cta',
    version: 1,
    heading: 'Ready for a brighter smile?',
    button: { label: 'Call us', href: 'tel:+919840012345' },
  },
  map: { type: 'map', version: 1, address: '12 2nd Avenue, Anna Nagar, Chennai' },
  contact_details: { type: 'contact_details', version: 1 },
};

describe('the section library', () => {
  it('has one valid example and one version per type', () => {
    expect(Object.keys(oneOfEach).sort()).toEqual([...SECTION_TYPES].sort());
    expect(Object.keys(SECTION_VERSIONS).sort()).toEqual([...SECTION_TYPES].sort());
    for (const [type, content] of Object.entries(oneOfEach)) {
      expect(sectionContentSchema.safeParse(content).success, type).toBe(true);
    }
  });

  it('fills the defaults on the server', () => {
    const hero = sectionContentSchema.parse({ type: 'hero', version: 1, heading: 'Hi' });
    expect(hero).toMatchObject({ layout: 'centered', image: null, primaryButton: null });
  });

  it('refuses unknown types, unknown versions and unknown fields', () => {
    expect(
      sectionContentSchema.safeParse({ type: 'html', version: 1, html: '<b>x</b>' }).success,
    ).toBe(false);
    expect(sectionContentSchema.safeParse({ ...oneOfEach.cta, version: 2 }).success).toBe(false);
    expect(sectionContentSchema.safeParse({ ...oneOfEach.hero, customCss: 'body{}' }).success).toBe(
      false,
    );
    expect(sectionContentSchema.safeParse({ ...oneOfEach.hero, layout: 'free' }).success).toBe(
      false,
    );
  });

  it('takes pictures as media IDs only', () => {
    const byAddress = { ...oneOfEach.hero, image: { url: 'https://evil.example/x.png' } };
    expect(sectionContentSchema.safeParse(byAddress).success).toBe(false);
    expect(
      sectionContentSchema.safeParse({ ...oneOfEach.hero, image: { mediaId: 'x' } }).success,
    ).toBe(false);
  });

  it('lists the media a section uses', () => {
    expect(sectionMediaIds(sectionContentSchema.parse(oneOfEach.hero))).toEqual([uuid]);
    expect(sectionMediaIds(sectionContentSchema.parse(oneOfEach.services))).toEqual([uuid2]);
    expect(sectionMediaIds(sectionContentSchema.parse(oneOfEach.cta))).toEqual([]);
  });

  it('has no map embed code', () => {
    const embed = { ...oneOfEach.map, embed: '<iframe src="https://maps.example">' };
    expect(sectionContentSchema.safeParse(embed).success).toBe(false);
  });
});

describe('links', () => {
  it.each([
    'https://example.com/page',
    'http://example.com',
    'mailto:hello@example.com',
    'tel:+919840012345',
    '/',
    '/services/root-canal',
    '/offers/diwali?utm_source=meta#form',
  ])('allows %s', (href) => {
    expect(isSafeHref(href)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'java\tscript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox',
    'file:///etc/passwd',
    '//evil.example/x',
    '/\\evil.example',
    'https://bank.example@evil.example/',
    'example.com',
    '',
  ])('refuses %j', (href) => {
    expect(isSafeHref(href)).toBe(false);
  });

  it('trims before checking', () => {
    expect(hrefSchema.parse('  https://example.com  ')).toBe('https://example.com');
  });
});

describe('rich text', () => {
  it('allows paragraphs, headings, lists, bold, italic and links', () => {
    const text = [
      { type: 'heading', level: 2, children: [{ type: 'text', text: 'Why us' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'We are ', bold: true },
          {
            type: 'link',
            href: '/about',
            children: [{ type: 'text', text: 'family run', italic: true }],
          },
        ],
      },
      { type: 'list', ordered: false, items: [[{ type: 'text', text: 'Open Sundays' }]] },
    ];
    expect(richTextSchema.safeParse(text).success).toBe(true);
  });

  it('has no HTML node and no unsafe link', () => {
    expect(richTextSchema.safeParse([{ type: 'html', value: '<script>x</script>' }]).success).toBe(
      false,
    );
    const badLink = [
      {
        type: 'paragraph',
        children: [{ type: 'link', href: 'javascript:x', children: [{ type: 'text', text: 'x' }] }],
      },
    ];
    expect(richTextSchema.safeParse(badLink).success).toBe(false);
    const nested = [
      {
        type: 'paragraph',
        children: [
          { type: 'link', href: '/a', children: [{ type: 'link', href: '/b', children: [] }] },
        ],
      },
    ];
    expect(richTextSchema.safeParse(nested).success).toBe(false);
    expect(richTextSchema.safeParse([{ type: 'heading', level: 1, children: [] }]).success).toBe(
      false,
    );
  });

  it('refuses control characters', () => {
    expect(richTextSchema.safeParse([paragraph('a\u0000b')]).success).toBe(false);
  });
});

describe('page paths', () => {
  it.each(['/', '/about', '/services/root-canal', '/a/b/c'])('takes %s', (path) => {
    expect(pagePathSchema.safeParse(path).success).toBe(true);
  });
  it.each(['about', '/About', '/about/', '/%62log', '/a/b/c/d', '/a.b', '//x', '/a--b'])(
    'refuses %s',
    (path) => {
      expect(pagePathSchema.safeParse(path).success).toBe(false);
    },
  );

  it('keeps reserved paths for the site itself and offers for landing pages', () => {
    expect(pagePathProblem('/blog', 'page')).not.toBeNull();
    expect(pagePathProblem('/blog/hello', 'page')).not.toBeNull();
    expect(pagePathProblem('/offers/diwali', 'page')).not.toBeNull();
    expect(pagePathProblem('/blogger', 'page')).toBeNull();
    expect(pagePathProblem('/offers/diwali', 'landing')).toBeNull();
    expect(pagePathProblem('/diwali', 'campaign')).not.toBeNull();
    expect(pagePathProblem('/offers', 'landing')).not.toBeNull();
  });

  it('checks the path in the create request', () => {
    const base = { draftVersion: 3, title: 'Diwali offer' };
    expect(
      createPageRequestSchema.safeParse({ ...base, path: '/offers/diwali', kind: 'landing' })
        .success,
    ).toBe(true);
    expect(createPageRequestSchema.safeParse({ ...base, path: '/blog' }).success).toBe(false);
  });
});

describe('site settings', () => {
  it('takes tracking IDs and slugs that cannot carry code', () => {
    expect(metaPixelIdSchema.safeParse('123456789012345').success).toBe(true);
    expect(metaPixelIdSchema.safeParse("1');alert(1)//").success).toBe(false);
    expect(ga4IdSchema.safeParse('G-AB12CD34EF').success).toBe(true);
    expect(ga4IdSchema.safeParse('G-AB12"><script>').success).toBe(false);
    expect(siteSlugSchema.safeParse('sunrise-dental').success).toBe(true);
    expect(siteSlugSchema.safeParse('Sunrise').success).toBe(false);
    expect(siteSlugSchema.safeParse('-x-').success).toBe(false);
  });

  it('needs the draft version and a change', () => {
    expect(updateSiteRequestSchema.safeParse({ draftVersion: 2 }).success).toBe(false);
    expect(updateSiteRequestSchema.safeParse({ name: 'x' }).success).toBe(false);
    expect(updateSiteRequestSchema.safeParse({ draftVersion: 2, name: 'Sunrise' }).success).toBe(
      true,
    );
  });

  it('passes the go-live confirmation on in a publish', () => {
    expect(
      publishSiteRequestSchema.safeParse({ draftVersion: 4, confirm: true, summaryVersion: 'abc' })
        .success,
    ).toBe(true);
    expect(publishSiteRequestSchema.safeParse({ draftVersion: 4, confirm: false }).success).toBe(
      false,
    );
  });
});

describe('domains', () => {
  it.each([
    ['ABC.com', 'abc.com'],
    ['www.abc.com.', 'www.abc.com'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ])('keeps %s as %s', (typed, stored) => {
    expect(normaliseHostName(typed)).toBe(stored);
  });

  it.each([
    'https://abc.com',
    'abc.com/blog',
    'abc.com:8080',
    'user@abc.com',
    '127.0.0.1',
    '[::1]',
    'localhost',
    'printer.local',
    'db.internal',
    'abc',
    '',
  ])('refuses %j', (typed) => {
    expect(normaliseHostName(typed)).toBeNull();
  });

  it('needs the origin for mode 2 only', () => {
    expect(addDomainRequestSchema.safeParse({ domain: 'abc.com', mode: 'full_site' }).success).toBe(
      true,
    );
    expect(
      addDomainRequestSchema.safeParse({ domain: 'abc.com', mode: 'folder_proxy' }).success,
    ).toBe(false);
    expect(
      addDomainRequestSchema.safeParse({
        domain: 'abc.com',
        mode: 'folder_proxy',
        originHost: 'origin.abc.com',
      }).success,
    ).toBe(true);
    expect(
      addDomainRequestSchema.safeParse({
        domain: 'abc.com',
        mode: 'folder_proxy',
        originHost: '10.0.0.5',
      }).success,
    ).toBe(false);
  });
});

describe('forms', () => {
  const form = {
    name: 'Book a check-up',
    fields: [
      { id: 'name', label: 'Your name', type: 'text', required: true, contactField: 'name' },
      { id: 'phone', label: 'Phone', type: 'phone', required: true, contactField: 'phone' },
    ],
    consentChannels: ['whatsapp'],
    successMessage: 'Thank you, we will call you today.',
  };

  it('takes a form that can make a contact', () => {
    expect(createFormRequestSchema.safeParse(form).success).toBe(true);
    const noPhone = { ...form, fields: [form.fields[0]] };
    expect(createFormRequestSchema.safeParse(noPhone).success).toBe(false);
  });

  it('never takes consent wording from the builder', () => {
    expect(
      createFormRequestSchema.safeParse({
        ...form,
        consents: [{ channel: 'whatsapp', wording: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('takes nothing from the visitor that decides the business, site or wording', () => {
    const body = {
      submissionId: uuid,
      startToken: 't',
      pageUrl: 'https://abc.com/offers/check-up?utm_source=meta',
      answers: { name: 'Asha', phone: '98400 12345' },
      consents: ['whatsapp'],
      honeypot: '',
    };
    expect(publicFormSubmitRequestSchema.safeParse(body).success).toBe(true);
    expect(publicFormSubmitRequestSchema.safeParse({ ...body, businessId: uuid }).success).toBe(
      false,
    );
    expect(publicFormSubmitRequestSchema.safeParse({ ...body, siteId: uuid }).success).toBe(false);
    expect(
      publicFormSubmitRequestSchema.safeParse({
        ...body,
        consents: [{ channel: 'whatsapp', wording: 'x' }],
      }).success,
    ).toBe(false);
    expect(
      publicFormSubmitRequestSchema.safeParse({ ...body, answers: { 'Bad Key': 'x' } }).success,
    ).toBe(false);
  });
});

describe('the published snapshot', () => {
  const snapshot = {
    schemaVersion: 1,
    siteId: uuid,
    versionNumber: 2,
    publishedAt: '2026-12-31T10:00:00.000Z',
    apiOrigin: 'https://api.example.com',
    site: {
      name: 'Sunrise Dental',
      language: 'en-IN',
      theme: { primaryColor: '#0f766e', accentColor: '#f59e0b', font: 'inter', logo: null },
      tracking: { metaPixelId: null, ga4Id: 'G-AB12CD34EF' },
      whatsappNumber: '+919840012345',
    },
    business: {
      name: 'Sunrise Dental',
      phone: null,
      email: null,
      address: null,
      hours: null,
      city: 'Chennai',
    },
    menu: [{ title: 'Home', path: '/' }],
    pages: [
      {
        path: '/',
        title: 'Home',
        kind: 'page',
        seo: { title: '', description: '', noIndex: false, shareImage: null },
        whatsappMessage: 'Hi, I would like to book a visit.',
        sections: [
          {
            id: uuid2,
            content: {
              type: 'hero',
              version: 1,
              heading: 'Welcome',
              image: { src: 'https://media.example.com/a.jpg', width: 1200, height: 800, alt: '' },
            },
          },
        ],
      },
    ],
    forms: [],
  };

  it('holds resolved pictures and nothing else', () => {
    expect(siteSnapshotSchema.safeParse(snapshot).success).toBe(true);
    const hero = snapshot.pages[0]?.sections[0];
    const withDraftPicture = {
      ...snapshot,
      pages: [
        {
          ...snapshot.pages[0],
          sections: [{ ...hero, content: { ...hero?.content, image: { mediaId: uuid } } }],
        },
      ],
    };
    expect(siteSnapshotSchema.safeParse(withDraftPicture).success).toBe(false);
    expect(siteSnapshotSchema.safeParse({ ...snapshot, businessId: uuid }).success).toBe(false);
    const withHidden = {
      ...snapshot,
      pages: [{ ...snapshot.pages[0], sections: [{ ...hero, hidden: true }] }],
    };
    expect(siteSnapshotSchema.safeParse(withHidden).success).toBe(false);
  });
});

describe('domains (day 26)', () => {
  it('says what is missing before a domain can go live', () => {
    const base = {
      mode: 'full_site' as const,
      verification: 'verified' as const,
      ssl: 'issued' as const,
    };
    expect(domainNotReadyReason(base)).toBeNull();
    expect(domainNotReadyReason({ ...base, ssl: 'pending' })).toMatch(/certificate/);
    expect(domainNotReadyReason({ ...base, verification: 'pending' })).toMatch(/DNS records/);
    expect(
      domainNotReadyReason({ ...base, mode: 'folder_rewrite', verification: 'pending' }),
    ).toMatch(/rewrite rule/);
    expect(domainNotReadyReason({ ...base, mode: 'folder_proxy', verification: 'failed' })).toMatch(
      /not a public address/,
    );
  });

  it('writes rewrite rules only for a plain host name', () => {
    const rules = domainRewriteRules('fwd--0123456789abcdef.sites.example.com');
    expect(rules.map((r) => r.target)).toEqual([
      'nginx',
      'apache',
      'vercel',
      'netlify',
      'wordpress',
    ]);
    expect(
      rules.every(
        (r) =>
          r.text.includes('https://fwd--0123456789abcdef.sites.example.com/') ||
          r.text.includes('https://fwd--0123456789abcdef.sites.example.com;'),
      ),
    ).toBe(true);
    expect(JSON.parse(rules[2]?.text ?? '')).toHaveProperty('rewrites');
    for (const bad of ['evil.com;\nlocation /', 'a b.com', 'x.com/../', '', 'x..com']) {
      expect(domainRewriteRules(bad)).toEqual([]);
    }
  });

  it('answers the check page with the host', () => {
    expect(DOMAIN_CHECK_PATH).toBe('/offers/.well-known/marketing-os-check');
    expect(domainCheckBody('abc.com')).toBe('marketing-os-check abc.com');
  });
});
