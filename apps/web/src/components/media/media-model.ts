/**
 * Media library view model (Week 2, day 12). UI types; the page maps the contract
 * (packages/contracts/src/modules/media) to them.
 */

import { MEDIA_LIMITS as CONTRACT_LIMITS } from '@marketing-os/contracts';

export type MediaKind = 'image' | 'video';

/**
 * processing: uploaded, the worker is checking the real file type and making thumbnails.
 * failed: the worker refused the file (wrong real type, unreadable), with a reason.
 */
export type MediaStatus = 'processing' | 'ready' | 'failed';

export type MediaAsset = {
  id: string;
  kind: MediaKind;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  status: MediaStatus;
  /** Why the worker refused the file, in plain words (failed only). */
  failureReason: string | null;
  /** Small preview; null until the worker has made it. */
  thumbnailUrl: string | null;
  /** The full file at its public address; null until ready. */
  url: string | null;
  altText: string;
  tags: readonly string[];
  folderId: string | null;
  /** ISO 8601 from the server. */
  createdAt: string;
};

export type MediaFolder = { id: string; name: string };

/** An accepted file type with its own size limit (images 10 MB, MP4 200 MB in the plan). */
export type MediaFormat = {
  label: string;
  extension: string;
  mimeType: string;
  kind: MediaKind;
  maxBytes: number;
};

/** The one kind of video the library takes; ads use the same (AD_STEP_LIMITS.video). */
export const MP4_FORMAT: MediaFormat = {
  label: 'MP4',
  extension: '.mp4',
  mimeType: 'video/mp4',
  kind: 'video',
  maxBytes: CONTRACT_LIMITS.videoMaxBytes,
};

export type MediaFilters = {
  /** null: every folder. */
  folderId: string | null;
  kind: MediaKind | 'all';
  /** null: any tag. */
  tag: string | null;
};

export const ALL_MEDIA: MediaFilters = { folderId: null, kind: 'all', tag: null };

/** Limits for the edit form, from the contract. */
export const MEDIA_LIMITS = {
  altText: CONTRACT_LIMITS.altTextMaxLength,
  tags: CONTRACT_LIMITS.tagsMaxCount,
  tagLength: CONTRACT_LIMITS.tagMaxLength,
  folderName: CONTRACT_LIMITS.folderNameMaxLength,
} as const;

export type FileCheck = { ok: true; format: MediaFormat } | { ok: false; message: string };

/**
 * Quick check before uploading, for instant feedback. The worker checks the real type from the
 * file's first bytes, so a renamed file is still refused there.
 */
export function checkMediaFile(
  file: File,
  formats: readonly MediaFormat[],
  formatSize: (bytes: number) => string,
): FileCheck {
  const name = file.name.toLowerCase();
  const format = formats.find(
    (item) =>
      name.endsWith(item.extension.toLowerCase()) &&
      (file.type === '' || file.type === item.mimeType),
  );
  if (!format) {
    const labels = [...new Set(formats.map((item) => item.label))].join(', ');
    return { ok: false, message: `${file.name} is not a supported file. Use ${labels}.` };
  }
  if (file.size > format.maxBytes) {
    return {
      ok: false,
      message: `${file.name} is too large. ${format.label} files can be up to ${formatSize(format.maxBytes)}.`,
    };
  }
  return { ok: true, format };
}

/** "summer, offer , Summer" → ["summer", "offer"]: trimmed, empty and repeated (any case) dropped. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of text.split(',')) {
    const tag = raw.trim();
    const key = tag.toLowerCase();
    if (tag === '' || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

export type MediaEdit = { altText: string; tags: string[]; folderId: string | null };

export type MediaEditErrors = Partial<Record<'altText' | 'tags', string>>;

export function validateMediaEdit(edit: MediaEdit): MediaEditErrors {
  const errors: MediaEditErrors = {};
  if (edit.altText.trim().length > MEDIA_LIMITS.altText) {
    errors.altText = `Keep it under ${String(MEDIA_LIMITS.altText)} characters.`;
  }
  if (edit.tags.length > MEDIA_LIMITS.tags) {
    errors.tags = `Use at most ${String(MEDIA_LIMITS.tags)} tags.`;
  } else if (edit.tags.some((tag) => tag.length > MEDIA_LIMITS.tagLength)) {
    errors.tags = `Keep each tag under ${String(MEDIA_LIMITS.tagLength)} characters.`;
  }
  return errors;
}

export function hasActiveFilter(filters: MediaFilters): boolean {
  return filters.folderId !== null || filters.kind !== 'all' || filters.tag !== null;
}
