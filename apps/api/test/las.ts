/** Writes a minimal LAS 1.2 file (point format 0, or 2 with colour), for tests. Coordinates are stored to the millimetre. */
export function writeLas(points: { x: number; y: number; z: number; rgb?: [number, number, number] }[], colour16 = true): Buffer {
  const coloured = points.some((p) => p.rgb);
  const format = coloured ? 2 : 0;
  const record = coloured ? 26 : 20;
  const header = Buffer.alloc(227);
  header.write("LASF", 0, "latin1");
  header.writeUInt8(1, 24);
  header.writeUInt8(2, 25);
  header.writeUInt16LE(227, 94);
  header.writeUInt32LE(227, 96);
  header.writeUInt8(format, 104);
  header.writeUInt16LE(record, 105);
  header.writeUInt32LE(points.length, 107);
  for (let a = 0; a < 3; a++) header.writeDoubleLE(0.001, 131 + a * 8);
  const body = Buffer.alloc(points.length * record);
  points.forEach((p, i) => {
    const o = i * record;
    body.writeInt32LE(Math.round(p.x * 1000), o);
    body.writeInt32LE(Math.round(p.y * 1000), o + 4);
    body.writeInt32LE(Math.round(p.z * 1000), o + 8);
    if (coloured) p.rgb?.forEach((c, k) => body.writeUInt16LE(colour16 ? c * 257 : c, o + 20 + k * 2));
  });
  return Buffer.concat([header, body]);
}

/** A flat grid of n × n points one metre apart, coloured by position. */
export const grid = (n: number) =>
  Array.from({ length: n * n }, (_, i) => ({
    x: i % n,
    y: Math.floor(i / n),
    z: (i % 7) / 10,
    rgb: [(i * 13) % 256, (i * 7) % 256, 200] as [number, number, number],
  }));
