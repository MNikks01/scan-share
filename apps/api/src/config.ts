import { z } from "zod";

const ConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3000),
  WORKER_PORT: z.coerce.number().int().positive().default(9091),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  TRUST_PROXY: z.stringbool().default(false),
  /** Per API key, for new uploads and share links. */
  WRITE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
  /** Per address, for share links opened by anyone: guessing tokens is the abuse to slow down. */
  SHARED_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
  /** S3 or any S3-compatible store (MinIO in Compose). Credentials come from the usual AWS variables. */
  S3_BUCKET: z.string().min(3),
  S3_REGION: z.string().default("us-east-1"),
  /** The endpoint this service talks to, for MinIO and other S3-compatible stores; unset means AWS. */
  S3_ENDPOINT: z.url().optional(),
  /** The endpoint browsers reach, used in signed URLs when it differs from S3_ENDPOINT (MinIO inside Compose). */
  S3_PUBLIC_ENDPOINT: z.url().optional(),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  /** Static credentials; unset means the SDK's default chain (an instance or task role). */
  S3_ACCESS_KEY_ID: z.string().min(3).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(8).optional(),
  S3_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
  /** How long a signed upload or download URL works. */
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1_000)
    .default(500 * 1024 * 1024),
  /** A scan with more points is thinned evenly to this many, so the viewer stays fast on a laptop. */
  MAX_POINTS: z.coerce.number().int().min(1_000).max(20_000_000).default(3_000_000),
  /** Points in the coarsest level, which the viewer draws first; each finer level holds up to 4 times more. */
  LEVEL0_POINTS: z.coerce.number().int().min(1_000).default(50_000),
  /** An upload that was started but never completed is deleted after this. */
  UPLOAD_EXPIRY_HOURS: z.coerce.number().int().min(1).default(24),
  /** Scans converted at the same time; each holds its file in memory. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Server-side cap per SQL statement; a runaway query fails instead of holding a connection. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  /** Hard deadline for graceful shutdown before the process exits non-zero. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  /** Comma-separated browser origins allowed by CORS; unset means no cross-origin access. */
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  /** Error tracking is off unless a Sentry DSN is set. */
  SENTRY_DSN: z.url().optional(),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Release identifier for error tracking; CI sets it to the git SHA. */
  GIT_SHA: z.string().max(64).optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Compose passes unset optional variables as "", which must mean "not configured".
  const parsed = ConfigSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success) throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
