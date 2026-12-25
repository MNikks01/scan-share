import express, { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { Storage } from "../../lib/storage.js";
import { formatOf } from "./formats.js";
import { type ScanRepository, scanPrefix, sourceKey } from "./repository.js";
import { NewScan } from "./schemas.js";
import { viewOf } from "./service.js";

export function scanRoutes(deps: {
  repo: ScanRepository;
  storage: Storage;
  metrics: Metrics;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
  maxUploadBytes: number;
  urlTtlSeconds: number;
}): Router {
  const { repo, storage, authenticate } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });
  const key = (res: express.Response) => res.locals.apiKeyId!;

  // Step 1 of an upload: the scan is recorded and the browser gets a signed URL to PUT the file straight to storage.
  router.post("/v1/scans", authenticate, deps.limit, json, deps.idempotent, async (req, res) => {
    const body = NewScan.parse(req.body);
    const format = formatOf(body.filename);
    if (typeof format !== "string") return void res.status(422).json({ error: format.refused });
    if (body.sizeBytes > deps.maxUploadBytes)
      return void res
        .status(413)
        .json({ error: `the file is ${body.sizeBytes} bytes; the most this service takes is ${deps.maxUploadBytes}` });
    const scan = await repo.create(key(res), { ...body, format });
    const url = await storage.uploadUrl(sourceKey(scan.id, format));
    res.status(201).json({ scan, upload: { method: "PUT", url, expiresAt: new Date(Date.now() + deps.urlTtlSeconds * 1000) } });
  });

  router.get("/v1/scans", authenticate, async (req, res) => {
    const q = PageQuery.parse(req.query);
    res.json({ ...(await repo.list(key(res), q.limit, q.offset)), limit: q.limit, offset: q.offset });
  });

  router.get("/v1/scans/:id", authenticate, async (req, res) => {
    const scan = await repo.get(key(res), IdParams.parse(req.params).id);
    if (!scan) return void res.status(404).json({ error: "Scan not found" });
    res.json({ scan });
  });

  // Step 2: the browser says the PUT finished. The file must be there, at the size declared, before it is queued.
  router.post("/v1/scans/:id/complete", authenticate, async (req, res) => {
    const scan = await repo.get(key(res), IdParams.parse(req.params).id);
    if (!scan) return void res.status(404).json({ error: "Scan not found" });
    if (scan.status !== "uploading") return void res.json({ scan });
    const size = await storage.size(sourceKey(scan.id, scan.format));
    if (size === undefined) return void res.status(409).json({ error: "the file has not been uploaded yet" });
    if (size !== scan.sizeBytes)
      return void res
        .status(422)
        .json({ error: `the uploaded file is ${size} bytes, not the ${scan.sizeBytes} declared: upload it again` });
    const queued = await repo.queue(key(res), scan.id);
    if (queued) deps.metrics.uploads.inc({ format: scan.format });
    res.json({ scan: queued ?? (await repo.get(key(res), scan.id)) });
  });

  router.get("/v1/scans/:id/view", authenticate, async (req, res) => {
    const scan = await repo.get(key(res), IdParams.parse(req.params).id);
    if (!scan) return void res.status(404).json({ error: "Scan not found" });
    if (scan.status !== "ready") return void res.status(409).json({ error: `the scan is ${scan.status}, not ready to view` });
    res.json({ view: await viewOf(scan, storage) });
  });

  // Files first, then the row: a failed delete leaves the scan listed, so it can be deleted again.
  router.delete("/v1/scans/:id", authenticate, deps.limit, async (req, res) => {
    const scan = await repo.get(key(res), IdParams.parse(req.params).id);
    if (!scan) return void res.status(404).json({ error: "Scan not found" });
    await storage.removePrefix(scanPrefix(scan.id));
    await repo.remove(key(res), scan.id);
    res.status(204).end();
  });

  return router;
}
