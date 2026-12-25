// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=ss_load_test_key apps/api/load/k6.js
// On a scratch database with load/seed.sql. Raise RATE_LIMIT_PER_MINUTE, WRITE_RATE_LIMIT_PER_MINUTE and
// SHARED_RATE_LIMIT_PER_MINUTE: every request comes from one address.
// Clients open share links (the hot path); surveyors browse their scans and views; new uploads keep starting.
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const tagged = (name) => ({ headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" }, tags: { name } });
const pick = (n) => 1 + Math.floor(Math.random() * n);

export const options = {
  scenarios: {
    clients: {
      executor: "ramping-vus",
      exec: "client",
      stages: [
        { duration: "10s", target: 40 },
        { duration: "30s", target: 40 },
        { duration: "5s", target: 0 },
      ],
    },
    surveyors: { executor: "constant-vus", exec: "surveyor", vus: 10, duration: "40s" },
    uploads: { executor: "constant-arrival-rate", exec: "upload", rate: 5, timeUnit: "1s", duration: "40s", preAllocatedVUs: 5 },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{name:shared}": ["p(95)<150"],
    "http_req_duration{name:scans}": ["p(95)<200"],
    "http_req_duration{name:scan}": ["p(95)<150"],
    "http_req_duration{name:view}": ["p(95)<200"],
    "http_req_duration{name:shares}": ["p(95)<200"],
    "http_req_duration{name:create}": ["p(95)<300"],
    checks: ["rate>0.99"],
  },
};

const ok = (name, status = 200) => ({ [`${name} ${status}`]: (r) => r.status === status });

export function client() {
  const token = `loadtoken${pick(20000)}`.padEnd(43, "x");
  check(http.get(`${BASE}/v1/shared/${token}`, { tags: { name: "shared" } }), ok("shared"));
}

export function surveyor() {
  // Past the first pages, which fill with k6's own uploads (never completed, so not ready to view).
  const list = http.get(`${BASE}/v1/scans?limit=50&offset=${(4 + pick(35)) * 50}`, tagged("scans"));
  check(list, ok("scans"));
  const id = list.json('scans.#(status=="ready").id');
  check(http.get(`${BASE}/v1/scans/${id}`, tagged("scan")), ok("scan"));
  check(http.get(`${BASE}/v1/scans/${id}/view`, tagged("view")), ok("view"));
  check(http.get(`${BASE}/v1/scans/${id}/shares`, tagged("shares")), ok("shares"));
}

export function upload() {
  const body = JSON.stringify({ name: `k6 upload ${Date.now()}`, filename: "k6.las", sizeBytes: 1000000 });
  check(http.post(`${BASE}/v1/scans`, body, tagged("create")), ok("create", 201));
}
