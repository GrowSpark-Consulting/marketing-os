/**
 * Builds a site's snapshot from its draft (Week 4 plan day 24; contracts modules/website/snapshot.ts; review P5): only
 * what a visitor may see. Hidden pages and sections are left out, pictures become their public addresses, forms carry the
 * consent wording of this version, and the business details are the Brain's at publish time. The result is checked with
 * `siteSnapshotSchema` before anything is stored.
 */
import { fieldText } from '@marketing-os/ai';
import {
  BRAIN_FIELDS,
  formConsentText,
  formFieldSchema,
  sectionSchema,
  siteSnapshotSchema,
  type ConsentChannel,
  type PublishedForm,
  type SiteSnapshot,
} from '@marketing-os/contracts';
import { getContext, readStoredBrainFields } from '@marketing-os/core';
import type { Storage, StorageKey } from '@marketing-os/storage';

/** A publish that cannot be done as asked: the sentence is shown to the person. */
export class PublishRefusedError extends Error {
  override readonly name = 'PublishRefusedError';
}

type Json = unknown;
const isRecord = (value: Json): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isDraftImage = (value: Json): value is { mediaId: string; alt?: string } =>
  isRecord(value) &&
  typeof value.mediaId === 'string' &&
  Object.keys(value).every((k) => k === 'mediaId' || k === 'alt');

function mediaIdsIn(value: Json, into: Set<string>): Set<string> {
  if (isDraftImage(value)) into.add(value.mediaId);
  else if (Array.isArray(value)) for (const item of value) mediaIdsIn(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) mediaIdsIn(item, into);
  return into;
}

type PublishedPicture = { src: string; width: number; height: number; alt: string };

function withPictures(value: Json, pictures: Map<string, PublishedPicture>): Json {
  if (isDraftImage(value)) {
    const picture = pictures.get(value.mediaId);
    if (picture === undefined) throw new PublishRefusedError('A picture on the site is missing.');
    return { ...picture, alt: value.alt ?? picture.alt };
  }
  if (Array.isArray(value)) return value.map((item) => withPictures(item, pictures));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, withPictures(v, pictures)]),
    );
  }
  return value;
}

const storedSections = sectionSchema.array();

const textOf = (key: string, value: unknown): string | null => {
  const definition = BRAIN_FIELDS.find((field) => field.key === key);
  if (definition === undefined || value === undefined || value === null) return null;
  const text = fieldText(definition, value).trim();
  return text === '' ? null : text;
};

export interface BuiltSnapshot {
  snapshot: SiteSnapshot;
  forms: PublishedForm[];
}

/** The snapshot of the draft of `siteId` as version `versionNumber`. */
export async function buildDraftSnapshot(input: {
  siteId: string;
  versionNumber: number;
  publishedAt: Date;
  apiOrigin: string;
  storage: Pick<Storage, 'publicUrl'>;
}): Promise<BuiltSnapshot> {
  const db = getContext().db;
  const [site, pages, business, brain] = await Promise.all([
    db.site.findFirst({ where: { id: input.siteId, deletedAt: null } }),
    db.sitePage.findMany({
      where: { siteId: input.siteId, hidden: false },
      orderBy: { path: 'asc' },
    }),
    db.business.findFirst({ select: { name: true, locale: true } }),
    db.businessBrain.findFirst({ select: { fields: true } }),
  ]);
  if (site === null || business === null) throw new PublishRefusedError('The website was deleted.');
  if (pages.length === 0)
    throw new PublishRefusedError('Show at least one page before you publish.');

  const sectionsOf = (pageSections: unknown) =>
    storedSections.parse(pageSections).filter((section) => !section.hidden);

  // Pictures: every one the visible pages, the logo and the link previews use, ready in this business's library.
  const draftTheme = site.theme as Json;
  const ids = mediaIdsIn(draftTheme, new Set());
  for (const page of pages) {
    mediaIdsIn(sectionsOf(page.sections), ids);
    mediaIdsIn(page.seo, ids);
  }
  const media = await db.mediaAsset.findMany({
    where: { id: { in: [...ids] }, status: 'ready', kind: 'image', deletedAt: null },
    select: { id: true, storageKey: true, width: true, height: true, altText: true },
  });
  if (media.length !== ids.size) {
    throw new PublishRefusedError(
      'A picture on the site was deleted from the Media Library. Change it, then publish again.',
    );
  }
  const pictures = new Map(
    media.map((m) => [
      m.id,
      {
        src: input.storage.publicUrl(m.storageKey as StorageKey),
        width: m.width ?? 1,
        height: m.height ?? 1,
        alt: m.altText,
      },
    ]),
  );

  // Forms of the contact form sections, with this version's consent wording.
  const formIds = new Set<string>();
  for (const page of pages) {
    for (const section of sectionsOf(page.sections)) {
      if (section.content.type === 'contact_form') {
        formIds.add(section.content.formId);
      }
    }
  }
  const formRows = await db.form.findMany({ where: { id: { in: [...formIds] }, deletedAt: null } });
  if (formRows.length !== formIds.size) {
    throw new PublishRefusedError(
      'A form on the site was deleted. Change that section, then publish again.',
    );
  }
  const forms: PublishedForm[] = formRows.map((form) => ({
    id: form.id,
    name: form.name,
    fields: formFieldSchema.array().parse(form.fields),
    consents: form.consentChannels.map((channel) => ({
      channel: channel as ConsentChannel,
      wording: formConsentText(channel as ConsentChannel, business.name),
    })),
    submitLabel: form.submitLabel,
    successMessage: form.successMessage,
    continueOnWhatsapp:
      form.continueWhatsappMessage === null ? null : { message: form.continueWhatsappMessage },
  }));

  const fields = readStoredBrainFields(brain?.fields);
  const value = (key: string) =>
    (fields as Record<string, { value: unknown } | undefined>)[key]?.value;
  const theme = withPictures(draftTheme, pictures) as SiteSnapshot['site']['theme'];
  const menu = pages
    .filter((page) => page.menuOrder !== null)
    .sort((a, b) => (a.menuOrder ?? 0) - (b.menuOrder ?? 0))
    .map((page) => ({ title: page.title, path: page.path }));

  const snapshot = siteSnapshotSchema.parse({
    schemaVersion: 1,
    siteId: site.id,
    versionNumber: input.versionNumber,
    publishedAt: input.publishedAt.toISOString(),
    apiOrigin: input.apiOrigin,
    site: {
      name: site.name,
      language: business.locale,
      theme,
      tracking: { metaPixelId: site.metaPixelId, ga4Id: site.ga4Id },
      whatsappNumber: site.whatsappNumber,
    },
    business: {
      name: business.name,
      phone: textOf('contact.phone', value('contact.phone')),
      email: textOf('contact.email', value('contact.email')),
      address: textOf('locations.address', value('locations.address')),
      hours: textOf('contact.openingHours', value('contact.openingHours')),
      city: textOf('locations.city', value('locations.city')),
    },
    menu,
    pages: pages.map((page) => ({
      path: page.path,
      title: page.title,
      kind: page.kind,
      seo: withPictures(page.seo, pictures),
      whatsappMessage: page.whatsappMessage ?? site.whatsappMessage,
      sections: sectionsOf(page.sections).map((section) => ({
        id: section.id,
        content: withPictures(section.content, pictures),
      })),
    })),
    forms,
  });
  return { snapshot, forms };
}
