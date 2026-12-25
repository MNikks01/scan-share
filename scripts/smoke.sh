#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, auth, and (with an API key) the main flow: create a scan, PUT a small
# file to its signed URL, complete it, wait for the worker to convert it, share it, open the link, fetch a level by its
# signed URL, turn the link off and delete the scan. Use a key made for this test.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
field() { sed -E "s/.*\"$1\":\"?([^\",}]*).*/\1/"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/scans")" = 401 ] || fail "scans were listed without a key"
[ "$(status "$BASE/v1/shared/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")" = 404 ] || fail "an unknown link opened"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  FILE=$(mktemp)
  for x in $(seq 0 19); do for y in $(seq 0 19); do echo "$x $y $(( (x + y) % 3 )) 200 $((x * 10)) $((y * 10))"; done; done > "$FILE"
  SIZE=$(wc -c < "$FILE" | tr -d ' ')
  CREATED=$(curl -sf "$BASE/v1/scans" "${AUTH[@]}" -d "{\"name\":\"smoke test\",\"filename\":\"smoke.xyz\",\"sizeBytes\":$SIZE}") || fail "create a scan"
  ID=$(echo "$CREATED" | sed -E 's/.*"scan":\{"id":([0-9]+).*/\1/')
  URL=$(echo "$CREATED" | sed -E 's/.*"url":"([^"]+)".*/\1/')
  curl -sf -X PUT --data-binary "@$FILE" "$URL" >/dev/null || fail "PUT the file to the signed URL"
  curl -sf -X POST "$BASE/v1/scans/$ID/complete" "${AUTH[@]}" | grep -q '"status":"queued"' || fail "complete the upload"
  for _ in $(seq 1 60); do curl -sf "$BASE/v1/scans/$ID" "${AUTH[@]}" | grep -q '"status":"ready"' && break; sleep 1; done
  curl -sf "$BASE/v1/scans/$ID" "${AUTH[@]}" | grep -q '"pointsIn":400' || fail "the scan was not converted"
  MADE=$(curl -sf -X POST "$BASE/v1/scans/$ID/shares" "${AUTH[@]}" -d '{"label":"smoke test","expiresInDays":1}') || fail "make a link"
  TOKEN=$(echo "$MADE" | field token)
  SHARE=$(echo "$MADE" | sed -E 's/.*"share":\{"id":([0-9]+).*/\1/')
  VIEW=$(curl -sf "$BASE/v1/shared/$TOKEN") || fail "open the link"
  LEVEL=$(echo "$VIEW" | sed -E 's/.*"levels":\[\{[^}]*"url":"([^"]+)".*/\1/')
  [ "$(curl -sf "$LEVEL" | wc -c | tr -d ' ')" = $((400 * 15)) ] || fail "fetch the level by its signed URL"
  curl -sf -X DELETE "$BASE/v1/shares/$SHARE" "${AUTH[@]}" | grep -q '"revokedAt":"' || fail "turn the link off"
  [ "$(status "$BASE/v1/shared/$TOKEN")" = 404 ] || fail "a turned-off link still opened"
  [ "$(status -X DELETE "$BASE/v1/scans/$ID" "${AUTH[@]}")" = 204 ] || fail "delete the scan"
  rm -f "$FILE"
fi
echo "smoke ok: $BASE"
