import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { S3Storage, tracked } from "./lib/storage.js";
import { ScanRepository, scanPrefix } from "./modules/scans/repository.js";
import { convert } from "./modules/scans/service.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "scan-share-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const scans = new ScanRepository(pool);
const storage = tracked(new S3Storage(config), metrics.track);
const deps = {
  repo: scans,
  storage,
  metrics,
  log,
  maxBytes: config.MAX_UPLOAD_BYTES,
  maxPoints: config.MAX_POINTS,
  level0: config.LEVEL0_POINTS,
  maxAttempts: config.JOB_MAX_ATTEMPTS,
};
// Long enough for a large file to download, convert and upload; a crashed worker's scan is claimed again after it.
const leaseMs = 15 * 60_000;

let lastLoop = Date.now();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // A conversion runs on the loop's thread, so a big scan can hold it for a while: allow five minutes.
    const stalled = Date.now() - lastLoop > Math.max(300_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.on("error", (err) => {
  log.fatal({ err }, "worker health server failed to start");
  process.exit(1);
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and let the current conversions finish; one cut off by the deadline is claimed again after its lease.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

let wake = () => {};
function start(p: Promise<unknown>, what: object) {
  const t = p
    .then(() => undefined)
    .catch((err: unknown) => log.error({ err, ...what }, "conversion crashed; it is claimed again after its lease"))
    .finally(() => {
      inFlight.delete(t);
      wake();
    });
  inFlight.add(t);
}

let lastSweep = 0;
let lastBacklog = 0;

async function tick() {
  const free = config.WORKER_CONCURRENCY - inFlight.size;
  const jobs = free > 0 && !stop.signal.aborted ? await scans.claim(free, leaseMs) : [];
  for (const job of jobs) start(convert(job, deps), { scanId: job.id });
  if (Date.now() - lastSweep >= 3_600_000) {
    lastSweep = Date.now();
    // Uploads started and never finished: their files (if any) and rows go.
    for (const id of await scans.abandoned(config.UPLOAD_EXPIRY_HOURS)) {
      await storage.removePrefix(scanPrefix(id));
      await scans.drop(id);
      log.info({ scanId: id }, "removed an upload that was never completed");
    }
  }
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    metrics.queueBacklog.set({ queue: "scans" }, await scans.backlog());
  }
  return jobs.length;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;
