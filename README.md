# Scan Share

Upload a laser scan and share it as a link: whoever opens it orbits the point cloud in their browser, with nothing to install and no account. Built for small survey firms that hand a client a 300 MB file today. The file goes from the browser straight to object storage, a worker splits it into levels of detail, and the viewer streams the coarsest level first, so a 3-million-point scan appears in a second and fills in as the rest arrives.

![scan-share demo](docs/demo.gif)

## Features

- **Upload straight to storage:** the browser PUTs the file to a signed S3 URL, so large scans never pass through the app. The API checks the file is there, at the size declared, before it is queued.
- **LAS and XYZ:** LAS 1.0 to 1.4 (point formats 0 to 10, 8- or 16-bit colour) and text `x y z [r g b]`. Every offset and count in a LAS header is checked against the file's length, so a broken or hostile file fails with a reason instead of reading past the end. LAZ and E57 are refused with what to export instead.
- **Levels of detail:** points are shuffled with a seeded generator, then placed in levels on grids that halve each time: 50,000 points spread evenly over the scan, then up to 4 times more at each level. A file with more than `MAX_POINTS` (3 million) is sampled evenly to it while it is read, so memory stays bounded.
- **Viewer:** three.js, Z-up, orbit, zoom and pan, point size, colour from the scan or by height. Positions are stored relative to the scan's centre, so survey coordinates (512,000 m east) keep millimetre precision in float32.
- **Share links:** a 32-byte random token, stored only as its SHA-256 hash and shown once. A link can expire (7, 30, 90 days or never), be turned off, and counts its views. An unknown, expired, turned-off and not-yet-ready link all get the same 404.
- **Delete:** removes the scan's files, then its row and links.

| Method | Path                              | Auth | What it does                                                                                       |
| ------ | --------------------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| POST   | `/v1/scans`                       | key  | `{name, filename, sizeBytes}`: record a scan, get a signed upload URL. `Idempotency-Key` supported |
| POST   | `/v1/scans/:id/complete`          | key  | the upload finished: check the file and queue it                                                   |
| GET    | `/v1/scans`                       | key  | your scans, `limit` (up to 100) and `offset`                                                       |
| GET    | `/v1/scans/:id`                   | key  | one scan: status, the reason if it failed, points, bounds, levels                                  |
| GET    | `/v1/scans/:id/view`              | key  | a ready scan with a signed URL per level                                                           |
| DELETE | `/v1/scans/:id`                   | key  | delete the scan, its files and links                                                               |
| POST   | `/v1/scans/:id/shares`            | key  | `{label, expiresInDays}`: make a link; returns its token once. `Idempotency-Key` supported         |
| GET    | `/v1/scans/:id/shares`            | key  | the scan's links with views, never their tokens                                                    |
| DELETE | `/v1/shares/:id`                  | key  | turn a link off                                                                                    |
| GET    | `/v1/shared/:token`               | none | what the viewer needs, for a working link                                                          |
| GET    | `/healthz`, `/readyz`, `/metrics` | none | liveness, readiness (Postgres and storage reachable, not draining), Prometheus                     |

The web app (port 3001) has the scan list with upload, a page per scan with the viewer and its links, and the public page `/s/<token>`. It calls the API server-side with `WEB_API_KEY`, so the key never reaches a browser; the browser only ever gets signed URLs for one file each.

**Frontend:** built, because the viewer is the product. A surveyor's client opens a link and needs to see the scan; an API alone would not show anything.

## Run

```bash
cp .env.example .env           # set POSTGRES_PASSWORD, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY
docker compose up -d --wait    # Postgres, SeaweedFS (S3), bucket set-up, API :3000, worker, web :3001
echo "WEB_API_KEY=$(docker compose exec -T api node dist/keys.js web)" >> .env
docker compose up -d --wait web
node apps/api/demo/make-scan.mjs warehouse.las   # a made-up 2.8-million-point warehouse to upload at http://localhost:3001
```

`scripts/smoke.sh http://localhost:3000 <key>` runs the whole flow from the command line. For development: `pnpm install`, `pnpm test` (integration tests need `DATABASE_URL`; the storage adapter test needs `S3_TEST_ENDPOINT`), `pnpm --filter @scan-share/web e2e` against a running stack.

