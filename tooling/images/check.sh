#!/usr/bin/env bash
# Checks a built image and writes its software bill of materials (Sprint 5 task 6; NFR-SEC-04,
# TC-NFR-SEC-04; ASVS V13.4.1, V15.1.2, V15.2.3). CI runs it on both images; run it the same way locally:
#   tooling/images/check.sh api mercado-atlas/api:local out/images
# It fails when:
#   - the image runs as root;
#   - the image holds a .git folder, an .env file, our sources or our tests;
#   - the scan finds a critical or high vulnerability, or a secret, in any layer (as pnpm audit does for
#     dependencies). Accepted findings, each with a reason and an end date, are in .trivyignore.yaml.
# It writes <out>/<unit>.cdx.json (CycloneDX SBOM) and <out>/<unit>.scan.json (the full scan).
# DOCKER_RUN_ARGS adds options to the scanner's docker run (a proxy or CA, for example).
set -euo pipefail

unit=$1
image=$2
out=$3
root=$(cd "$(dirname "$0")/../.." && pwd)
# Pinned by digest, so a moved tag cannot change what runs.
TRIVY=aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36
mkdir -p "$out"
out=$(cd "$out" && pwd)
cache=${TRIVY_CACHE_DIR:-$HOME/.cache/trivy}
mkdir -p "$cache"

fail=0
user=$(docker image inspect --format '{{.Config.User}}' "$image")
case "${user%%:*}" in
  '' | 0 | root) echo "FAIL $unit: the image runs as root (User '${user}')"; fail=1 ;;
  *) echo "ok   $unit: runs as user $user" ;;
esac

# Our own code lives in /app; third-party packages may ship their own tests and are not ours to remove.
container=$(docker create "$image")
files=$(docker export "$container" | tar -t)
docker rm "$container" >/dev/null
forbidden=$(
  grep -E '(^|/)\.git/|(^|/)\.env($|\.)' <<<"$files" || true
  grep -v '/node_modules/' <<<"$files" | grep -E '^app/.*(\.test\.|\.spec\.|/e2e/|/testing/|/src/|\.tsx?$)' | grep -v '\.d\.ts$' || true
)
if [ -n "$forbidden" ]; then
  echo "FAIL $unit: files that do not belong in the image:"
  head -20 <<<"$forbidden"
  fail=1
else
  echo "ok   $unit: no .git, .env, sources or tests"
fi

trivy() {
  # shellcheck disable=SC2086
  docker run --rm ${DOCKER_RUN_ARGS:-} \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$cache":/root/.cache/trivy -v "$out":/out -v "$root/.trivyignore.yaml":/ignore.yaml:ro \
    "$TRIVY" "$@"
}

trivy image --quiet --skip-version-check --format cyclonedx --output "/out/$unit.cdx.json" "$image"
echo "ok   $unit: SBOM written to $out/$unit.cdx.json"

trivy image --quiet --skip-version-check --scanners vuln,secret --format json --output "/out/$unit.scan.json" "$image"
if trivy image --quiet --skip-version-check --scanners vuln,secret --severity HIGH,CRITICAL \
  --ignorefile /ignore.yaml --exit-code 1 "$image"; then
  echo "ok   $unit: no critical or high finding"
else
  echo "FAIL $unit: critical or high findings (above)"
  fail=1
fi
exit $fail
