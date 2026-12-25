import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { Metrics } from "../../lib/metrics.js";
import { IdParams } from "../../lib/params.js";
import type { Storage } from "../../lib/storage.js";
import { NewShare } from "../scans/schemas.js";
import { viewOf } from "../scans/service.js";
import { type ShareRepository, TOKEN } from "./repository.js";

const TokenParams = z.object({ token: z.string() });

export function shareRoutes(deps: {
  repo: ShareRepository;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
}): Router {
  const { repo, authenticate } = deps;
  const router = Router();
  const key = (res: express.Response) => res.locals.apiKeyId!;

  router.post("/v1/scans/:id/shares", authenticate, deps.limit, express.json({ limit: "10kb" }), deps.idempotent, async (req, res) => {
    const made = await repo.create(key(res), IdParams.parse(req.params).id, NewShare.parse(req.body ?? {}));
    if (!made) return void res.status(404).json({ error: "Scan not found" });
    res.status(201).json(made);
  });

  router.get("/v1/scans/:id/shares", authenticate, async (req, res) => {
    res.json({ shares: await repo.list(key(res), IdParams.parse(req.params).id) });
  });

  router.delete("/v1/shares/:id", authenticate, deps.limit, async (req, res) => {
    const share = await repo.revoke(key(res), IdParams.parse(req.params).id);
    if (!share) return void res.status(404).json({ error: "Share not found" });
    res.json({ share });
  });

  return router;
}

/** The public side of a link: no API key, limited per address because tokens are what a guesser would try. */
export function sharedRoutes(deps: { repo: ShareRepository; storage: Storage; metrics: Metrics; limit: RequestHandler }): Router {
  const router = Router();
  router.get("/v1/shared/:token", deps.limit, async (req, res) => {
    const { token } = TokenParams.parse(req.params);
    const opened = TOKEN.test(token) ? await deps.repo.open(token) : undefined;
    deps.metrics.shareViews.inc({ outcome: opened ? "ok" : "not_found" });
    // One answer for unknown, revoked, expired and not-ready links.
    if (!opened) return void res.status(404).json({ error: "This link does not work: it may have expired or been turned off" });
    res.set("cache-control", "no-store").json({ view: await viewOf(opened.scan, deps.storage), expiresAt: opened.expiresAt });
  });
  return router;
}
