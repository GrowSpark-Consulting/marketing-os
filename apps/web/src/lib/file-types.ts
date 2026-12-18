/**
 * The contract's accepted file types (FileTypeRule lists in shared/storage.ts) for the upload
 * screens: what to offer in the picker, the size limit, and which content type to declare.
 */
import type { FileTypeRule } from '@marketing-os/contracts';

export type UploadFormat = { label: string; extension: string; mimeType: string };

/** One picker format per extension and content type, labelled by the extension ("PDF"). */
export function uploadFormats(rules: readonly FileTypeRule[]): UploadFormat[] {
  return rules.flatMap((rule) =>
    rule.extensions.map((extension) => ({
      label: extension.replace(/^\./, '').toUpperCase(),
      extension,
      mimeType: rule.contentType,
    })),
  );
}

/** The largest size any rule allows (each rule's own limit is checked again by the API). */
export function largestAllowed(rules: readonly FileTypeRule[]): number {
  return Math.max(0, ...rules.map((rule) => rule.maxBytes));
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot).toLowerCase();
}

/**
 * The content type to declare for `file`: the browser's own type when a rule accepts it with this
 * extension, else the first rule's type for the extension (browsers often leave `type` empty).
 * Null when no rule accepts the file.
 */
export function declaredContentType(
  file: { name: string; type: string },
  rules: readonly FileTypeRule[],
): string | null {
  const extension = extensionOf(file.name);
  const matching = rules.filter((rule) => rule.extensions.includes(extension));
  return (
    matching.find((rule) => rule.contentType === file.type)?.contentType ??
    matching[0]?.contentType ??
    null
  );
}

/** The rule that applies to `file` once its type is declared (its own size limit). */
export function ruleFor(
  file: { name: string; type: string },
  rules: readonly FileTypeRule[],
): FileTypeRule | undefined {
  const type = declaredContentType(file, rules);
  return rules.find(
    (rule) => rule.contentType === type && rule.extensions.includes(extensionOf(file.name)),
  );
}
