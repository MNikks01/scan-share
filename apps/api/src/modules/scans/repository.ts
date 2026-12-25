import type pg from "pg";
import type { Format } from "./formats.js";
import type { Bounds } from "./lod.js";

export type ScanStatus = "uploading" | "queued" | "converting" | "ready" | "failed";
export interface LevelInfo {
  count: number;
  bytes: number;
}
export interface Scan {
  id: number;
  name: string;
  filename: string;
  format: Format;
  sizeBytes: number;
  status: ScanStatus;
  error: string | null;
  pointsIn: number | null;
  pointsKept: number | null;
  hasColor: boolean | null;
  bounds: Bounds | null;
  center: [number, number, number] | null;
  levels: LevelInfo[] | null;
  createdAt: Date;
  readyAt: Date | null;
}
export interface Job {
  id: number;
  format: Format;
  sizeBytes: number;
  attempts: number;
}
export interface Converted {
  pointsIn: number;
  pointsKept: number;
  hasColor: boolean;
  bounds: Bounds;
  center: [number, number, number];
  levels: LevelInfo[];
}

interface ScanRow {
  id: string;
  name: string;
  filename: string;
  format: Format;
  size_bytes: string;
  status: ScanStatus;
  error: string | null;
  points_in: string | null;
  points_kept: string | null;
  has_color: boolean | null;
  bounds: Bounds | null;
  center: [number, number, number] | null;
  levels: LevelInfo[] | null;
  created_at: Date;
  ready_at: Date | null;
}

const COLUMNS =
  "id, name, filename, format, size_bytes, status, error, points_in, points_kept, has_color, bounds, center, levels, created_at, ready_at";
const num = (v: string | null) => (v === null ? null : Number(v));
const toScan = (r: ScanRow): Scan => ({
  id: Number(r.id),
  name: r.name,
  filename: r.filename,
  format: r.format,
  sizeBytes: Number(r.size_bytes),
  status: r.status,
  error: r.error,
  pointsIn: num(r.points_in),
  pointsKept: num(r.points_kept),
  hasColor: r.has_color,
  bounds: r.bounds,
  center: r.center,
  levels: r.levels,
  createdAt: r.created_at,
  readyAt: r.ready_at,
});

/** Where a scan's files live in object storage. */
export const sourceKey = (id: number, format: Format) => `scans/${id}/source.${format}`;
export const levelKey = (id: number, level: number) => `scans/${id}/level-${level}.bin`;
export const scanPrefix = (id: number) => `scans/${id}/`;

export class ScanRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(keyId: number, s: { name: string; filename: string; format: Format; sizeBytes: number }) {
    const { rows } = await this.pool.query<ScanRow>(
      `INSERT INTO scans (api_key_id, name, filename, format, size_bytes) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [keyId, s.name, s.filename, s.format, s.sizeBytes],
    );
    return toScan(rows[0]!);
  }

  /** The caller's scan, or undefined when it does not exist or belongs to another key. */
  async get(keyId: number, id: number) {
    const { rows } = await this.pool.query<ScanRow>(`SELECT ${COLUMNS} FROM scans WHERE id = $1 AND api_key_id = $2`, [id, keyId]);
    return rows[0] ? toScan(rows[0]) : undefined;
  }

  async list(keyId: number, limit: number, offset: number) {
    const { rows } = await this.pool.query<ScanRow & { total: string }>(
      `SELECT ${COLUMNS}, count(*) OVER () AS total FROM scans WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [keyId, limit, offset],
    );
    return { scans: rows.map(toScan), total: Number(rows[0]?.total ?? 0) };
  }

  /** Moves an upload to the queue. Only an 'uploading' scan moves, so a repeated call does nothing. */
  async queue(keyId: number, id: number) {
    const { rows } = await this.pool.query<ScanRow>(
      `UPDATE scans SET status = 'queued', uploaded_at = now(), run_after = NULL
        WHERE id = $1 AND api_key_id = $2 AND status = 'uploading' RETURNING ${COLUMNS}`,
      [id, keyId],
    );
    return rows[0] ? toScan(rows[0]) : undefined;
  }

  async remove(keyId: number, id: number) {
    const { rowCount } = await this.pool.query("DELETE FROM scans WHERE id = $1 AND api_key_id = $2", [id, keyId]);
    return (rowCount ?? 0) > 0;
  }

  /**
   * Claims scans to convert: queued ones whose backoff has passed, and conversions whose worker stopped renewing the
   * lease. SKIP LOCKED keeps two workers off the same scan.
   */
  async claim(limit: number, leaseMs: number) {
    const { rows } = await this.pool.query<{ id: string; format: Format; size_bytes: string; attempts: number }>(
      `UPDATE scans SET status = 'converting', attempts = attempts + 1, run_after = now() + make_interval(secs => $2 / 1000.0)
        WHERE id IN (
          SELECT id FROM scans WHERE status IN ('queued', 'converting') AND (run_after IS NULL OR run_after <= now())
          ORDER BY run_after NULLS FIRST, id LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, format, size_bytes, attempts`,
      [limit, leaseMs],
    );
    return rows.map((r): Job => ({ id: Number(r.id), format: r.format, sizeBytes: Number(r.size_bytes), attempts: r.attempts }));
  }

  async ready(id: number, c: Converted) {
    await this.pool.query(
      `UPDATE scans SET status = 'ready', error = NULL, run_after = NULL, ready_at = now(), points_in = $2, points_kept = $3,
              has_color = $4, bounds = $5, center = $6, levels = $7
        WHERE id = $1 AND status = 'converting'`,
      [id, c.pointsIn, c.pointsKept, c.hasColor, JSON.stringify(c.bounds), JSON.stringify(c.center), JSON.stringify(c.levels)],
    );
  }

  async failed(id: number, error: string) {
    await this.pool.query("UPDATE scans SET status = 'failed', error = $2, run_after = NULL WHERE id = $1 AND status = 'converting'", [
      id,
      error.slice(0, 500),
    ]);
  }

  /** Puts a conversion that hit a passing error back in the queue, to run again after the backoff. */
  async retryLater(id: number, afterMs: number) {
    await this.pool.query(
      "UPDATE scans SET status = 'queued', run_after = now() + make_interval(secs => $2 / 1000.0) WHERE id = $1 AND status = 'converting'",
      [id, afterMs],
    );
  }

  /** Uploads started but never completed before the cutoff, with their storage prefixes, oldest first. */
  async abandoned(olderThanHours: number, limit = 100) {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM scans WHERE status = 'uploading' AND created_at < now() - make_interval(hours => $1) ORDER BY created_at LIMIT $2`,
      [olderThanHours, limit],
    );
    return rows.map((r) => Number(r.id));
  }

  async drop(id: number) {
    await this.pool.query("DELETE FROM scans WHERE id = $1 AND status = 'uploading'", [id]);
  }

  async backlog() {
    const { rows } = await this.pool.query<{ n: string }>("SELECT count(*) AS n FROM scans WHERE status IN ('queued', 'converting')");
    return Number(rows[0]!.n);
  }
}
