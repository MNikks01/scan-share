// Writes a made-up laser scan of a small warehouse as LAS 1.2 (point format 2, with colour): floor, walls with windows,
// columns, pallet racks with boxes and a forklift. Seeded, so the file is the same each time. No real site is shown.
// Usage: node demo/make-scan.mjs out.las [points]
import { writeFileSync } from "node:fs";

const out = process.argv[2] ?? "warehouse.las";
const target = Number(process.argv[3] ?? 1_500_000);
let seed = 42;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const noise = (s) => (rnd() - 0.5) * s;
const pts = [];
const add = (x, y, z, [r, g, b], jitter = 12) =>
  pts.push([x, y, z, clamp(r + noise(jitter)), clamp(g + noise(jitter)), clamp(b + noise(jitter))]);
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

// Each surface gets points in proportion to its area, so the scan has an even density, as a registered scan roughly does.
const density = target / 2600;
const box = (x0, y0, z0, x1, y1, z1, colour, faces = "all") => {
  const sides = [
    [x1 - x0, y1 - y0, (u, v) => [x0 + u, y0 + v, z1]],
    [x1 - x0, z1 - z0, (u, v) => [x0 + u, y0, z0 + v]],
    [x1 - x0, z1 - z0, (u, v) => [x0 + u, y1, z0 + v]],
    [y1 - y0, z1 - z0, (u, v) => [x0, y0 + u, z0 + v]],
    [y1 - y0, z1 - z0, (u, v) => [x1, y0 + u, z0 + v]],
  ];
  for (const [w, h, at] of faces === "top" ? sides.slice(0, 1) : sides)
    for (let i = 0, n = Math.round(w * h * density); i < n; i++) {
      const [x, y, z] = at(rnd() * w, rnd() * h);
      add(x, y, z, colour);
    }
};
const W = 40,
  D = 24,
  H = 8;
// Floor: concrete with the aisle's painted lines.
for (let i = 0, n = W * D * density; i < n; i++) {
  const x = rnd() * W,
    y = rnd() * D;
  const line = Math.abs(y - 10.6) < 0.1 || Math.abs(y - 13.4) < 0.1;
  add(x, y, noise(0.01), line ? [235, 200, 40] : [128 + noise(20), 128, 124]);
}
// Walls, with a band of windows on the long sides and a roller door at one end.
const wall = (len, height, at, window) => {
  for (let i = 0, n = len * height * density * 0.9; i < n; i++) {
    const u = rnd() * len,
      v = rnd() * height;
    if (window(u, v)) continue;
    const [x, y, z] = at(u, v);
    add(x, y, z, v < 1.2 ? [170, 170, 165] : [222, 218, 205]);
  }
};
const windows = (u, v) => v > 5 && v < 6.6 && u % 5 > 1 && u % 5 < 4;
wall(W, H, (u, v) => [u, 0, v], windows);
wall(W, H, (u, v) => [u, D, v], windows);
wall(
  D,
  H,
  (u, v) => [0, u, v],
  (u, v) => u > 8 && u < 16 && v < 5,
);
wall(
  D,
  H,
  (u, v) => [W, u, v],
  () => false,
);
// Steel columns.
for (let x = 8; x < W; x += 8) for (const y of [8, 16]) box(x - 0.2, y - 0.2, 0, x + 0.2, y + 0.2, H, [210, 90, 30]);
// Pallet racks: blue uprights, orange beams, boxes on three levels.
for (const y0 of [2, 15.5]) {
  for (let x0 = 3; x0 < 36; x0 += 2.8) {
    for (const [dx, dy] of [
      [0, 0],
      [2.7, 0],
      [0, 6.2],
      [2.7, 6.2],
    ])
      box(x0 + dx, y0 + dy, 0, x0 + dx + 0.1, y0 + dy + 0.1, 6, [30, 80, 170]);
    for (const z of [0.1, 2, 4]) {
      box(x0, y0, z, x0 + 2.8, y0 + 0.1, z + 0.12, [235, 120, 20], "top");
      box(x0, y0 + 6.2, z, x0 + 2.8, y0 + 6.3, z + 0.12, [235, 120, 20], "top");
      for (let k = 0; k < 4; k++) {
        if (rnd() < 0.25) continue;
        const bx = x0 + 0.15 + (k % 2) * 1.3,
          by = y0 + 0.4 + Math.floor(k / 2) * 3;
        const h = 0.8 + rnd() * 0.9;
        const tone = 140 + rnd() * 40;
        box(bx, by, z + 0.12, bx + 1.15, by + 2.6, z + 0.12 + h, [tone, tone * 0.72, tone * 0.45]);
      }
    }
  }
}
// A forklift in the aisle.
box(18, 11, 0.3, 20.2, 12.4, 1.4, [240, 190, 20]);
box(18.5, 11.1, 1.4, 19.8, 12.3, 2.4, [40, 40, 40]);
box(20.2, 11.2, 0.1, 21.5, 11.3, 0.2, [60, 60, 60]);
box(20.2, 12.1, 0.1, 21.5, 12.2, 0.2, [60, 60, 60]);

const header = Buffer.alloc(227);
header.write("LASF", 0, "latin1");
header.writeUInt8(1, 24);
header.writeUInt8(2, 25);
header.write("scan-share demo", 26, "latin1");
header.write("make-scan.mjs", 58, "latin1");
header.writeUInt16LE(227, 94);
header.writeUInt32LE(227, 96);
header.writeUInt8(2, 104);
header.writeUInt16LE(26, 105);
header.writeUInt32LE(pts.length, 107);
for (let a = 0; a < 3; a++) header.writeDoubleLE(0.001, 131 + a * 8);
// A local site grid in metres, offset as survey coordinates usually are.
const offset = [512_000, 4_210_000, 100];
offset.forEach((o, a) => header.writeDoubleLE(o, 155 + a * 8));
const body = Buffer.alloc(pts.length * 26);
pts.forEach(([x, y, z, r, g, b], i) => {
  const o = i * 26;
  body.writeInt32LE(Math.round(x * 1000), o);
  body.writeInt32LE(Math.round(y * 1000), o + 4);
  body.writeInt32LE(Math.round(z * 1000), o + 8);
  [r, g, b].forEach((c, k) => body.writeUInt16LE(c * 257, o + 20 + k * 2));
});
writeFileSync(out, Buffer.concat([header, body]));
console.log(`${out}: ${pts.length.toLocaleString("en-GB")} points, ${((227 + body.length) / 1048576).toFixed(1)} MB`);
