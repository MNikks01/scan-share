import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { type Storage, tracked } from "./lib/storage.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { ScanRepository } from "./modules/scans/repository.js";
import { scanRoutes } from "./modules/scans/routes.js";
import { ShareRepository } from "./modules/shares/repository.js";
import { sharedRoutes, shareRoutes } from "./modules/shares/routes.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  storage: Storage;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, storage: raw, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const storage = tracked(raw, metrics.track);
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  // Per key, on writes: new uploads, links and deletes.
  const limit = perMinute(config.WRITE_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`);
  const idempotent = idempotency(pool);
  const shares = new ShareRepository(pool);

  app.use(healthRoutes({ metrics, isShuttingDown, checks: { postgres: () => pool.query("SELECT 1"), storage: () => raw.ping() } }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(sharedRoutes({ repo: shares, storage, metrics, limit: perMinute(config.SHARED_RATE_LIMIT_PER_MINUTE) }));
  app.use(
    scanRoutes({
      repo: new ScanRepository(pool),
      storage,
      metrics,
      authenticate,
      limit,
      idempotent,
      maxUploadBytes: config.MAX_UPLOAD_BYTES,
      urlTtlSeconds: config.SIGNED_URL_TTL_SECONDS,
    }),
  );
  app.use(shareRoutes({ repo: shares, authenticate, limit, idempotent }));
  return finish(app);
}
