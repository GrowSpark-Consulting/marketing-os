/**
 * Removes metadata from an MP4 before it becomes public (D22 "strip metadata"; V1 has no ffmpeg).
 *
 * Phones write the place a video was taken, the device and the author into metadata boxes: `udta` (e.g.
 * `©xyz`, the GPS position), `meta` and XMP in `uuid`. Each such box is turned into a `free` box of the
 * same size with a zeroed payload. Nothing moves, so the sample offsets stay valid and the picture and
 * sound are untouched.
 *
 * Not covered: positions recorded as their own data track by some action cameras (GPMF, CAMM). They sit
 * between the video samples, and removing them needs a remux.
 */

const CONTAINERS: ReadonlySet<string> = new Set(['moov', 'trak']);
const METADATA: ReadonlySet<string> = new Set(['udta', 'meta']);

class DamagedMp4 extends Error {}

/** Clears the metadata in place. False when the file is damaged or incomplete (nothing playable). */
export function clearMp4Metadata(file: Uint8Array): boolean {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const topLevel = new Set<string>();

  function walk(start: number, end: number, parent: string | null): void {
    let offset = start;
    while (offset < end) {
      if (end - offset < 8) throw new DamagedMp4();
      let size = bytes.readUInt32BE(offset);
      let header = 8;
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      if (size === 1) {
        if (end - offset < 16) throw new DamagedMp4();
        size = Number(bytes.readBigUInt64BE(offset + 8));
        header = 16;
      } else if (size === 0) {
        // "To the end of the file": only the last top-level box may say so.
        size = end - offset;
      }
      if (size < header || size > end - offset) throw new DamagedMp4();
      if (parent === null) topLevel.add(type);
      if (METADATA.has(type) || (type === 'uuid' && parent !== 'trak')) {
        bytes.write('free', offset + 4, 'latin1');
        bytes.fill(0, offset + header, offset + size);
      } else if (CONTAINERS.has(type)) {
        walk(offset + header, offset + size, type);
      }
      offset += size;
    }
  }

  try {
    walk(0, bytes.length, null);
  } catch (error) {
    if (error instanceof DamagedMp4) return false;
    throw error;
  }
  return topLevel.has('moov');
}
