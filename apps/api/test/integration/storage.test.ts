import { describe, expect, it } from "vitest";
import { S3Storage, TooLarge } from "../../src/lib/storage.js";

// Runs against a real S3-compatible store (SeaweedFS in CI and Compose) when S3_TEST_ENDPOINT is set.
const endpoint = process.env.S3_TEST_ENDPOINT;

describe.skipIf(!endpoint)("S3Storage (real S3-compatible store)", () => {
  const storage = new S3Storage({
    S3_BUCKET: `scanshare-test-${Date.now()}`,
    S3_REGION: "us-east-1",
    S3_ENDPOINT: endpoint,
    S3_PUBLIC_ENDPOINT: endpoint,
    S3_FORCE_PATH_STYLE: true,
    S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID ?? "scanshare",
    S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY ?? "scanshare-secret-123",
    S3_TIMEOUT_MS: 10_000,
    SIGNED_URL_TTL_SECONDS: 60,
  });

  it("uploads by signed URL, reads, lists and deletes", async () => {
    expect(await storage.ensureBucket()).toBe(true);
    expect(await storage.ensureBucket()).toBe(false);
    await storage.ping();

    const put = await fetch(await storage.uploadUrl("scans/1/source.xyz"), { method: "PUT", body: "1 2 3\n" });
    expect(put.status).toBe(200);
    expect(await storage.size("scans/1/source.xyz")).toBe(6);
    expect(await storage.size("scans/1/missing")).toBeUndefined();
    expect((await storage.read("scans/1/source.xyz", 100)).toString()).toBe("1 2 3\n");
    await expect(storage.read("scans/1/source.xyz", 3)).rejects.toBeInstanceOf(TooLarge);

    await storage.write("scans/1/level-0.bin", Buffer.alloc(24, 1), "application/octet-stream");
    const got = await fetch(await storage.downloadUrl("scans/1/level-0.bin"));
    expect(Buffer.from(await got.arrayBuffer()).length).toBe(24);
    // A signed URL for one key does not open another.
    const forged = (await storage.downloadUrl("scans/1/level-0.bin")).replace("level-0", "source");
    expect((await fetch(forged)).status).toBe(403);

    await storage.write("scans/10/level-0.bin", Buffer.alloc(3), "application/octet-stream");
    await storage.removePrefix("scans/1/");
    expect(await storage.size("scans/1/source.xyz")).toBeUndefined();
    expect(await storage.size("scans/10/level-0.bin")).toBe(3);
    await storage.removePrefix("scans/");
  });
});
