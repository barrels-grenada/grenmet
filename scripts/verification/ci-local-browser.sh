#!/usr/bin/env bash
# The browser stage of `pnpm ci:local`: the steps of .github/workflows/e2e.yml
# (journeys job) on this machine. It needs PostgreSQL on :5432, Redis on :6379
# and Mailpit on :1025/:8025 already running (the local stack; `pnpm start`);
# scripts/verification/e2e-api.sh refuses anything but the throwaway database
# `grenmet_e2e`, so the development data is never touched.
#
#   bash scripts/verification/ci-local-browser.sh
#
# Every suite runs even when an earlier one failed, as in CI, and the script
# exits non-zero when any did. The API's log goes to $CI_LOCAL_LOG_DIR/api.log.
set -euo pipefail
cd "$(dirname "$0")/../.."
log_dir="${CI_LOCAL_LOG_DIR:-reports/ci-local/manual}"
mkdir -p "$log_dir"

: "${POSTGRES_DB:=grenmet_e2e}"
export POSTGRES_DB
export PROJECT_NAME="Barrels Grenada (browser journeys)"
export ENVIRONMENT=local
export MAILPIT_URL="${MAILPIT_URL:-http://127.0.0.1:8025}"
export E2E_WEB_SERVER=start
# Placeholder only for the web builds; e2e-api.sh unsets it for the API.
export RESEND_API_KEY=build-only-placeholder
export BACKEND_CORS_ORIGINS="http://localhost:3064,http://localhost:3061"
if [[ -z "${ACCOUNT_SSO_CLIENT_SECRET:-}" ]]; then
  ACCOUNT_SSO_CLIENT_SECRET="$(openssl rand -hex 32)"
  export ACCOUNT_SSO_CLIENT_SECRET
fi

# e2e-api.sh rejects a RESEND_API_KEY in its own environment, so it runs without it.
api_script() { env -u RESEND_API_KEY bash scripts/verification/e2e-api.sh "$@"; }

echo "== prepare: migrate (alembic upgrade head via prestart) and seed"
api_script prepare

api_pid=""
stop_api() {
  trap - EXIT INT TERM
  if [[ -n "$api_pid" ]]; then
    kill -- "-$api_pid" 2>/dev/null || kill "$api_pid" 2>/dev/null || true
  fi
}
trap stop_api EXIT
trap 'stop_api; exit 143' INT TERM

echo "== start the API on :8000"
setsid env -u RESEND_API_KEY bash scripts/verification/e2e-api.sh serve >"$log_dir/api.log" 2>&1 &
api_pid=$!
ready=false
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8000/api/v1/utils/ready/ >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then
  echo "The API did not become ready; its log:" >&2
  tail -n 100 "$log_dir/api.log" >&2
  exit 1
fi

echo "== build the web apps under test"
pnpm exec turbo run build --concurrency=2 \
  --filter=@barrelsgd/web-account \
  --filter=@barrelsgd/web-auth \
  --filter=@barrelsgd/web-bookings \
  --filter=@barrelsgd/web-cap \
  --filter=@barrelsgd/web-gaa-admin \
  --filter=@barrelsgd/web-gms
VITE_API_URL=http://127.0.0.1:8000 pnpm --filter @barrelsgd/pwa-printix run build

echo "== Chromium"
# Browser only: system libraries need sudo and are installed once by the owner.
pnpm exec playwright install chromium

failed=()
suite() {
  local name="$1"
  shift
  echo "== journeys: $name"
  "$@" || failed+=("$name")
}
suite auth pnpm --filter @barrelsgd/web-auth run test:e2e
suite bookings pnpm --filter @barrelsgd/web-bookings run test:e2e
suite cap pnpm --filter @barrelsgd/web-cap run test:e2e
suite gaa-admin pnpm --filter @barrelsgd/web-gaa-admin run test:e2e
suite gms pnpm --filter @barrelsgd/web-gms run test:e2e
suite events-scanner pnpm --filter @barrelsgd/pwa-printix run test:e2e
suite salesbus pnpm --filter @barrelsgd/pwa-salesbus run test:e2e
suite account pnpm exec playwright test -c tests/journeys/account/playwright.config.ts
suite janitor env E2E_WEB_SERVER=dev pnpm exec playwright test -c tests/journeys/janitor/playwright.config.ts

if ((${#failed[@]} > 0)); then
  echo "Failed journeys: ${failed[*]}" >&2
  tail -n 200 "$log_dir/api.log" >&2 || true
  exit 1
fi
echo "All journeys passed."
