import { z } from "zod";
import { line } from "../../lib/params.js";

export const NewScan = z.object({
  name: line(120),
  // A plain file name: no folders, so it cannot steer the storage key (the key is built from the scan id anyway).
  filename: line(200).regex(/^[^/\\]+$/, "must be a file name without folders"),
  sizeBytes: z.number().int().positive(),
});
export const NewShare = z.object({
  label: line(80).nullable().default(null),
  expiresInDays: z.number().int().min(1).max(365).nullable().default(null),
});
