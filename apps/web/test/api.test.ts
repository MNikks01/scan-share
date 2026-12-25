import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { apiGet, apiPost, Id, NotConfigured, SharedSchema } from "@/lib/api";

const reply = (status: number, body: unknown) => {
  const calls: RequestInit[] = [];
  const impl: typeof fetch = (_url, init) => {
    calls.push(init ?? {});
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(impl, { calls });
};
const Schema = z.object({ watches: z.array(z.object({ id: z.number() })) });

describe("API client", () => {
  beforeEach(() => {
    process.env.WEB_API_KEY = "ss_test";
  });
  afterEach(() => {
    delete process.env.API_URL;
    delete process.env.WEB_API_KEY;
  });

  it("sends the server-side key and validates the response", async () => {
    const f = reply(200, { watches: [] });
    expect(await apiGet("/v1/watches", Schema, f)).toEqual({ watches: [] });
    expect(f.calls[0]!.headers).toMatchObject({ authorization: "Bearer ss_test" });
    await expect(apiGet("/v1/watches", Schema, reply(200, { watches: [{ id: "x" }] }))).rejects.toThrow();
  });

  it("maps 404 to null, shows 4xx messages to forms and throws on 5xx", async () => {
    expect(await apiGet("/x", Schema, reply(404, {}))).toBeNull();
    await expect(apiGet("/x", Schema, reply(503, {}))).rejects.toThrow(/API 503/);
    expect(await apiPost("/v1/watches", {}, reply(400, { error: "text: Required" }))).toEqual({
      ok: false,
      error: "text: Required",
    });
    const invalid = {
      error: "Invalid request",
      issues: { formErrors: [], fieldErrors: { label: ["Too long"], thresholdHours: ["Too small"] } },
    };
    expect(await apiPost("/v1/watches", {}, reply(400, invalid))).toEqual({
      ok: false,
      error: "label: Too long; thresholdHours: Too small",
    });
    expect(await apiPost("/v1/watches", {}, reply(201, { id: 1 }))).toEqual({ ok: true, data: { id: 1 } });
    await expect(apiPost("/v1/watches", {}, reply(500, {}))).rejects.toThrow(/API 500/);
  });

  it("refuses to run without a key or with a malformed API_URL", async () => {
    delete process.env.WEB_API_KEY;
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toBeInstanceOf(NotConfigured);
    process.env.WEB_API_KEY = "ss_test";
    process.env.API_URL = "not a url";
    await expect(apiGet("/x", Schema, reply(200, {}))).rejects.toThrow();
  });

  it("accepts only positive integer ids", () => {
    expect(Id.safeParse("12").success).toBe(true);
    for (const bad of ["0", "-1", "1.5", "abc", "../x"]) expect(Id.safeParse(bad).success).toBe(false);
  });

  it("reads a shared scan the API sends, and refuses one without levels", () => {
    const view = {
      id: 7,
      name: "Warehouse, level 2",
      pointsIn: 2_400_000,
      pointsKept: 2_400_000,
      hasColor: true,
      bounds: { min: [0, 0, 0], max: [42, 18, 6] },
      center: [21, 9, 3],
      levels: [{ count: 50_000, bytes: 750_000, url: "http://localhost:9000/scans/scans/7/level-0.bin?X-Amz-Signature=x" }],
    };
    expect(SharedSchema.parse({ view, expiresAt: null }).view.levels).toHaveLength(1);
    expect(SharedSchema.safeParse({ view: { ...view, levels: [] }, expiresAt: null }).success).toBe(false);
    expect(SharedSchema.safeParse({ view: { ...view, center: [1, 2] }, expiresAt: null }).success).toBe(false);
  });

  it("forwards extra headers on a GET", async () => {
    const f = reply(200, { watches: [] });
    await apiGet("/v1/shared/x", Schema, f, { "x-forwarded-for": "203.0.113.9" });
    expect(f.calls[0]!.headers).toMatchObject({ "x-forwarded-for": "203.0.113.9", authorization: "Bearer ss_test" });
  });
});
