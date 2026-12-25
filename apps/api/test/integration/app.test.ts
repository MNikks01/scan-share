import pg from "pg";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { ScanRepository, sourceKey } from "../../src/modules/scans/repository.js";
import { convert } from "../../src/modules/scans/service.js";
import { MemoryStorage } from "../fake-storage.js";
import { inject } from "../inject.js";
import { grid, writeLas } from "../las.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `scanshare_test_${process.pid}_${Date.now()}`;
const log = pino({ level: "silent" });

describe.skipIf(!adminUrl)("scan-share (Postgres, in-memory storage)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let storage: MemoryStorage;
  let app: ReturnType<typeof buildApp>;
  let build: (env?: Record<string, string>, isShuttingDown?: () => boolean) => ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;

  const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method, url, headers: { authorization: `Bearer ${k}`, ...headers }, ...(payload ? { payload } : {}) });
  const scans = () => new ScanRepository(pool);
  const work = (maxAttempts = 3) =>
    Promise.all(
      [1, 2, 3].map(async () => {
        const out = [];
        for (const job of await scans().claim(5, 60_000))
          out.push(
            await convert(job, {
              repo: scans(),
              storage,
              metrics: createMetrics(),
              log,
              maxBytes: 10_000_000,
              maxPoints: 50_000,
              level0: 1000,
              maxAttempts,
            }),
          );
        return out;
      }),
    ).then((r) => r.flat());

  /** Creates a scan, "uploads" the bytes as the browser would, and completes it. */
  const upload = async (file: Buffer, filename = "site.las", k = key) => {
    const created = await send("POST", "/v1/scans", { name: "Warehouse, level 2", filename, sizeBytes: file.length }, k);
    expect(created.statusCode).toBe(201);
    const { scan, upload } = created.json() as { scan: { id: number; format: "las" | "xyz" }; upload: { url: string } };
    expect(upload.url).toContain(sourceKey(scan.id, scan.format));
    storage.objects.set(sourceKey(scan.id, scan.format), file);
    const done = await send("POST", `/v1/scans/${scan.id}/complete`, undefined, k);
    expect(done.statusCode).toBe(200);
    return scan.id;
  };
  const share = async (id: number, body: object = {}) => {
    const r = await send("POST", `/v1/scans/${id}/shares`, body);
    expect(r.statusCode).toBe(201);
    return r.json() as { token: string; share: { id: number } };
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`CREATE DATABASE "${dbName}"`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 10 });
    // Teardown drops the database WITH (FORCE), which can end a client that is still closing.
    pool.on("error", () => {});
    await migrate(pool);
    build = (env = {}, isShuttingDown) =>
      buildApp({
        config: loadConfig({ DATABASE_URL: url.toString(), S3_BUCKET: "scans", LOG_LEVEL: "silent", MAX_UPLOAD_BYTES: "5000000", ...env }),
        pool,
        storage,
        ...(isShuttingDown ? { isShuttingDown } : {}),
      });
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("surveyor");
    otherKey = await keys.create("someone else");
  });
  beforeEach(() => {
    storage = new MemoryStorage();
    app = build();
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin?.end();
  });

  it("uploads, converts and serves a scan in levels, coarsest first", async () => {
    const id = await upload(writeLas(grid(120)));
    expect((await send("GET", `/v1/scans/${id}`)).json()).toMatchObject({ scan: { status: "queued" } });
    expect(await send("GET", `/v1/scans/${id}/view`)).toMatchObject({ statusCode: 409 });

    expect(await work()).toEqual(["ready"]);
    const scan = (await send("GET", `/v1/scans/${id}`)).json().scan;
    expect(scan).toMatchObject({ status: "ready", pointsIn: 14_400, pointsKept: 14_400, hasColor: true, error: null });
    expect(scan.levels.length).toBeGreaterThan(1);

    const view = (await send("GET", `/v1/scans/${id}/view`)).json().view;
    expect(view.levels[0]).toMatchObject({ count: scan.levels[0].count, url: expect.stringContaining(`scans/${id}/level-0.bin`) });
    expect(storage.objects.get(`scans/${id}/level-0.bin`)?.length).toBe(scan.levels[0].bytes);
  });

  it("checks the file before queueing it", async () => {
    expect((await send("POST", "/v1/scans", { name: "x", filename: "a.laz", sizeBytes: 10 })).json().error).toMatch(/LAZ/);
    expect(await send("POST", "/v1/scans", { name: "x", filename: "big.las", sizeBytes: 9_000_000 })).toMatchObject({ statusCode: 413 });
    expect(await send("POST", "/v1/scans", { name: "x", filename: "../../etc/a.las", sizeBytes: 10 })).toMatchObject({ statusCode: 400 });
    expect(await send("POST", "/v1/scans", { name: "", filename: "a.las", sizeBytes: 10 })).toMatchObject({ statusCode: 400 });

    const { scan } = (await send("POST", "/v1/scans", { name: "x", filename: "a.xyz", sizeBytes: 11 })).json();
    expect((await send("POST", `/v1/scans/${scan.id}/complete`)).statusCode).toBe(409);
    storage.objects.set(sourceKey(scan.id, "xyz"), Buffer.from("1 2 3"));
    expect((await send("POST", `/v1/scans/${scan.id}/complete`)).json().error).toMatch(/5 bytes, not the 11/);
    storage.objects.set(sourceKey(scan.id, "xyz"), Buffer.from("1 2 3\n4 5 6"));
    expect((await send("POST", `/v1/scans/${scan.id}/complete`)).json().scan.status).toBe("queued");
    // Completing twice changes nothing.
    expect((await send("POST", `/v1/scans/${scan.id}/complete`)).json().scan.status).toBe("queued");
    await work();
  });

  it("fails an unreadable file for good, with the reason", async () => {
    const id = await upload(Buffer.from("this is a pdf pretending to be a scan".padEnd(400)), "fake.las");
    expect(await work()).toEqual(["failed"]);
    expect((await send("GET", `/v1/scans/${id}`)).json().scan).toMatchObject({ status: "failed", error: expect.stringMatching(/LASF/) });
  });

  it("retries a storage outage with backoff, then gives up", async () => {
    const id = await upload(writeLas(grid(10)));
    storage.fail = 1;
    expect(await work()).toEqual(["retry"]);
    // Backing off: not claimable yet.
    expect(await work()).toEqual([]);
    await pool.query("UPDATE scans SET run_after = now() - interval '1 second' WHERE id = $1", [id]);
    storage.fail = 1;
    expect(await work(2)).toEqual(["failed"]);
    expect((await send("GET", `/v1/scans/${id}`)).json().scan.error).toMatch(/after 2 attempts/);
  });

  it("claims each scan once across workers, and again when a worker's lease runs out", async () => {
    const ids = await Promise.all([1, 2, 3, 4].map(() => upload(writeLas(grid(5)))));
    const claimed = (await Promise.all([1, 2, 3].map(() => scans().claim(2, 60_000)))).flat().map((j) => j.id);
    expect(claimed.sort()).toEqual(ids.sort());
    expect(await scans().claim(10, 60_000)).toEqual([]);
    await pool.query("UPDATE scans SET run_after = now() - interval '1 second' WHERE id = $1", [ids[0]]);
    expect((await scans().claim(10, 60_000)).map((j) => [j.id, j.attempts])).toEqual([[ids[0], 2]]);
    await pool.query("UPDATE scans SET status = 'failed' WHERE id = ANY($1)", [ids]);
  });

  it("shares a scan by link, counts views, and turns links off", async () => {
    const id = await upload(writeLas(grid(20)));
    await work();
    const { token, share: made } = await share(id, { label: "Client: Meyer GmbH" });
    expect(token).toMatch(/^[\w-]{43}$/);

    const open = await inject(app, `/v1/shared/${token}`);
    expect(open.statusCode).toBe(200);
    expect(open.headers["cache-control"]).toBe("no-store");
    expect(open.json().view).toMatchObject({ id, name: "Warehouse, level 2", pointsIn: 400 });
    await inject(app, `/v1/shared/${token}`);
    expect((await send("GET", `/v1/scans/${id}/shares`)).json().shares[0]).toMatchObject({
      id: made.id,
      views: 2,
      label: "Client: Meyer GmbH",
    });
    // The raw token is never listed.
    expect(JSON.stringify((await send("GET", `/v1/scans/${id}/shares`)).json())).not.toContain(token);

    expect((await send("DELETE", `/v1/shares/${made.id}`)).json().share.revokedAt).not.toBeNull();
    expect(await inject(app, `/v1/shared/${token}`)).toMatchObject({ statusCode: 404 });
  });

  it("gives one answer for expired, unknown, malformed and not-ready links", async () => {
    const id = await upload(writeLas(grid(5)));
    const early = await share(id);
    // Not converted yet.
    const notReady = await inject(app, `/v1/shared/${early.token}`);
    await work();
    const expired = await share(id, { expiresInDays: 1 });
    await pool.query("UPDATE shares SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.share.id]);
    const answers = await Promise.all(
      [`/v1/shared/${expired.token}`, `/v1/shared/${"A".repeat(43)}`, "/v1/shared/short"].map((u) => inject(app, u)),
    );
    for (const r of [notReady, ...answers]) expect(r).toMatchObject({ statusCode: 404, body: notReady.body });
    expect((await inject(app, `/v1/shared/${early.token}`)).statusCode).toBe(200);
  });

  it("keeps each key to its own scans and links", async () => {
    const id = await upload(writeLas(grid(5)));
    await work();
    const { share: mine } = await share(id);
    for (const [method, url] of [
      ["GET", `/v1/scans/${id}`],
      ["GET", `/v1/scans/${id}/view`],
      ["POST", `/v1/scans/${id}/complete`],
      ["POST", `/v1/scans/${id}/shares`],
      ["DELETE", `/v1/shares/${mine.id}`],
      ["DELETE", `/v1/scans/${id}`],
    ] as const)
      expect((await send(method, url, undefined, otherKey)).statusCode, `${method} ${url}`).toBe(404);
    expect((await send("GET", `/v1/scans/${id}/shares`, undefined, otherKey)).json().shares).toEqual([]);
    expect((await send("GET", "/v1/scans", undefined, otherKey)).json().scans.map((s: { id: number }) => s.id)).not.toContain(id);
    expect((await send("GET", "/v1/scans", undefined, "ss_not_a_key")).statusCode).toBe(401);
    expect((await inject(app, "/v1/scans")).statusCode).toBe(401);
  });

  it("deletes a scan's files and its links", async () => {
    const id = await upload(writeLas(grid(10)));
    await work();
    const { token } = await share(id);
    expect([...storage.objects.keys()].filter((k) => k.startsWith(`scans/${id}/`)).length).toBeGreaterThan(1);
    expect((await send("DELETE", `/v1/scans/${id}`)).statusCode).toBe(204);
    expect([...storage.objects.keys()].filter((k) => k.startsWith(`scans/${id}/`))).toEqual([]);
    expect((await send("GET", `/v1/scans/${id}`)).statusCode).toBe(404);
    expect((await inject(app, `/v1/shared/${token}`)).statusCode).toBe(404);
  });

  it("keeps the row when storage fails during a delete, so it can be deleted again", async () => {
    const id = await upload(writeLas(grid(5)));
    storage.fail = 1;
    expect((await send("DELETE", `/v1/scans/${id}`)).statusCode).toBe(500);
    expect((await send("GET", `/v1/scans/${id}`)).statusCode).toBe(200);
    expect((await send("DELETE", `/v1/scans/${id}`)).statusCode).toBe(204);
  });

  it("removes uploads that were never completed", async () => {
    const { scan } = (await send("POST", "/v1/scans", { name: "left", filename: "a.las", sizeBytes: 300 })).json();
    await pool.query("UPDATE scans SET created_at = now() - interval '2 days' WHERE id = $1", [scan.id]);
    expect(await scans().abandoned(24)).toEqual([scan.id]);
    await scans().drop(scan.id);
    expect((await send("GET", `/v1/scans/${scan.id}`)).statusCode).toBe(404);
  });

  it("replays a retried create with the same Idempotency-Key", async () => {
    const body = { name: "retry me", filename: "r.las", sizeBytes: 500 };
    const h = { "idempotency-key": "upload-0001-abcdef" };
    const a = await send("POST", "/v1/scans", body, key, h);
    const b = await send("POST", "/v1/scans", body, key, h);
    expect(b.json().scan.id).toBe(a.json().scan.id);
    expect((await send("POST", "/v1/scans", { ...body, name: "other" }, key, h)).statusCode).toBe(422);
  });

  it("pages the list with a capped limit", async () => {
    const all = (await send("GET", "/v1/scans?limit=2")).json();
    expect(all.scans).toHaveLength(2);
    expect(all.total).toBeGreaterThan(2);
    expect((await send("GET", `/v1/scans?limit=2&offset=2`)).json().scans[0].id).toBeLessThan(all.scans[1].id);
    expect((await send("GET", "/v1/scans?limit=1000")).statusCode).toBe(400);
  });

  it("limits share-link opens per address", async () => {
    app = build({ SHARED_RATE_LIMIT_PER_MINUTE: "3" });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await inject(app, `/v1/shared/${"B".repeat(43)}`)).statusCode);
    expect(codes).toEqual([404, 404, 404, 429, 429]);
  });

  it("is not ready when storage is down or while draining", async () => {
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    storage.fail = 1;
    expect((await inject(app, "/readyz")).statusCode).toBe(503);
    expect(
      (
        await inject(
          build({}, () => true),
          "/readyz",
        )
      ).json(),
    ).toEqual({ status: "shutting_down" });
    expect((await inject(app, "/metrics")).body).toContain('dependency_up{dependency="storage"} 0');
    expect((await inject(app, "/readyz")).statusCode).toBe(200);
    const metrics = (await inject(app, "/metrics")).body;
    expect(metrics).toContain('dependency_up{dependency="storage"} 1');
    expect(metrics).toContain("scan_uploads_total");
  });
});
