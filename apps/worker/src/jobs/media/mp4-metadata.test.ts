import { describe, expect, it } from 'vitest';
import { clearMp4Metadata } from './mp4-metadata.js';

function box(type: string, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
}
const GPS = '+12.9716+077.5946/';
const ftyp = box('ftyp', 'isom', Buffer.alloc(4), 'isom');

describe('clearMp4Metadata', () => {
  it('blanks the GPS position, device and XMP boxes without moving anything', () => {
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
    const before = file.length;
    const samplesAt = file.indexOf(samples);

    expect(clearMp4Metadata(file)).toBe(true);
    const text = file.toString('latin1');
    for (const gone of [GPS, 'track name', 'location', 'XMP packet', 'udta', 'uuid']) {
      expect(text).not.toContain(gone);
    }
    expect(file.length).toBe(before);
    expect(file.indexOf(samples)).toBe(samplesAt);
    for (const kept of ['mvhd', 'header', 'tkhd', 'track']) expect(text).toContain(kept);
  });

  it('reads 64-bit sizes and a last box that runs to the end of the file', () => {
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1, 0);
    large.write('udta', 4, 'latin1');
    large.writeBigUInt64BE(BigInt(16 + GPS.length), 8);
    const toEnd = box('mdat', 'samples');
    toEnd.writeUInt32BE(0, 0);
    const file = Buffer.concat([ftyp, box('moov', large, GPS), toEnd]);
    expect(clearMp4Metadata(file)).toBe(true);
    expect(file.toString('latin1')).not.toContain(GPS);
    expect(file.toString('latin1')).toContain('samples');
  });

  it.each([
    ['cut off in the middle', Buffer.concat([ftyp, box('moov', 'x'.repeat(50))]).subarray(0, 60)],
    ['without a movie header', Buffer.concat([ftyp, box('mdat', 'samples')])],
    [
      'with a box smaller than its header',
      Buffer.concat([ftyp, Buffer.from([0, 0, 0, 4, 1, 1, 1, 1])]),
    ],
    ['with trailing bytes', Buffer.concat([ftyp, box('moov'), Buffer.from([0, 0])])],
  ])('refuses a file %s', (_name, file) => {
    expect(clearMp4Metadata(Buffer.from(file))).toBe(false);
  });
});
