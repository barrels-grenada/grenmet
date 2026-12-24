#!/usr/bin/env bash
# Walks the staff bus for real, from the office to the rider, with made-up people:
# its own PostgreSQL, Redis and mail catcher (removed at the end), the API from
# source, the built phone app, and tests/journeys/bus/walk.spec.ts.
#
#   tests/journeys/bus/walk.sh                          # from the repository root
#   E2E_SHOTS=/some/folder tests/journeys/bus/walk.sh   # and a picture of each step
#
# Ports: 3000, 3001, 3062 (the apps' own), 8062 (API), 5462, 6462, 1062 and 8162.
# When a preview holds 3000 or 3001: E2E_AUTH_PORT=3960 E2E_OFFICE_PORT=3961.
# It needs the dependencies of the three apps and of the API. Never the
# development containers.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

RUN=bus-walk
# The same pinned images as the journeys in CI.
MAILPIT=ghcr.io/barrels-grenada/base/axllent/mailpit:v1.34.1@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d
REDIS=ghcr.io/barrels-grenada/base/redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe

export TEST_DB_CONTAINER="$RUN-test" TEST_DB_PORT=5462
export PROJECT_NAME="Barrels Grenada (browser journeys)"
export POSTGRES_SERVER=127.0.0.1 POSTGRES_PORT=5462 POSTGRES_DB=grenmet_e2e
export REDIS_URL=redis://127.0.0.1:6462/0 SMTP_PORT=1062 E2E_API_PORT=8062
export TRANSPORT_DATABASE_URL=postgresql://app:changethis@127.0.0.1:5462/barrels_e2e_transport
export TRANSPORT_DB_NAME=barrels_e2e_transport
export TRANSPORT_OFFICE_PHONE="+1 473 555 0100"
export BACKEND_CORS_ORIGINS=http://localhost:3062
export E2E_API_ORIGIN=http://127.0.0.1:8062 MAILPIT_URL=http://127.0.0.1:8162

api_pid=""
clean_up() {
  [[ -z "$api_pid" ]] || kill "$api_pid" 2>/dev/null || true
  docker rm -f "$TEST_DB_CONTAINER" "$RUN-redis" "$RUN-mail" >/dev/null 2>&1 || true
}
trap clean_up EXIT
clean_up

scripts/agents/test-db.sh up
# The image first runs a server for its own set-up, which answers on the socket only.
docker exec "$TEST_DB_CONTAINER" timeout 60 sh -c 'until pg_isready -q -h 127.0.0.1 -U app; do sleep 1; done'
docker exec "$TEST_DB_CONTAINER" createdb -U app "$POSTGRES_DB"
docker run -d --name "$RUN-redis" -p 127.0.0.1:6462:6379 "$REDIS" >/dev/null
docker run -d --name "$RUN-mail" -p 127.0.0.1:1062:1025 -p 127.0.0.1:8162:8025 "$MAILPIT" >/dev/null

seed() {
  (cd apps/api/fastapi && ENVIRONMENT=local ../../../scripts/agents/api-env.sh \
    uv run --frozen --package fast-back python scripts/seed_e2e_bus.py "$@")
}
seed create-database
scripts/verification/e2e-api.sh prepare
seed

E2E_WORKER=0 scripts/verification/e2e-api.sh serve &
api_pid=$!
curl -sS -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors "$E2E_API_ORIGIN/scalar"

(cd apps/pwa/bus && NEXT_PUBLIC_API_URL="$E2E_API_ORIGIN" \
  NEXT_PUBLIC_AUTH_URL="http://localhost:${E2E_AUTH_PORT:-3000}" pnpm exec next build)

pnpm exec playwright test -c tests/journeys/bus/playwright.config.ts
