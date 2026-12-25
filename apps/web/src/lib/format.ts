import type { Status } from "./api";

/** "2026-12-22T09:00:00Z" as "22 Dec 2026, 09:00 UTC", so the server and the browser agree. */
export const when = (iso: string) =>
  `${new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} UTC`;

/** 1 point, 2.4 million points. */
export const points = (n: number) =>
  n >= 1e6
    ? `${(n / 1e6).toLocaleString("en-GB", { maximumFractionDigits: 1 })} million points`
    : `${n.toLocaleString("en-GB")} ${n === 1 ? "point" : "points"}`;

/** File sizes in binary units, as file browsers show them: 1.5 MB. */
export function bytes(n: number) {
  const units = ["bytes", "KB", "MB", "GB"];
  let i = 0;
  for (; n >= 1024 && i < units.length - 1; i++) n /= 1024;
  return `${i === 0 ? n : n.toLocaleString("en-GB", { maximumFractionDigits: 1 })} ${units[i]}`;
}

/** The scan's footprint, in the file's own units (metres for nearly every survey): "42 × 18 × 6 m". */
export const extent = (b: { min: [number, number, number]; max: [number, number, number] }) =>
  b.max.map((v, i) => Math.round(v - b.min[i]!).toLocaleString("en-GB")).join(" × ") + " m";

export const STATUS_TEXT: Record<Status, string> = {
  uploading: "Uploading",
  queued: "Waiting to convert",
  converting: "Converting",
  ready: "Ready",
  failed: "Failed",
};
export const STATUS_TONE = {
  uploading: "neutral",
  queued: "neutral",
  converting: "warn",
  ready: "good",
  failed: "bad",
} as const satisfies Record<Status, string>;
