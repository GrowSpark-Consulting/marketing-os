/**
 * Length and shape of an MP4, read from its header only (day 22; D32): the media library does not know them for
 * a video, and the file is too large to load. ISO/IEC 14496-12: a file is a row of boxes (size, type, content);
 * `moov` holds `mvhd` (the length) and one `trak` per track, whose `tkhd` has the size it is shown at.
 * Anything unexpected is "not known" (null), never an error: then Meta decides.
 */
export interface VideoFacts {
  durationMs: number | null;
  width: number | null;
  height: number | null;
}
const UNKNOWN: VideoFacts = Object.freeze({ durationMs: null, width: null, height: null });

/** Reads `length` bytes from `start` on; fewer at the end of the file. */
export type ReadRange = (start: number, length: number) => Promise<Uint8Array>;

const MOST_BOXES = 200;
/** The index of a 200 MB video is well under 2 MB. */
const MOOV_MAX_BYTES = 8 * 1024 * 1024;

interface Box {
  type: string;
  /** Where its content starts and ends. */
  from: number;
  to: number;
}

/** The box at `at`; null: this is no box. `end`: where its parent ends. */
function boxAt(bytes: DataView, offset: number, at: number, end: number): Box | null {
  if (offset + 8 > bytes.byteLength) return null;
  const type = String.fromCharCode(...[4, 5, 6, 7].map((i) => bytes.getUint8(offset + i)));
  let size = bytes.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > bytes.byteLength) return null;
    size = Number(bytes.getBigUint64(offset + 8));
    header = 16;
  } else if (size === 0) size = end - at;
  if (size < header || at + size > end) return null;
  return { type, from: at + header, to: at + size };
}

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function childrenOf(view: DataView, { from, to }: Pick<Box, 'from' | 'to'>): Box[] {
  const boxes: Box[] = [];
  for (let at = from; at < to && boxes.length < MOST_BOXES;) {
    const box = boxAt(view, at, at, to);
    if (box === null) break;
    boxes.push(box);
    at = box.to;
  }
  return boxes;
}
const child = (view: DataView, parent: Box | undefined, type: string) =>
  parent === undefined ? undefined : childrenOf(view, parent).find((box) => box.type === type);

function durationOf(view: DataView, mvhd: Box | undefined): number | null {
  if (mvhd === undefined) return null;
  const long = view.getUint8(mvhd.from) === 1;
  const scale = view.getUint32(mvhd.from + (long ? 20 : 12));
  const length = long ? Number(view.getBigUint64(mvhd.from + 24)) : view.getUint32(mvhd.from + 16);
  const ms = Math.round((length * 1000) / scale);
  return scale === 0 || ms <= 0 || ms > 2 ** 31 - 1 ? null : ms;
}

function sizeOf(view: DataView, tkhd: Box | undefined): Pick<VideoFacts, 'width' | 'height'> {
  if (tkhd === undefined) return { width: null, height: null };
  const fixed = (fromEnd: number) => Math.round(view.getUint32(tkhd.to - fromEnd) / 65536);
  const [width, height] = [fixed(8), fixed(4)];
  if (width === 0 || height === 0) return { width: null, height: null };
  // A phone films on its side and says "turn it": the first number of the matrix is 0 for a quarter turn.
  const turned = view.getInt32(tkhd.to - 44) === 0 && view.getInt32(tkhd.to - 40) !== 0;
  return turned ? { width: height, height: width } : { width, height };
}

export async function readMp4Facts(read: ReadRange, sizeBytes: number): Promise<VideoFacts> {
  let at = 0;
  for (let i = 0; i < MOST_BOXES && at < sizeBytes; i += 1) {
    const box = boxAt(viewOf(await read(at, 16)), 0, at, sizeBytes);
    if (box === null) return UNKNOWN;
    if (box.type !== 'moov') {
      at = box.to;
      continue;
    }
    const length = box.to - box.from;
    if (length > MOOV_MAX_BYTES || length < 1) return UNKNOWN;
    const bytes = await read(box.from, length);
    try {
      const view = viewOf(bytes);
      const moov = childrenOf(view, { from: 0, to: bytes.byteLength });
      const track = moov.find((candidate) => {
        const handler = child(view, child(view, { ...candidate }, 'mdia'), 'hdlr');
        return (
          candidate.type === 'trak' &&
          handler !== undefined &&
          view.getUint32(handler.from + 8) === 0x76696465 // "vide"
        );
      });
      return {
        durationMs: durationOf(
          view,
          moov.find(({ type }) => type === 'mvhd'),
        ),
        ...sizeOf(view, child(view, track, 'tkhd')),
      };
    } catch (error) {
      // A length that points outside the box.
      if (error instanceof RangeError) return UNKNOWN;
      throw error;
    }
  }
  return UNKNOWN;
}
