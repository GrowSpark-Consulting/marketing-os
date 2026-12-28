/** Day 22: the length and shape of a video, from its header only (D32). */
import { testMp4 } from '@marketing-os/connector-meta/testing';
import { describe, expect, it } from 'vitest';
import { readMp4Facts } from './mp4.js';

const NOTHING = { durationMs: null, width: null, height: null };
function reading(bytes: Uint8Array) {
  const reads: number[] = [];
  const read = (start: number, length: number) => {
    const piece = bytes.subarray(start, start + length);
    reads.push(piece.byteLength);
    return Promise.resolve(piece);
  };
  return { facts: () => readMp4Facts(read, bytes.byteLength), reads };
}

describe('readMp4Facts', () => {
  it('reads length and shape without reading the film', async () => {
    const { facts, reads } = reading(testMp4({ filmBytes: 1_000_000 }));
    expect(await facts()).toEqual({ durationMs: 15_000, width: 1080, height: 1920 });
    expect(reads.reduce((sum, n) => sum + n, 0)).toBeLessThan(2000);
  });

  it('a phone held upright: the shape is the one people see', async () => {
    const { facts } = reading(testMp4({ width: 720, height: 1280, turned: true }));
    expect(await facts()).toMatchObject({ width: 720, height: 1280 });
  });

  it('a large film has its size in 8 bytes', async () => {
    const film = Buffer.alloc(16 + 50);
    film.writeUInt32BE(1);
    film.write('mdat', 4, 'latin1');
    film.writeBigUInt64BE(66n, 8);
    const { facts } = reading(Buffer.concat([film, testMp4()]));
    expect(await facts()).toMatchObject({ durationMs: 15_000 });
  });

  it('anything unexpected is not known, never an error', async () => {
    const good = Buffer.from(testMp4());
    const broken = (change: (bytes: Buffer) => void) => {
      const bytes = Buffer.from(good);
      change(bytes);
      return bytes;
    };
    const moov = good.indexOf('moov') - 4;
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from('not a video at all, just a text'),
      good.subarray(0, moov + 40),
      // A box that says it is larger than the file, or smaller than its own header.
      broken((b) => b.writeUInt32BE(0xffffffff, moov)),
      broken((b) => b.writeUInt32BE(4, 0)),
    ]) {
      expect(await reading(bytes).facts()).toEqual(NOTHING);
    }
    const noScale = broken((b) => b.writeUInt32BE(0, good.indexOf('mvhd') + 4 + 12));
    expect(await reading(noScale).facts()).toMatchObject({ durationMs: null, width: 1080 });
    const cut = Buffer.concat([
      Buffer.from([0, 0, 0, 20]),
      Buffer.from('moov'),
      Buffer.from([0, 0, 0, 12]),
      Buffer.from('mvhd'),
      Buffer.alloc(4),
    ]);
    expect(await reading(cut).facts()).toEqual(NOTHING);
  });
});
