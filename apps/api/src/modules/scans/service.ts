import type { Logger } from "pino";
import type { Metrics } from "../../lib/metrics.js";
import { type Storage, TooLarge } from "../../lib/storage.js";
import { FormatError, parseLas, parseXyz } from "./formats.js";
import { buildLod } from "./lod.js";
import { type Job, levelKey, type Scan, type ScanRepository, sourceKey } from "./repository.js";

export interface ConvertDeps {
  repo: ScanRepository;
  storage: Storage;
  metrics: Metrics;
  log: Logger;
  maxBytes: number;
  maxPoints: number;
  level0: number;
  maxAttempts: number;
}

/**
 * Reads an uploaded scan, splits it into levels of detail and stores them. A file that cannot be read fails for good
 * with a message for the uploader; a storage or other passing error is retried with backoff, up to maxAttempts.
 */
export async function convert(job: Job, d: ConvertDeps): Promise<"ready" | "failed" | "retry"> {
  const end = d.metrics.conversionSeconds.startTimer();
  try {
    const raw = await d.storage.read(sourceKey(job.id, job.format), d.maxBytes);
    const points = job.format === "las" ? parseLas(raw, d.maxPoints) : parseXyz(raw.toString("utf8"), d.maxPoints);
    const lod = buildLod(points, d.level0);
    for (const [i, level] of lod.levels.entries()) await d.storage.write(levelKey(job.id, i), level.data, "application/octet-stream");
    await d.repo.ready(job.id, {
      pointsIn: lod.pointsIn,
      pointsKept: lod.pointsKept,
      hasColor: lod.hasColor,
      bounds: lod.bounds,
      center: lod.center,
      levels: lod.levels.map((l) => ({ count: l.count, bytes: l.data.length })),
    });
    d.metrics.pointsConverted.inc(lod.pointsIn);
    d.log.info({ scanId: job.id, points: lod.pointsIn, kept: lod.pointsKept, levels: lod.levels.length }, "scan converted");
    return done("ready");
  } catch (err) {
    if (err instanceof FormatError || err instanceof TooLarge) {
      await d.repo.failed(job.id, err.message);
      d.log.info({ scanId: job.id, reason: err.message }, "scan could not be read");
      return done("failed");
    }
    if (job.attempts >= d.maxAttempts) {
      d.log.error({ err, scanId: job.id }, "scan conversion failed for good");
      await d.repo.failed(job.id, `conversion failed after ${job.attempts} attempts; upload the file again`);
      return done("failed");
    }
    d.log.warn({ err, scanId: job.id, attempt: job.attempts }, "scan conversion failed; retrying");
    await d.repo.retryLater(job.id, 5_000 * 2 ** job.attempts);
    return done("retry");
  } finally {
    end();
  }

  function done(status: "ready" | "failed" | "retry") {
    d.metrics.conversions.inc({ status });
    return status;
  }
}

/** What a viewer needs for a ready scan: its size and frame, and a short-lived URL per level, coarsest first. */
export async function viewOf(
  scan: Pick<Scan, "id" | "name" | "pointsIn" | "pointsKept" | "hasColor" | "bounds" | "center" | "levels">,
  storage: Storage,
) {
  return {
    id: scan.id,
    name: scan.name,
    pointsIn: scan.pointsIn,
    pointsKept: scan.pointsKept,
    hasColor: scan.hasColor,
    bounds: scan.bounds,
    center: scan.center,
    levels: await Promise.all((scan.levels ?? []).map(async (l, i) => ({ ...l, url: await storage.downloadUrl(levelKey(scan.id, i)) }))),
  };
}
