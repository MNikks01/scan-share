import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", S3_BUCKET: "scans" };

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ PORT: 3000, WRITE_RATE_LIMIT_PER_MINUTE: 60, SIGNED_URL_TTL_SECONDS: 900, MAX_POINTS: 3_000_000 });
    expect(c.S3_ENDPOINT).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...base, S3_ENDPOINT: "", S3_ACCESS_KEY_ID: "" });
    expect(c.S3_ENDPOINT).toBeUndefined();
    expect(c.S3_ACCESS_KEY_ID).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(/S3_BUCKET/);
    expect(() => loadConfig({ ...base, S3_ENDPOINT: "not a url" })).toThrow(/S3_ENDPOINT/);
    // A signed URL that lasts more than a day is close to a public one.
    expect(() => loadConfig({ ...base, SIGNED_URL_TTL_SECONDS: "604800" })).toThrow(/SIGNED_URL_TTL_SECONDS/);
  });
});
