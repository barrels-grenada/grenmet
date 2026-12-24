#!/usr/bin/env bash
# Walks one cleaning day for real, from the supervisor's pages to the cleaner's
# phone, with made-up people: its own PostgreSQL, Redis and mail catcher (removed
# at the end), a stand-in object store, the API from source and the three apps.
#
#   tests/journeys/janitor-day/walk.sh                          # from the repository root
#   E2E_SHOTS=/some/folder tests/journeys/janitor-day/walk.sh   # and pictures of each step
#
# Ports: 3100, 3101 and 3061 (the apps), 8064 (API), 5464, 6464, 1064, 8164 and
# 8464. It needs the dependencies of the three apps and of the API. Never the
# development containers. Not part of CI.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

RUN=janitor-walk
# The same pinned images as the journeys in CI.
MAILPIT=ghcr.io/barrels-grenada/base/axllent/mailpit:v1.34.1@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d
REDIS=ghcr.io/barrels-grenada/base/redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe

for port in 3100 3101 3061 8064 8464; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "walk.sh: port $port is in use; stop what you started there first" >&2
    exit 2
  fi
done

export TEST_DB_CONTAINER="$RUN-test" TEST_DB_PORT=5464
export PROJECT_NAME="Barrels Grenada (browser journeys)"
export POSTGRES_SERVER=127.0.0.1 POSTGRES_PORT=5464 POSTGRES_DB=grenmet_e2e
export REDIS_URL=redis://127.0.0.1:6464/0 SMTP_PORT=1064 E2E_API_PORT=8064
export JANITORIAL_DATABASE_URL=postgresql://app:changethis@127.0.0.1:5464/barrels_e2e_janitorial
export JANITORIAL_DB_NAME=barrels_e2e_janitorial
export BACKEND_CORS_ORIGINS=http://localhost:3061
export STORAGE_ENDPOINT_URL=http://127.0.0.1:8464 STORAGE_BUCKET=walk
export STORAGE_ACCESS_KEY_ID=walk STORAGE_SECRET_ACCESS_KEY=walk-only-placeholder
export E2E_API_ORIGIN=http://127.0.0.1:8064 MAILPIT_URL=http://127.0.0.1:8164

pids=()
clean_up() {
  local pid
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  docker rm -f "$TEST_DB_CONTAINER" "$RUN-redis" "$RUN-mail" >/dev/null 2>&1 || true
}
trap clean_up EXIT
clean_up

scripts/agents/test-db.sh up
docker exec "$TEST_DB_CONTAINER" createdb -U app "$POSTGRES_DB"
docker run -d --name "$RUN-redis" -p 127.0.0.1:6464:6379 "$REDIS" >/dev/null
docker run -d --name "$RUN-mail" -p 127.0.0.1:1064:1025 -p 127.0.0.1:8164:8025 "$MAILPIT" >/dev/null
python3 -I tests/journeys/janitor-day/object-store.py 8464 >/dev/null 2>&1 &
pids+=("$!")

scripts/verification/e2e-api.sh prepare
(cd apps/api/fastapi && ENVIRONMENT=local ../../../scripts/agents/api-env.sh \
  uv run --frozen --package fast-back python scripts/seed_e2e_janitor_day.py)

E2E_WORKER=0 scripts/verification/e2e-api.sh serve &
pids+=("$!")
curl -sS -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors "$E2E_API_ORIGIN/scalar"

pnpm exec playwright test -c tests/journeys/janitor-day/playwright.config.ts "$@"
