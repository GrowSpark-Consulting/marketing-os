/**
 * Zip-bomb guard for Office files (DOCX brochures on day 9, XLSX imports on day 12). Walks the zip's
 * central directory and inflates every entry with a size cap, so a file whose entries expand far beyond
 * their declared size, or beyond our limits, is refused before any parser reads it.
 *
 * Refused: no end-of-central-directory, Zip64, too many entries, an entry or the total over the limit,
 * an encrypted entry, an unsupported compression method, an entry that does not inflate to exactly its
 * declared size, a truncated file.
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  maxEntries: number;
  /** Largest uncompressed entry. */
  maxEntryBytes: number;
  /** Largest uncompressed total. */
  maxTotalBytes: number;
}

export class ZipCheckError extends Error {
  override readonly name = 'ZipCheckError';
}

/** Checks the zip and returns its entry names. Throws ZipCheckError. */
export function checkZip(bytes: Uint8Array, limits: ZipLimits): Set<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22) throw new ZipCheckError('Too short');
  // End of central directory: 22 bytes plus a comment of up to 65,535 bytes, at the end.
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd === -1) throw new ZipCheckError('No end of central directory');
  const entries = view.getUint16(eocd + 10, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || directoryOffset === 0xffffffff) throw new ZipCheckError('Zip64');
  if (entries > limits.maxEntries) throw new ZipCheckError('Too many entries');

  const names = new Set<string>();
  let at = directoryOffset;
  let total = 0;
  for (let index = 0; index < entries; index++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      throw new ZipCheckError('Bad central directory');
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if ((flags & 0x1) !== 0) throw new ZipCheckError('Encrypted entry');
    if (size > limits.maxEntryBytes) throw new ZipCheckError('Entry too large');
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipCheckError('Too large in total');
    names.add(name);

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new ZipCheckError('Bad local header');
    }
    const dataStart =
      localOffset +
      30 +
      view.getUint16(localOffset + 26, true) +
      view.getUint16(localOffset + 28, true);
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    if (data.length !== compressedSize) throw new ZipCheckError('Truncated entry');
    let actual: number;
    if (method === 0) {
      actual = data.length;
    } else if (method === 8) {
      try {
        // One byte over the declared size is enough to know the entry lies about it.
        actual = inflateRawSync(data, { maxOutputLength: size + 1 }).length;
      } catch {
        throw new ZipCheckError('Entry does not inflate to its declared size');
      }
    } else {
      throw new ZipCheckError('Unsupported compression');
    }
    if (actual !== size) throw new ZipCheckError('Entry size differs from the declared size');
  }
  return names;
}

/**
 * One entry's bytes, or null when absent. Call only after checkZip passed (sizes are trusted then).
 */
export function readZipEntry(bytes: Uint8Array, wanted: string): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd === -1) return null;
  const entries = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  for (let index = 0; index < entries; index++) {
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (name !== wanted) continue;
    const dataStart =
      localOffset +
      30 +
      view.getUint16(localOffset + 26, true) +
      view.getUint16(localOffset + 28, true);
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    return method === 0
      ? data
      : new Uint8Array(inflateRawSync(data, { maxOutputLength: size + 1 }));
  }
  return null;
}
