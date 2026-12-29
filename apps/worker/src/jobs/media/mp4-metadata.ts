/**
 * Removes metadata from an MP4 before it becomes public (D22 "strip metadata"; V1 has no ffmpeg).
 *
 * Phones write the place a video was taken, the device and the author into metadata boxes: `udta` (e.g.
 * `©xyz`, the GPS position), `meta` and XMP in `uuid`. Each such box is turned into a `free` box of the
 * same size with a zeroed payload. Nothing moves, so the sample offsets stay valid and the picture and
 * sound are untouched.
 *
 * A video is too large to load, so this takes two steps: `findMp4Metadata` reads only the box headers, and
 * `clearBoxes` blanks the boxes in each piece as the file is copied.
 *
 * Not covered: positions recorded as their own data track by some action cameras (GPMF, CAMM). They sit
 * between the video samples, and removing them needs a remux.
 */

const CONTAINERS: ReadonlySet<string> = new Set(['moov', 'trak']);
const METADATA: ReadonlySet<string> = new Set(['udta', 'meta']);
const FREE = Buffer.from('free', 'latin1');

/** Headers are read this much at a time: small boxes lie close together. */
const WINDOW_BYTES = 64 * 1024;
/** Far above any real file (a few boxes, two levels): a made-up one must not fill the memory. */
const MOST_METADATA_BOXES = 10_000;
const MOST_LEVELS = 8;

/** Reads exactly `length` bytes from `start` on. */
export type ReadExactly = (start: number, length: number) => Promise<Uint8Array>;

/** Positions in the file: the box starts at `at`, its content runs from `from` to `to`. */
export interface MetadataBox {
  at: number;
  from: number;
  to: number;
}

class DamagedMp4 extends Error {}

/** The boxes to clear; null when the file is damaged or incomplete (nothing playable). */
export async function findMp4Metadata(
  read: ReadExactly,
  sizeBytes: number,
): Promise<MetadataBox[] | null> {
  const found: MetadataBox[] = [];
  const topLevel = new Set<string>();
  let window = Buffer.alloc(0);
  let windowAt = 0;

  /** The 16 bytes at `at`, fewer at the end of the file. */
  async function headerAt(at: number): Promise<Buffer> {
    const length = Math.min(16, sizeBytes - at);
    if (at < windowAt || at + length > windowAt + window.length) {
      window = Buffer.from(await read(at, Math.min(WINDOW_BYTES, sizeBytes - at)));
      windowAt = at;
    }
    return window.subarray(at - windowAt, at - windowAt + length);
  }

  async function walk(start: number, end: number, parent: string | null, level: number) {
    if (level > MOST_LEVELS) throw new DamagedMp4();
    let offset = start;
    while (offset < end) {
      if (end - offset < 8) throw new DamagedMp4();
      const bytes = await headerAt(offset);
      let size = bytes.readUInt32BE(0);
      let header = 8;
      const type = bytes.toString('latin1', 4, 8);
      if (size === 1) {
        if (end - offset < 16) throw new DamagedMp4();
        size = Number(bytes.readBigUInt64BE(8));
        header = 16;
      } else if (size === 0) {
        // "To the end of the file": only the last top-level box may say so.
        size = end - offset;
      }
      if (size < header || size > end - offset) throw new DamagedMp4();
      if (parent === null) topLevel.add(type);
      if (METADATA.has(type) || (type === 'uuid' && parent !== 'trak')) {
        if (found.length === MOST_METADATA_BOXES) throw new DamagedMp4();
        found.push({ at: offset, from: offset + header, to: offset + size });
      } else if (CONTAINERS.has(type)) {
        await walk(offset + header, offset + size, type, level + 1);
      }
      offset += size;
    }
  }

  try {
    await walk(0, sizeBytes, null, 1);
  } catch (error) {
    if (error instanceof DamagedMp4) return null;
    throw error;
  }
  return topLevel.has('moov') ? found : null;
}

/** Clears, in place, what `piece` holds of the boxes; `start` is where the piece begins in the file. */
export function clearBoxes(piece: Uint8Array, start: number, boxes: readonly MetadataBox[]): void {
  const end = start + piece.byteLength;
  for (const { at, from, to } of boxes) {
    if (to <= start || at >= end) continue;
    // The name may be cut in two by the end of a piece.
    FREE.forEach((letter, i) => {
      const position = at + 4 + i;
      if (position >= start && position < end) piece[position - start] = letter;
    });
    if (from < end) piece.fill(0, Math.max(from - start, 0), Math.min(to, end) - start);
  }
}
