CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- One uploaded point cloud. The file goes straight from the browser to object storage; the worker then converts it to
-- levels of detail the viewer streams coarsest first.
CREATE TABLE scans (
  id            bigserial PRIMARY KEY,
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  name          text NOT NULL,
  filename      text NOT NULL,
  format        text NOT NULL CHECK (format IN ('las', 'xyz')),
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
  status        text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'queued', 'converting', 'ready', 'failed')),
  error         text,
  points_in     bigint,
  points_kept   bigint,
  has_color     boolean,
  -- {min: [x,y,z], max: [x,y,z]} in the file's own units, the centre the levels are stored relative to, and
  -- [{count, bytes}] per level.
  bounds        jsonb,
  center        jsonb,
  levels        jsonb,
  attempts      int NOT NULL DEFAULT 0,
  -- A conversion lease: a crashed worker's job is claimed again once it passes; also the retry backoff.
  run_after     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  uploaded_at   timestamptz,
  ready_at      timestamptz
);
CREATE INDEX scans_owner_idx ON scans (api_key_id, id DESC);
CREATE INDEX scans_queue_idx ON scans (run_after NULLS FIRST, id) WHERE status IN ('queued', 'converting');
CREATE INDEX scans_abandoned_idx ON scans (created_at) WHERE status = 'uploading';

-- A link anyone can open to view one scan. Only the token's hash is stored, so a database leak gives no working links.
CREATE TABLE shares (
  id              bigserial PRIMARY KEY,
  scan_id         bigint NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  token_hash      char(64) NOT NULL UNIQUE,
  label           text,
  expires_at      timestamptz,
  revoked_at      timestamptz,
  views           int NOT NULL DEFAULT 0,
  last_viewed_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shares_scan_idx ON shares (scan_id, id DESC);

CREATE TABLE idempotency_keys (
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  key           text NOT NULL,
  request_hash  char(64) NOT NULL,
  status_code   int,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);
