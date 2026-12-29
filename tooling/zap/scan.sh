#!/usr/bin/env bash
# The dynamic scan, local stand-in for the scan of staging (Sprint 5 task 7; TC-NFR-SEC-04). OWASP ZAP runs
# passive checks only, never attacks:
#   - the web app: the baseline scan (a crawl of the pages, then the passive rules on every answer);
#   - the API: the OpenAPI scan in safe mode, which reads the served document (/api/v1/openapi.json) for
#     every route and runs the same passive rules, without the active scan.
# A High finding fails, as does ZAP failing to run; Medium, Low and Informational ones are listed.
# Run with the web app and the API up (as in CI's "Local environment" job):
#   tooling/zap/scan.sh http://localhost:3000 http://localhost:3001 out/zap
# DOCKER_RUN_ARGS adds options to the docker run (a proxy, for example).
set -euo pipefail

web=$1
api=$2
out=$3
here=$(cd "$(dirname "$0")" && pwd)
# ZAP 2.17.1 from Docker Hub, pinned by digest, so a moved tag cannot change what runs.
ZAP=zaproxy/zap-stable@sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c
mkdir -p "$out"
out=$(cd "$out" && pwd)
# ZAP runs as its own user inside the container and writes its reports here.
chmod 777 "$out"

zap() {
  # -I: warnings do not fail the run; the summary below decides from the risk of each finding.
  # Exit 0 is a clean run and 2 a run with warnings; anything else means ZAP itself failed.
  local status=0
  # shellcheck disable=SC2086
  docker run --rm --network host ${DOCKER_RUN_ARGS:-} -v "$out":/zap/wrk:rw "$ZAP" "$@" -I || status=$?
  if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then
    echo "FAIL ZAP did not finish ($1, exit $status)"
    exit 1
  fi
}

zap zap-baseline.py -t "$web" -m 2 -T 10 -J web.json -r web.html
zap zap-api-scan.py -t "$api/api/v1/openapi.json" -f openapi -S -T 10 -J api.json -r api.html
node "$here/summary.mjs" "$out/web.json" "$out/api.json"
