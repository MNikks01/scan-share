import type { PointSet } from "./formats.js";

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}
export interface Level {
  count: number;
  /** count × 3 float32 positions relative to `center`, then count × 3 bytes of RGB when the scan has colour. */
  data: Buffer;
}
export interface Lod {
  pointsIn: number;
  pointsKept: number;
  bounds: Bounds;
  center: [number, number, number];
  hasColor: boolean;
  levels: Level[];
}

/** A seeded shuffle of 0..n-1 (xorshift32), so a scan converts to the same levels each time. */
function shuffled(n: number, seed = 2463534242): Uint32Array {
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  let s = seed;
  for (let i = n - 1; i > 0; i--) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    const t = order[i]!;
    order[i] = order[j]!;
    order[j] = t;
  }
  return order;
}

/**
 * Splits a scan into levels of detail the viewer draws coarsest first. Level 0 has about `level0` points spread evenly
 * over the scan; each finer level adds up to 4 times as many, filling gaps on a grid twice as fine, which suits scans of
 * surfaces (points per cell grow with area, by 4 per halving). Points are visited in a seeded random order, so a level
 * is an even sample rather than the first rows of the file.
 */
export function buildLod(p: PointSet, level0: number): Lod {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.count; i++) {
    const v = [p.x[i]!, p.y[i]!, p.z[i]!];
    for (let a = 0; a < 3; a++) {
      if (v[a]! < min[a]!) min[a] = v[a]!;
      if (v[a]! > max[a]!) max[a] = v[a]!;
    }
  }
  const center: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const kept = p.count;
  const levelCount = Math.max(1, Math.ceil(Math.log(kept / level0) / Math.log(4)) + 1);
  const base = Math.max(1, Math.round(Math.sqrt(level0)));
  const order = shuffled(kept);

  const members: number[][] = Array.from({ length: levelCount }, () => []);
  const cells = Array.from({ length: levelCount }, () => new Set<number>());
  for (const i of order) {
    let placed = false;
    for (let k = 0; k < levelCount - 1 && !placed; k++) {
      if (members[k]!.length >= level0 * 4 ** k) continue;
      const r = base * 2 ** k;
      const cx = Math.min(r - 1, Math.floor(((p.x[i]! - min[0]) / extent) * r));
      const cy = Math.min(r - 1, Math.floor(((p.y[i]! - min[1]) / extent) * r));
      const cz = Math.min(r - 1, Math.floor(((p.z[i]! - min[2]) / extent) * r));
      const key = cx + cy * r + cz * r * r;
      if (!cells[k]!.has(key)) {
        cells[k]!.add(key);
        members[k]!.push(i);
        placed = true;
      }
    }
    if (!placed) members[levelCount - 1]!.push(i);
  }

  const hasColor = p.rgb !== null;
  const levels = members
    .filter((m) => m.length > 0)
    .map((m) => {
      const data = Buffer.alloc(m.length * (12 + (hasColor ? 3 : 0)));
      const pos = new Float32Array(data.buffer, data.byteOffset, m.length * 3);
      m.forEach((i, n) => {
        pos[n * 3] = p.x[i]! - center[0];
        pos[n * 3 + 1] = p.y[i]! - center[1];
        pos[n * 3 + 2] = p.z[i]! - center[2];
        if (p.rgb) for (let c = 0; c < 3; c++) data[m.length * 12 + n * 3 + c] = p.rgb[i * 3 + c]!;
      });
      return { count: m.length, data };
    });
  return { pointsIn: p.total, pointsKept: kept, bounds: { min, max }, center, hasColor, levels };
}
