/**
 * Brochure text (Week 2 plan day 9; D20): the uploaded file → plain text, without AI.
 *
 * The real type comes from the file's first bytes and must match the declared type (the declared
 * type and the file name are never trusted alone):
 * - PDF (`%PDF-`): text per page with unpdf (its bundled pdf.js build has no eval and no
 *   `new Function`, so a PDF cannot run code; checked on day 9).
 *   A password → `password_protected`; no text (a scan) → `no_text`.
 * - DOCX (zip `PK\x03\x04` holding word/document.xml): checked against zip bombs first (entry
 *   count, every entry really inflated with a size cap, total size), then mammoth's raw text.
 *   An encrypted Office file is an OLE container (`D0 CF 11 E0`) → `password_protected`.
 * - Text: strict UTF-8 without NUL bytes.
 * Anything else, or a mismatch with the declared type → `wrong_type`.
 *
 * The stored text is capped (MAX_TEXT_CHARS); the AI reads at most DRAFT_INPUT_MAX_CHARS of it.
 */
import { checkZip, ZipCheckError } from '../zip-check.js';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';

export type BrochureReadFailure = 'wrong_type' | 'no_text' | 'password_protected';

export interface BrochurePage {
  title: string | null;
  text: string;
}

export type BrochureText =
  { ok: true; pages: BrochurePage[] } | { ok: false; reason: BrochureReadFailure };

export const BROCHURE_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain',
} as const;

/** Text kept per brochure (all pages together) and per stored row. */
export const MAX_TEXT_CHARS = 200_000;
const MAX_ROW_CHARS = 20_000;
/** Fewer letters or digits than this is "no text" (a scanned PDF has none, or a page number). */
const MIN_TEXT_CHARS = 10;

/** Zip-bomb limits for a DOCX (the upload itself is at most 10 MB). */
export const DOCX_LIMITS = Object.freeze({
  maxEntries: 1_000,
  maxEntryBytes: 30 * 1024 * 1024,
  maxTotalBytes: 60 * 1024 * 1024,
});

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // PK\3\4
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  return magic.every((byte, index) => bytes[index] === byte);
}

class NotDocx extends Error {}

/** Normalises extracted text: no control characters, single spaces, at most two line breaks. */
function clean(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      .replace(/[^\S\n]+/g, ' ')
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

function meaningfulChars(text: string): number {
  return text.replace(/[^\p{L}\p{N}]/gu, '').length;
}

/** Cleans, caps and splits into rows; `no_text` when nothing readable is left. */
function toPages(raw: readonly { title: string | null; text: string }[]): BrochureText {
  const pages: BrochurePage[] = [];
  let total = 0;
  for (const page of raw) {
    let text = clean(page.text);
    if (text === '' || total >= MAX_TEXT_CHARS) continue;
    text = text.slice(0, MAX_TEXT_CHARS - total);
    total += text.length;
    for (let start = 0, part = 0; start < text.length; start += MAX_ROW_CHARS, part++) {
      const title = page.title === null || part === 0 ? page.title : `${page.title} (cont.)`;
      pages.push({ title, text: text.slice(start, start + MAX_ROW_CHARS) });
    }
  }
  const letters = pages.reduce((sum, page) => sum + meaningfulChars(page.text), 0);
  return letters < MIN_TEXT_CHARS ? { ok: false, reason: 'no_text' } : { ok: true, pages };
}

async function readPdf(bytes: Uint8Array): Promise<BrochureText> {
  let document;
  try {
    // A copy: pdf.js may take over (detach) the buffer it is given.
    document = await getDocumentProxy(bytes.slice());
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') {
      return { ok: false, reason: 'password_protected' };
    }
    if (error instanceof Error && error.name === 'InvalidPDFException') {
      return { ok: false, reason: 'wrong_type' };
    }
    throw error;
  }
  try {
    const { text } = await extractText(document, { mergePages: false });
    return toPages(
      text.map((pageText, index) => ({ title: `Page ${String(index + 1)}`, text: pageText })),
    );
  } finally {
    await document.loadingTask.destroy();
  }
}

/**
 * The zip-bomb guard (../zip-check.ts) with the DOCX limits, plus word/document.xml must exist.
 * Throws NotDocx when the zip is malformed, too large, or has no word/document.xml.
 */
export function checkDocxZip(bytes: Uint8Array): void {
  let names: Set<string>;
  try {
    names = checkZip(bytes, DOCX_LIMITS);
  } catch (error) {
    if (error instanceof ZipCheckError) throw new NotDocx(error.message);
    throw error;
  }
  if (!names.has('word/document.xml')) throw new NotDocx('No word/document.xml');
}

async function readDocx(bytes: Uint8Array): Promise<BrochureText> {
  try {
    checkDocxZip(bytes);
  } catch (error) {
    if (error instanceof NotDocx || error instanceof RangeError) {
      return { ok: false, reason: 'wrong_type' };
    }
    throw error;
  }
  const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return toPages([{ title: null, text: result.value }]);
}

function readPlainText(bytes: Uint8Array): BrochureText {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return { ok: false, reason: 'wrong_type' };
  }
  if (text.includes('\u0000')) return { ok: false, reason: 'wrong_type' };
  return toPages([{ title: null, text }]);
}

/** The file's text, or why it cannot be read. Unexpected errors are thrown (the job retries). */
export async function readBrochureText(
  bytes: Uint8Array,
  declaredType: string,
): Promise<BrochureText> {
  const isPdf = startsWith(bytes, PDF_MAGIC);
  const isZip = startsWith(bytes, ZIP_MAGIC);
  switch (declaredType) {
    case BROCHURE_TYPES.pdf:
      return isPdf ? readPdf(bytes) : { ok: false, reason: 'wrong_type' };
    case BROCHURE_TYPES.docx:
      if (startsWith(bytes, OLE_MAGIC)) return { ok: false, reason: 'password_protected' };
      return isZip ? readDocx(bytes) : { ok: false, reason: 'wrong_type' };
    case BROCHURE_TYPES.text:
      // A PDF or zip renamed to .txt is not text, even when it happens to decode.
      if (isPdf || isZip || startsWith(bytes, OLE_MAGIC))
        return { ok: false, reason: 'wrong_type' };
      return readPlainText(bytes);
    default:
      return { ok: false, reason: 'wrong_type' };
  }
}
