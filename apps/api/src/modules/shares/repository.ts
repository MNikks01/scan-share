import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Scan } from "../scans/repository.js";

export interface Share {
  id: number;
  scanId: number;
  label: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  views: number;
  lastViewedAt: Date | null;
  createdAt: Date;
}
interface ShareRow {
  id: string;
  scan_id: string;
  label: string | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  views: number;
  last_viewed_at: Date | null;
  created_at: Date;
}
const COLUMNS = "id, scan_id, label, expires_at, revoked_at, views, last_viewed_at, created_at";
const toShare = (r: ShareRow): Share => ({
  id: Number(r.id),
  scanId: Number(r.scan_id),
  label: r.label,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
  views: r.views,
  lastViewedAt: r.last_viewed_at,
  createdAt: r.created_at,
});

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
/** 32 random bytes: far too many to guess, so the link itself is the permission to view. */
export const newToken = () => randomBytes(32).toString("base64url");
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export class ShareRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** A link to the caller's scan, or undefined when the scan is not theirs. The raw token is returned only here. */
  async create(keyId: number, scanId: number, s: { label: string | null; expiresInDays: number | null }) {
    const token = newToken();
    const { rows } = await this.pool.query<ShareRow>(
      `INSERT INTO shares (scan_id, token_hash, label, expires_at)
         SELECT id, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END
           FROM scans WHERE id = $1 AND api_key_id = $2
       RETURNING ${COLUMNS}`,
      [scanId, keyId, hashToken(token), s.label, s.expiresInDays],
    );
    return rows[0] ? { share: toShare(rows[0]), token } : undefined;
  }

  async list(keyId: number, scanId: number) {
    const { rows } = await this.pool.query<ShareRow>(
      `SELECT ${COLUMNS.split(", ")
        .map((c) => `sh.${c}`)
        .join(", ")} FROM shares sh JOIN scans s ON s.id = sh.scan_id
        WHERE sh.scan_id = $1 AND s.api_key_id = $2 ORDER BY sh.id DESC LIMIT 100`,
      [scanId, keyId],
    );
    return rows.map(toShare);
  }

  async revoke(keyId: number, id: number) {
    const { rows } = await this.pool.query<ShareRow>(
      `UPDATE shares sh SET revoked_at = coalesce(sh.revoked_at, now()) FROM scans s
        WHERE sh.id = $1 AND s.id = sh.scan_id AND s.api_key_id = $2
        RETURNING ${COLUMNS.split(", ")
          .map((c) => `sh.${c}`)
          .join(", ")}`,
      [id, keyId],
    );
    return rows[0] ? toShare(rows[0]) : undefined;
  }

  /**
   * The scan behind a working link, counting the view. A revoked, expired or unknown link and a scan that is not ready
   * all give undefined, so a guesser learns nothing about which links exist.
   */
  async open(
    token: string,
  ): Promise<
    | { scan: Pick<Scan, "id" | "name" | "pointsIn" | "pointsKept" | "hasColor" | "bounds" | "center" | "levels">; expiresAt: Date | null }
    | undefined
  > {
    const { rows } = await this.pool.query<{
      id: string;
      name: string;
      points_in: string;
      points_kept: string;
      has_color: boolean;
      bounds: Scan["bounds"];
      center: Scan["center"];
      levels: Scan["levels"];
      expires_at: Date | null;
    }>(
      `UPDATE shares sh SET views = views + 1, last_viewed_at = now() FROM scans s
        WHERE sh.token_hash = $1 AND s.id = sh.scan_id AND sh.revoked_at IS NULL
          AND (sh.expires_at IS NULL OR sh.expires_at > now()) AND s.status = 'ready'
        RETURNING s.id, s.name, s.points_in, s.points_kept, s.has_color, s.bounds, s.center, s.levels, sh.expires_at`,
      [hashToken(token)],
    );
    const r = rows[0];
    if (!r) return undefined;
    return {
      scan: {
        id: Number(r.id),
        name: r.name,
        pointsIn: Number(r.points_in),
        pointsKept: Number(r.points_kept),
        hasColor: r.has_color,
        bounds: r.bounds,
        center: r.center,
        levels: r.levels,
      },
      expiresAt: r.expires_at,
    };
  }
}
