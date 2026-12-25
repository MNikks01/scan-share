import { describe, expect, it } from "vitest";
import { bytes, extent, points, when } from "../src/lib/format";

describe("format", () => {
  it("shows times in UTC", () => expect(when("2026-12-22T09:05:00Z")).toBe("22 Dec 2026, 09:05 UTC"));
  it("counts points in words a surveyor uses", () => {
    expect(points(1)).toBe("1 point");
    expect(points(48_000)).toBe("48,000 points");
    expect(points(2_412_000)).toBe("2.4 million points");
  });
  it("shows file sizes in binary units", () => {
    expect(bytes(900)).toBe("900 bytes");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(312 * 1024 * 1024)).toBe("312 MB");
  });
  it("gives the footprint in metres", () => expect(extent({ min: [10, 5, 0], max: [52.4, 23, 6.2] })).toBe("42 × 18 × 6 m"));
});
