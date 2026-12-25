import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const STATUSES = ["uploading", "queued", "converting", "ready", "failed"] as const;
export type Status = (typeof STATUSES)[number];
const ScanSchema = z.object({
  id: z.number(),
  name: z.string(),
  filename: z.string(),
  format: z.enum(["las", "xyz"]),
  sizeBytes: z.number(),
  status: z.enum(STATUSES),
  error: z.string().nullable(),
  pointsIn: z.number().nullable(),
  pointsKept: z.number().nullable(),
  hasColor: z.boolean().nullable(),
  bounds: z.object({ min: Vec3, max: Vec3 }).nullable(),
  createdAt: z.string(),
  readyAt: z.string().nullable(),
});
export type Scan = z.infer<typeof ScanSchema>;
export const ScanListSchema = z.object({ scans: z.array(ScanSchema), total: z.number() });
export const ScanOneSchema = z.object({ scan: ScanSchema });

const ViewSchema = z.object({
  id: z.number(),
  name: z.string(),
  pointsIn: z.number(),
  pointsKept: z.number(),
  hasColor: z.boolean(),
  bounds: z.object({ min: Vec3, max: Vec3 }),
  center: Vec3,
  levels: z.array(z.object({ count: z.number(), bytes: z.number(), url: z.url() })).min(1),
});
export type View = z.infer<typeof ViewSchema>;
export const ViewOneSchema = z.object({ view: ViewSchema });
export const SharedSchema = z.object({ view: ViewSchema, expiresAt: z.string().nullable() });

const ShareSchema = z.object({
  id: z.number(),
  label: z.string().nullable(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  views: z.number(),
  lastViewedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Share = z.infer<typeof ShareSchema>;
export const ShareListSchema = z.object({ shares: z.array(ShareSchema) });
export const ShareMadeSchema = z.object({ share: ShareSchema, token: z.string() });
export const UploadStartedSchema = z.object({ scan: ScanSchema, upload: z.object({ method: z.literal("PUT"), url: z.url() }) });

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  // Long enough for a delete that removes a large scan's files.
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  fetchImpl: typeof fetch = fetch,
  headers: Record<string, string> = {},
): Promise<T | null> {
  const res = await call(path, { headers }, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

type Written = { ok: true; data: unknown } | { ok: false; error: string };
export const apiPost = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("POST", path, body, fetchImpl);
export const apiPut = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("PUT", path, body, fetchImpl);
export const apiDelete = (path: string, fetchImpl: typeof fetch = fetch) => send("DELETE", path, undefined, fetchImpl);

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(method: "POST" | "PUT" | "DELETE", path: string, body: unknown, fetchImpl: typeof fetch): Promise<Written> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "thresholdHours: Too small".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
