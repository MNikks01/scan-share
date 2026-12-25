/** Points as read from a file, in the file's own coordinates (metres for nearly every survey). */
export interface PointSet {
  /** Points in the file. */
  total: number;
  /** Points read: every point, or an even sample of `max` when the file holds more. */
  count: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** 8-bit RGB per point, or null when the file has no colour. */
  rgb: Uint8Array | null;
}

/** A file we cannot read, with a message the uploader can act on. */
export class FormatError extends Error {}

export const FORMATS = ["las", "xyz"] as const;
export type Format = (typeof FORMATS)[number];

/** The format a file name says it is, or a reason it is refused. */
export function formatOf(filename: string): Format | { refused: string } {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  if (ext === "las") return "las";
  if (ext === "xyz" || ext === "txt" || ext === "pts") return "xyz";
  if (ext === "laz") return { refused: "LAZ (compressed LAS) is not supported yet: export the scan as LAS" };
  if (ext === "e57" || ext === "ply") return { refused: `${ext.toUpperCase()} is not supported yet: export the scan as LAS or XYZ` };
  return { refused: "upload a .las or .xyz file" };
}

// Where RGB sits in a LAS point record, by point data format. Formats 0, 1, 4, 6 and 9 have no colour.
const RGB_AT: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };
// The smallest record each format allows: extra bytes after it are skipped.
const MIN_RECORD = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];

/**
 * LAS 1.0 to 1.4, point data formats 0 to 10. Every offset and count in the header is checked against the file's length
 * before it is used, so a broken or hostile header fails with a message instead of reading past the end.
 */
export function parseLas(buf: Buffer, max = Number.MAX_SAFE_INTEGER): PointSet {
  if (buf.length < 227 || buf.toString("latin1", 0, 4) !== "LASF") throw new FormatError("not a LAS file (no LASF signature)");
  const minor = buf.readUInt8(25);
  const pointsAt = buf.readUInt32LE(96);
  const rawFormat = buf.readUInt8(104);
  if (rawFormat & 0x80) throw new FormatError("this LAS file is compressed (LAZ): export it uncompressed");
  const format = rawFormat & 0x3f;
  const recordLength = buf.readUInt16LE(105);
  if (format > 10) throw new FormatError(`LAS point format ${format} does not exist`);
  if (recordLength < MIN_RECORD[format]!)
    throw new FormatError(`a point record of ${recordLength} bytes is too short for point format ${format}`);
  let total = buf.readUInt32LE(107);
  if (total === 0 && minor >= 4 && buf.length >= 255) total = Number(buf.readBigUInt64LE(247));
  if (pointsAt < 227 || pointsAt > buf.length) throw new FormatError("the header points past the end of the file");
  const fit = Math.floor((buf.length - pointsAt) / recordLength);
  if (total > fit) throw new FormatError(`the header says ${total} points but the file holds ${fit}: it may be cut off`);
  if (total === 0) throw new FormatError("the file has no points");
  // Above `max`, read every stride-th record: an even sample that keeps memory bounded whatever the file's size.
  const stride = Math.ceil(total / max);
  const count = Math.ceil(total / stride);
  const scale = [buf.readDoubleLE(131), buf.readDoubleLE(139), buf.readDoubleLE(147)];
  const offset = [buf.readDoubleLE(155), buf.readDoubleLE(163), buf.readDoubleLE(171)];
  if (scale.some((s) => !Number.isFinite(s) || s === 0) || offset.some((o) => !Number.isFinite(o)))
    throw new FormatError("the header's scale or offset is not a number");
  const rgbAt = RGB_AT[format];
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const z = new Float64Array(count);
  const raw = rgbAt === undefined ? null : new Uint16Array(count * 3);
  let maxChannel = 0;
  for (let i = 0, p = pointsAt; i < count; i++, p += recordLength * stride) {
    x[i] = buf.readInt32LE(p) * scale[0]! + offset[0]!;
    y[i] = buf.readInt32LE(p + 4) * scale[1]! + offset[1]!;
    z[i] = buf.readInt32LE(p + 8) * scale[2]! + offset[2]!;
    if (raw && rgbAt !== undefined) {
      for (let c = 0; c < 3; c++) {
        const v = buf.readUInt16LE(p + rgbAt + c * 2);
        raw[i * 3 + c] = v;
        if (v > maxChannel) maxChannel = v;
      }
    }
  }
  // The spec says 16-bit colour, but many writers store 0 to 255. A file of all-black points has no real colour.
  const shift = maxChannel > 255 ? 8 : 0;
  const rgb = raw && maxChannel > 0 ? Uint8Array.from(raw, (v) => v >> shift) : null;
  return { total, count, x, y, z, rgb };
}

/** Text with one point per line: `x y z` or `x y z r g b` (0 to 255), split by spaces, tabs or commas. Other lines are skipped. */
export function parseXyz(text: string, max = Number.MAX_SAFE_INTEGER): PointSet {
  const lines: [number, number, number, number[]][] = [];
  let total = 0;
  let coloured = true;
  for (let at = 0; at < text.length;) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    const f = text
      .slice(at, end)
      .trim()
      .split(/[\s,;]+/)
      .map(Number);
    at = end + 1;
    if (f.length < 3 || !f.slice(0, 3).every(Number.isFinite)) continue;
    total++;
    const c = f.slice(3, 6);
    const rgb = c.length === 3 && c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) ? c : [];
    if (rgb.length === 0) coloured = false;
    // Reservoir sampling: an even sample of `max` points in one pass, without knowing the count first.
    const point: [number, number, number, number[]] = [f[0]!, f[1]!, f[2]!, rgb];
    if (lines.length < max) lines.push(point);
    else {
      const j = Math.floor(Math.random() * total);
      if (j < max) lines[j] = point;
    }
  }
  if (lines.length === 0) throw new FormatError("no lines of the form `x y z` were found");
  const count = lines.length;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const z = new Float64Array(count);
  const rgb = coloured ? new Uint8Array(count * 3) : null;
  lines.forEach(([a, b, c, colour], i) => {
    x[i] = a;
    y[i] = b;
    z[i] = c;
    if (rgb) rgb.set(colour, i * 3);
  });
  return { total, count, x, y, z, rgb };
}
