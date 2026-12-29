import { describe, expect, it, vi } from 'vitest';
import { clearBoxes, findMp4Metadata } from './mp4-metadata.js';

function box(type: string, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
}
const many = (type: string, count: number) => Array.from({ length: count }, () => box(type));
function nested(depth: number): Buffer {
  let file = box('trak');
  for (let i = 0; i < depth; i += 1) file = box('moov', file);
  return file;
}
const GPS = '+12.9716+077.5946/';
const ftyp = box('ftyp', 'isom', Buffer.alloc(4), 'isom');

const reader = (file: Buffer) =>
  vi.fn((start: number, length: number) =>
    Promise.resolve(new Uint8Array(file.subarray(start, start + length))),
  );

/** The file as it would be published, cleared in pieces of `pieceBytes`; null: refused. */
async function clean(file: Buffer, pieceBytes = file.length): Promise<Buffer | null> {
  const boxes = await findMp4Metadata(reader(file), file.length);
  if (boxes === null) return null;
  const pieces: Buffer[] = [];
  for (let at = 0; at < file.length; at += pieceBytes) {
    const piece = Buffer.from(file.subarray(at, at + pieceBytes));
    clearBoxes(piece, at, boxes);
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

describe('MP4 metadata', () => {
  it('blanks the GPS position, device and XMP boxes without moving anything', async () => {
    const samples = 'picture and sound';
    const file = Buffer.concat([
      ftyp,
      box(
        'moov',
        box('mvhd', 'header'),
        box('trak', box('tkhd', 'track'), box('udta', 'track name')),
        box('udta', box('\u00a9xyz', GPS)),
        box('meta', 'com.apple.quicktime.location.ISO6709'),
      ),
      box('uuid', 'XMP packet'),
      box('mdat', samples),
    ]);

    const cleaned = await clean(file);
    const text = cleaned?.toString('latin1') ?? '';
    for (const gone of [GPS, 'track name', 'location', 'XMP packet', 'udta', 'uuid']) {
      expect(text).not.toContain(gone);
    }
    expect(cleaned?.length).toBe(file.length);
    expect(cleaned?.indexOf(samples)).toBe(file.indexOf(samples));
    for (const kept of ['mvhd', 'header', 'tkhd', 'track']) expect(text).toContain(kept);
    // The same wherever the file is cut into pieces, also in the middle of a box's name.
    for (let pieceBytes = 1; pieceBytes < file.length; pieceBytes += 1) {
      expect(cleaned?.equals((await clean(file, pieceBytes)) ?? Buffer.alloc(0))).toBe(true);
    }
  });

  it('reads 64-bit sizes and a last box that runs to the end of the file', async () => {
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1, 0);
    large.write('udta', 4, 'latin1');
    large.writeBigUInt64BE(BigInt(16 + GPS.length), 8);
    const toEnd = box('mdat', 'samples');
    toEnd.writeUInt32BE(0, 0);
    const file = Buffer.concat([ftyp, box('moov', large, GPS), toEnd]);
    const text = (await clean(file))?.toString('latin1');
    expect(text).not.toContain(GPS);
    expect(text).toContain('samples');
  });

  it.each([
    ['cut off in the middle', Buffer.concat([ftyp, box('moov', 'x'.repeat(50))]).subarray(0, 60)],
    ['without a movie header', Buffer.concat([ftyp, box('mdat', 'samples')])],
    [
      'with a box smaller than its header',
      Buffer.concat([ftyp, Buffer.from([0, 0, 0, 4, 1, 1, 1, 1])]),
    ],
    ['with trailing bytes', Buffer.concat([ftyp, box('moov'), Buffer.from([0, 0])])],
    ['with more metadata boxes than any camera writes', box('moov', ...many('udta', 10_001))],
    ['with boxes nested without end', nested(100)],
  ])('refuses a file %s', async (_name, file) => {
    expect(await clean(Buffer.from(file))).toBeNull();
  });

  it('steps over the picture and sound instead of reading them', async () => {
    const file = Buffer.concat([
      ftyp,
      box('mdat', Buffer.alloc(3 * 1024 * 1024)),
      box('moov', box('udta', GPS)),
    ]);
    const read = reader(file);
    expect(await findMp4Metadata(read, file.length)).toHaveLength(1);
    const bytesRead = read.mock.calls.reduce((sum, [, length]) => sum + length, 0);
    expect(bytesRead).toBeLessThan(256 * 1024);
  });

  it('reads many small boxes together, not one by one', async () => {
    const file = Buffer.concat([ftyp, box('moov'), ...many('free', 20_000)]);
    const read = reader(file);
    expect(await findMp4Metadata(read, file.length)).toEqual([]);
    expect(read.mock.calls.length).toBeLessThan(10);
  });
});
