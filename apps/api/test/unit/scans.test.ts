import { describe, expect, it } from "vitest";
import { formatOf, FormatError, parseLas, parseXyz } from "../../src/modules/scans/formats.js";
import { buildLod } from "../../src/modules/scans/lod.js";
import { grid, writeLas } from "../las.js";

describe("formatOf", () => {
  it("takes LAS and text point files and explains the rest", () => {
    expect(formatOf("site.LAS")).toBe("las");
    expect(formatOf("site.xyz")).toBe("xyz");
    expect(formatOf("site.pts")).toBe("xyz");
    expect(formatOf("site.laz")).toEqual({ refused: expect.stringMatching(/export the scan as LAS/) });
    expect(formatOf("site.e57")).toEqual({ refused: expect.stringMatching(/E57/) });
    expect(formatOf("notes.pdf")).toEqual({ refused: "upload a .las or .xyz file" });
  });
});

describe("parseLas", () => {
  it("reads coordinates with scale and offset, and 16-bit colour", () => {
    const p = parseLas(writeLas([{ x: 1.5, y: -2.25, z: 10.125, rgb: [255, 128, 0] }]));
    expect(p).toMatchObject({ total: 1, count: 1 });
    expect([p.x[0], p.y[0], p.z[0]]).toEqual([1.5, -2.25, 10.125]);
    expect([...p.rgb!]).toEqual([255, 128, 0]);
  });
  it("accepts 8-bit colour written into 16-bit fields", () => {
    expect([...parseLas(writeLas([{ x: 0, y: 0, z: 0, rgb: [200, 100, 50] }], false)).rgb!]).toEqual([200, 100, 50]);
  });
  it("has no colour for point format 0", () => {
    expect(parseLas(writeLas([{ x: 0, y: 0, z: 0 }])).rgb).toBeNull();
  });
  it("samples evenly above the limit", () => {
    const p = parseLas(writeLas(grid(100)), 1000);
    expect(p.total).toBe(10_000);
    expect(p.count).toBe(1000);
    // Every 10th point: x runs 0, 10, 20 ... so the sample spans the whole file, not its first rows.
    expect(p.y[999]).toBe(99);
  });
  it("refuses broken and hostile files with a reason", () => {
    const good = writeLas(grid(3));
    expect(() => parseLas(Buffer.from("not a las file at all".padEnd(300)))).toThrow(FormatError);
    expect(() => parseLas(good.subarray(0, good.length - 10))).toThrow(/cut off/);
    const lies = Buffer.from(good);
    lies.writeUInt32LE(2 ** 31, 96);
    expect(() => parseLas(lies)).toThrow(/past the end/);
    const laz = Buffer.from(good);
    laz.writeUInt8(0x80 | 0, 104);
    expect(() => parseLas(laz)).toThrow(/LAZ/);
    const short = Buffer.from(good);
    short.writeUInt16LE(10, 105);
    expect(() => parseLas(short)).toThrow(/too short/);
  });
});

describe("parseXyz", () => {
  it("reads spaces, commas and colour, skipping headers", () => {
    const p = parseXyz("X Y Z R G B\n1 2 3 10 20 30\r\n4,5,6,40,50,60\n\n");
    expect(p.count).toBe(2);
    expect([...p.z]).toEqual([3, 6]);
    expect([...p.rgb!]).toEqual([10, 20, 30, 40, 50, 60]);
  });
  it("drops colour if any line lacks it", () => {
    expect(parseXyz("1 2 3 10 20 30\n4 5 6").rgb).toBeNull();
  });
  it("samples to the limit and counts every point", () => {
    const text = Array.from({ length: 5000 }, (_, i) => `${i} 0 0`).join("\n");
    expect(parseXyz(text, 500)).toMatchObject({ total: 5000, count: 500 });
  });
  it("refuses a file with no points", () => {
    expect(() => parseXyz("hello\nworld")).toThrow(FormatError);
  });
});

describe("buildLod", () => {
  const cloud = parseLas(writeLas(grid(300)));
  const lod = buildLod(cloud, 1000);

  it("keeps every point exactly once across the levels, coarsest first", () => {
    expect(lod.pointsKept).toBe(90_000);
    expect(lod.levels.reduce((n, l) => n + l.count, 0)).toBe(90_000);
    expect(lod.levels[0]!.count).toBeLessThanOrEqual(1000);
    expect(lod.levels.length).toBeGreaterThan(2);
  });
  it("spreads the coarsest level over the whole scan", () => {
    const l0 = lod.levels[0]!;
    const pos = new Float32Array(l0.data.buffer, l0.data.byteOffset, l0.count * 3);
    const xs = Array.from({ length: l0.count }, (_, i) => pos[i * 3]! + lod.center[0]);
    // A 300 m square split into ~1000 points: some land in each corner tenth, not just near the first rows.
    expect(xs.some((x) => x < 30)).toBe(true);
    expect(xs.some((x) => x > 270)).toBe(true);
    expect(l0.count).toBeGreaterThan(500);
  });
  it("stores positions around the centre and colour after them", () => {
    expect(lod.center).toEqual([149.5, 149.5, 0.3]);
    expect(lod.bounds).toEqual({ min: [0, 0, 0], max: [299, 299, 0.6] });
    expect(lod.hasColor).toBe(true);
    for (const l of lod.levels) expect(l.data.length).toBe(l.count * 15);
  });
  it("gives the same levels each time", () => {
    expect(buildLod(cloud, 1000).levels[0]!.data.equals(lod.levels[0]!.data)).toBe(true);
  });
  it("handles a scan smaller than one level", () => {
    const tiny = buildLod(parseXyz("0 0 0\n1 1 1"), 1000);
    expect(tiny.levels).toHaveLength(1);
    expect(tiny.levels[0]!.data.length).toBe(24);
  });
});
