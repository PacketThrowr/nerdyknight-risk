#!/usr/bin/env bash
# Typecheck, test and build in containers (no local Node or Postgres needed):
# a throwaway Postgres 18 on a private Docker network, and Node 24.
#   ./scripts/test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
NODE_IMAGE=node:24.24.0-trixie-slim
PG_IMAGE=postgres:18.3-trixie
NET=nkr-test-$$
PG=nkr-test-pg-$$

cleanup() { docker rm -f "$PG" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" \
  -e POSTGRES_USER=nkr -e POSTGRES_PASSWORD=nkr -e POSTGRES_DB=nkr_test "$PG_IMAGE" >/dev/null
until docker exec "$PG" pg_isready -U nkr -d nkr_test >/dev/null 2>&1; do sleep 1; done

docker run --rm --network "$NET" -u "$(id -u):$(id -g)" \
  -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e TEST_DATABASE_URL="postgres://nkr:nkr@$PG:5432/nkr_test" \
  -v "$PWD":/app -w /app "$NODE_IMAGE" \
  sh -c 'npm run typecheck && npm test && npm run build'
