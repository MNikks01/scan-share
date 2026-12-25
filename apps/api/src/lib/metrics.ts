import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "prom-client";

/** Process, per-route latency, per-dependency health and worker metrics. One registry per process. */
export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status_code"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const dependencyUp = new Gauge({
    name: "dependency_up",
    help: "1 if the last call to the dependency succeeded",
    labelNames: ["dependency"],
    registers: [registry],
  });
  const dependencyLatency = new Histogram({
    name: "dependency_latency_seconds",
    help: "Latency of calls to a dependency",
    labelNames: ["dependency"],
    buckets: [0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30],
    registers: [registry],
  });

  /** Times a call to a dependency and records whether it worked. answered: an error that is a proper answer, such as "not found". */
  async function track<T>(dependency: string, fn: () => Promise<T>, answered: (err: unknown) => boolean = () => false): Promise<T> {
    const end = dependencyLatency.startTimer({ dependency });
    try {
      const result = await fn();
      dependencyUp.set({ dependency }, 1);
      return result;
    } catch (err) {
      dependencyUp.set({ dependency }, answered(err) ? 1 : 0);
      throw err;
    } finally {
      end();
    }
  }

  const uploads = new Counter({
    name: "scan_uploads_total",
    help: "Scans uploaded and queued for conversion, by format",
    labelNames: ["format"],
    registers: [registry],
  });
  const conversions = new Counter({
    name: "scan_conversions_total",
    help: "Scan conversions by outcome (ready, failed, retry)",
    labelNames: ["status"],
    registers: [registry],
  });
  const conversionSeconds = new Histogram({
    name: "scan_conversion_duration_seconds",
    help: "Time to convert one scan to levels of detail",
    buckets: [0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
    registers: [registry],
  });
  const pointsConverted = new Counter({
    name: "scan_points_total",
    help: "Points read from uploaded scans",
    registers: [registry],
  });
  const shareViews = new Counter({
    name: "share_views_total",
    help: "Share links opened, by outcome (ok, not_found)",
    labelNames: ["outcome"],
    registers: [registry],
  });
  const queueBacklog = new Gauge({
    name: "job_queue_backlog",
    help: "Work waiting for the worker, by queue (scans)",
    labelNames: ["queue"],
    registers: [registry],
  });
  const workerLastLoop = new Gauge({
    name: "worker_last_loop_timestamp_seconds",
    help: "Unix time the worker last completed a poll",
    registers: [registry],
  });

  return {
    registry,
    httpDuration,
    track,
    uploads,
    conversions,
    conversionSeconds,
    pointsConverted,
    shareViews,
    queueBacklog,
    workerLastLoop,
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