On AWS: leave `S3_ENDPOINT` empty, set `S3_FORCE_PATH_STYLE=false`, use a role instead of keys, and give the bucket a CORS rule allowing `PUT` and `GET` from the web app's origin (SeaweedFS in Compose allows any origin).

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, AWS SDK v3 (S3)
  src/modules/scans/     formats.ts (LAS and XYZ readers), lod.ts (levels of detail), service.ts (conversion, view),
                         repository, routes, schemas
  src/modules/shares/    links: tokens, expiry, views; the public route
  src/modules/auth/, health/
  src/lib/storage.ts     the Storage interface, S3Storage, and per-call dependency metrics
  src/worker.ts          claims and converts scans, removes abandoned uploads
  src/storage-init.ts    creates the bucket on a local stack
  demo/make-scan.mjs     a seeded, made-up warehouse scan
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), three.js viewer; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests and every API response the web app reads, down to the length of a level's centre and bounds.

**Operations:**

- **Queue:** scans are claimed with `FOR UPDATE SKIP LOCKED`, so workers never convert the same scan twice. A claim is a 15-minute lease: a worker that dies mid-conversion leaves the scan to be claimed again. A file that cannot be read fails at once with its reason. A storage or other passing error is retried with backoff (10 s, then 20 s), 3 attempts in all.
- **Memory:** a worker reads one file whole (up to `MAX_UPLOAD_BYTES`, 500 MB) and keeps at most `MAX_POINTS` points. Compose gives it 2 GB and one conversion at a time; scale with more workers.
- **Clean-up:** uploads started and never completed are deleted after 24 hours (`UPLOAD_EXPIRY_HOURS`), files and row.
- **Time limits:** S3 calls have a 30 s request timeout and 3 attempts; Postgres has a statement timeout; the web app's API calls have 15 s.
- **Database pool:** `DB_POOL_MAX` is 10 for the API and 3 for the worker. Keep API replicas × 10 + worker replicas × 3 below Postgres `max_connections` (100 by default).
- **Shutdown:** SIGTERM fails readiness, drains requests, lets the current conversion finish, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, Postgres or storage unreachable, a stalled worker, scans piling up and conversions failing. `scan_conversion_duration_seconds` times each conversion. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`, and `backup-restore-test.sh` restores into a scratch database and compares row counts. Scan files live in the bucket: turn on versioning or replication there.

**Security:** API keys and link tokens are random, stored as SHA-256 hashes and shown once. Every scan and link is scoped to its key: another key gets a 404. Signed URLs last 15 minutes and open one object each. Share pages are `noindex` and send no Referer, so a link does not leak into search results or other sites' logs. The storage key is built from the scan id, never the file name. Rate limits apply per IP, per key on writes, and separately on opening links (120 a minute per address), since tokens are what a guesser would try; the web app passes on the viewer's address. CORS allows only `CORS_ORIGINS` (none by default). Credential headers stay out of the logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped, storage included.

**Measured** (API on the host, Postgres in Docker, MacBook, k6 for 45 s): 2,000 ready scans and 20,000 links. 40 clients open links while 10 surveyors page through scans, open one, view it and list its links, and 5 uploads start per second. That is 85,052 requests at 1,890 req/s with 0 failures. p95 was 32 ms to open a link, 47 ms for a page of scans, 42 ms for a scan, 43 ms for a view with its signed URLs and for its links, and 53 ms to start an upload. Each hot query is an index scan (`EXPLAIN ANALYZE`). The demo's 2.8-million-point, 69 MB LAS file converts in about 7 s in the worker container.

## Tradeoffs

- **No LAZ, E57 or PLY:** LAS and XYZ cover what most tools export; LAZ needs a decoder (laz-perf in WebAssembly) and E57 an XML and binary reader.
- **Levels, not an octree:** the viewer draws every level it has loaded, which is fine up to the 3-million-point cap. Potree-style octree tiles, loaded by what the camera sees, are the step for scans of hundreds of millions of points.
- **No measuring, annotations or panoramas:** the viewer orbits and zooms; distances, notes and 360° images are the next features a client would ask for.
- **One team per web app:** the web app acts with one API key and has no sign-in of its own. Put it behind the firm's SSO or VPN; the share pages are the part meant to be public.
- **Source files are kept:** the original upload stays in the bucket next to its levels, for a later re-conversion or download; nothing serves it yet.
- **SeaweedFS in Compose:** MinIO's free images are no longer published, so the local stack uses SeaweedFS's S3 gateway. Any S3-compatible store works.
- **No Redis or BullMQ:** the Postgres queue with `SKIP LOCKED` is enough for conversions that take seconds to minutes.
