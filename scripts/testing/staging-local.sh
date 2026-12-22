#!/usr/bin/env bash
# Runs the tests/staging specs against a locally built journeys stack before
# merge (#4367, docs/testing.md, "Staging journeys, locally"): disposable
# PostgreSQL, Redis and Mailpit on free ports, the API from source, production
# builds of auth, account, gms, gaa-admin, cap, bookings and games, then
# `STAGING_TARGET=local playwright test -c tests/staging/playwright.config.ts`.
# Specs tagged @staging-only are left out by the config. Its own containers are
# removed on exit; the host dev stack is never touched. Heavy: run it through
# `heavy` (on MARCUS200, not marcus100). The "Staging journeys (local stack)" job
# of .github/workflows/e2e.yml runs this same script on a pull request (report
# only, not a required check); each phase line shows the seconds since the start.
#
#   bash scripts/testing/staging-local.sh [playwright arguments, e.g. --list or a spec]
set -euo pipefail
cd "$(dirname "$0")/../.."
log_dir="${CI_LOCAL_LOG_DIR:-reports/ci-local/manual}"
mkdir -p "$log_dir"

phase() { echo "== [${SECONDS}s] $*"; }

free_port() {
  python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'
}
mapped_port() { docker port "$1" "$2" | head -n 1 | sed 's/.*://'; }

# The same pinned references the CI jobs and the repository's compose files use,
# so a local run starts the images CI does (scripts/verification/ci-local.test.mjs
# compares each digest with its source). PostgreSQL and Mailpit are e2e.yml's
# service images; PostgreSQL is read from Docker Hub because the workflow's GHCR
# mirror is not public (same digest). Redis is the pin in apps/api/fastapi/docker-compose.yml:
# CI installs the distribution's redis-server instead of an image.
postgres_image="postgres:18@sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553"
redis_image="redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"
mailpit_image="ghcr.io/barrels-grenada/base/axllent/mailpit:v1.34.1@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d"

# Every container this script starts carries this label with its own pid and a
# name starting with $stack, so cleanup touches only these: never a prune.
label_key="com.grenmet.ci-local-browser"
stack="ci-local-browser-$$"
containers=()
# -v also removes a container's anonymous volumes (Redis declares /data).
stop_stack() {
  if ((${#containers[@]} > 0)); then
    docker rm -f -v "${containers[@]}" >/dev/null 2>&1 || true
  fi
}
# A run killed with SIGKILL (heavy's -k) cannot clean up. The next run removes
# containers carrying the label whose owning pid is gone.
remove_stale() {
  local line id owner
  while read -r line; do
    id="${line%% *}"
    owner="${line#* }"
    [[ -n "$id" && "$owner" =~ ^[0-9]+$ ]] || continue
    if ! kill -0 "$owner" 2>/dev/null; then
      echo "== removing leftover container $id from an earlier run (pid $owner)"
      docker rm -f -v "$id" >/dev/null 2>&1 || true
    fi
  done < <(docker ps -a --filter "label=$label_key" \
    --format "{{.ID}} {{.Label \"$label_key\"}}" || true)
}
# Registers the name before `docker run`, so a start that fails half-way is still removed.
start_container() {
  local name="$1"
  shift
  containers+=("$name")
  docker run -d --name "$name" --label "$label_key=$$" "$@" >/dev/null
}
cleanup() {
  trap - EXIT INT TERM
  if [[ -n "${api_pid:-}" ]]; then
    kill -- "-$api_pid" 2>/dev/null || kill "$api_pid" 2>/dev/null || true
  fi
  stop_stack
}
trap cleanup EXIT
trap 'cleanup; exit 143' INT TERM

remove_stale
phase "disposable PostgreSQL, Redis and Mailpit (free ports, removed on exit)"
start_container "$stack-db" -e POSTGRES_USER=app -e POSTGRES_PASSWORD=changethis \
  -e POSTGRES_DB=grenmet_e2e -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql "$postgres_image"
# --tmpfs /data: Redis keeps nothing on disk, so no anonymous volume is created.
start_container "$stack-redis" -p 127.0.0.1::6379 --tmpfs /data "$redis_image"
start_container "$stack-mail" -p 127.0.0.1::1025 -p 127.0.0.1::8025 "$mailpit_image"

POSTGRES_PORT="$(mapped_port "$stack-db" 5432/tcp)"
redis_port="$(mapped_port "$stack-redis" 6379/tcp)"
SMTP_PORT="$(mapped_port "$stack-mail" 1025/tcp)"
mail_http_port="$(mapped_port "$stack-mail" 8025/tcp)"
api_port="${E2E_API_PORT:-$(free_port)}"
export POSTGRES_PORT SMTP_PORT
export POSTGRES_SERVER=127.0.0.1 POSTGRES_USER=app POSTGRES_PASSWORD=changethis
export REDIS_URL="redis://127.0.0.1:${redis_port}/15"
export MAILPIT_URL="http://127.0.0.1:${mail_http_port}"
export E2E_API_PORT="$api_port"
# Every client of the API reads its origin from these (tests/kit, the apps' env
# modules, the PWAs' build), so nothing falls back to the dev stack on :8000.
export E2E_API_ORIGIN="http://127.0.0.1:${api_port}"
export E2E_API_URL="$E2E_API_ORIGIN/api/v1"
export AUTH_API_URL="$E2E_API_ORIGIN" CAP_API_URL="$E2E_API_ORIGIN"
export NEXT_PUBLIC_API_URL="$E2E_API_ORIGIN" VITE_API_URL="$E2E_API_ORIGIN"

phase "wait for PostgreSQL on :$POSTGRES_PORT"
db_ready=false
for _ in $(seq 1 60); do
  if docker exec "$stack-db" pg_isready -U app -d grenmet_e2e >/dev/null 2>&1; then
    db_ready=true
    break
  fi
  sleep 1
done
if [[ "$db_ready" != true ]]; then
  echo "The disposable PostgreSQL did not become ready." >&2
  exit 1
fi
phase "wait for Mailpit on :$mail_http_port"
mail_ready=false
for _ in $(seq 1 30); do
  if curl -fsS "$MAILPIT_URL/api/v1/info" >/dev/null 2>&1; then
    mail_ready=true
    break
  fi
  sleep 1
done
if [[ "$mail_ready" != true ]]; then
  echo "The disposable Mailpit did not answer." >&2
  exit 1
fi

: "${POSTGRES_DB:=grenmet_e2e}"
export POSTGRES_DB
export PROJECT_NAME="Barrels Grenada (browser journeys)"
export ENVIRONMENT=local
export E2E_WEB_SERVER=start
# Placeholder only for the web builds; e2e-api.sh unsets it for the API.
export RESEND_API_KEY=build-only-placeholder
export BACKEND_CORS_ORIGINS="http://localhost:3064,http://localhost:3061"
if [[ -z "${ACCOUNT_SSO_CLIENT_SECRET:-}" ]]; then
  ACCOUNT_SSO_CLIENT_SECRET="$(openssl rand -hex 32)"
  export ACCOUNT_SSO_CLIENT_SECRET
fi

# Single sign-on needs a secret on both sides for every app a journey signs in to:
# the API registers an app only when it has one (src/auth/apps.py), and the app
# presents the same one to redeem the handoff code. Random per run, never written.
for name in GAA_ADMIN CAP BOOKINGS; do
  var="${name}_SSO_CLIENT_SECRET"
  if [[ -z "${!var:-}" ]]; then
    export "$var=$(openssl rand -hex 32)"
  fi
done

# e2e-api.sh rejects a RESEND_API_KEY in its own environment, so it runs without it.
api_script() { env -u RESEND_API_KEY bash scripts/verification/e2e-api.sh "$@"; }

phase "prepare: migrate (alembic upgrade head via prestart) and seed"
api_script prepare

api_pid=""
phase "start the API on :$api_port"
setsid env -u RESEND_API_KEY bash scripts/verification/e2e-api.sh serve >"$log_dir/browser-api.log" 2>&1 &
api_pid=$!
ready=false
for _ in $(seq 1 60); do
  if curl -fsS "$E2E_API_URL/utils/ready/" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then
  echo "The API did not become ready; its log:" >&2
  tail -n 100 "$log_dir/browser-api.log" >&2
  exit 1
fi

phase "build the web apps under test"
pnpm exec turbo run build --concurrency=1 \
  --filter=@barrelsgd/web-account \
  --filter=@barrelsgd/web-auth \
  --filter=@barrelsgd/web-bookings \
  --filter=@barrelsgd/web-gaa-admin \
  --filter=@barrelsgd/web-gms \
  --filter=@barrelsgd/web-games
# Only the desk needs staging to start warnings as Exercise. Other apps use this setting in their proxies.
NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging pnpm exec turbo run build --concurrency=1 \
  --filter=@barrelsgd/web-cap

phase "Chromium"
# Browser only: system libraries need sudo and are installed once by the owner.
pnpm exec playwright install chromium


app_pids=()
declare -A app_port=()
# The process groups this script started, so the next run can remove what a SIGKILL
# left behind. Only these recorded groups are signalled, never a pattern match.
pid_file="$log_dir/staging-local-app-pids"
remove_stale_apps() {
  local pid
  [[ -f "$pid_file" ]] || return 0
  while read -r pid; do
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    # Only a group leader whose working directory is under this checkout: a recycled pid is left alone.
    if [[ "$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ')" == "$pid" ]] \
      && [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null)" == "$PWD"/* ]]; then
      echo "== removing leftover app (process group $pid) from an earlier run"
      kill -- "-$pid" 2>/dev/null || true
    fi
  done <"$pid_file"
  rm -f "$pid_file"
}
stop_apps() {
  for pid in "${app_pids[@]:-}"; do
    [[ -n "$pid" ]] && { kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true; }
  done
  rm -f "$pid_file"
}
trap 'stop_apps; cleanup' EXIT
trap 'stop_apps; cleanup; exit 143' INT TERM

remove_stale_apps
phase "serve the built apps on their ports (docs/ports.md), on loopback only"
# A server already on a port (a dev server, an earlier run) would answer the readiness
# check and the journeys would run against it, so a busy port stops the run.
port_busy() { (exec 3<>"/dev/tcp/localhost/$1") 2>/dev/null; }
record_app() {
  app_pids+=("$1")
  app_port["$1"]="$2"
  echo "$1" >>"$pid_file"
}
require_free_port() {
  if port_busy "$1"; then
    echo "Port $1 is already in use; stop that server first (this run starts its own app there)." >&2
    exit 1
  fi
}
# next start --hostname localhost (loopback): 127.0.0.1 makes the 404 page fetch itself over IPv6 and fail with a 500.
start_app() {
  local dir="$1" port="$2"
  shift 2
  require_free_port "$port"
  (cd "apps/web/$dir" && exec setsid env "$@" pnpm exec next start --hostname localhost --port "$port") \
    >"$log_dir/staging-local-$dir.log" 2>&1 &
  record_app "$!" "$port"
}
start_app auth 3000 AUTH_API_URL="$E2E_API_ORIGIN" ACCOUNT_APP_URL=http://localhost:3018 ACCOUNT_SSO_ENABLED=true
start_app account 3018 AUTH_APP_URL=http://localhost:3000 ACCOUNT_APP_URL=https://account.e2e.test ACCOUNT_SSO_CLIENT_SECRET="$ACCOUNT_SSO_CLIENT_SECRET"
# A production build ignores a localhost desk address (cap-desk-paths.ts) and links /cap, which
# does not exist there; a non-loopback name keeps the links absolute (they are not followed).
start_app gaa-admin 3001 CAP_DESK_URL=http://cap.e2e.test:3010
start_app gms 3003
start_app cap 3010 NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging
start_app bookings 3015
# Games is a static export (output: "export", for Pages): serve its files the way
# Pages does, /bingo from bingo.html.
games_server='import http.server, os
class H(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        real = super().translate_path(path)
        if not os.path.exists(real) and os.path.exists(real + ".html"):
            return real + ".html"
        if os.path.isdir(real) and os.path.exists(real + ".html"):
            return real + ".html"
        return real
http.server.ThreadingHTTPServer(("127.0.0.1", 3045), H).serve_forever()'
require_free_port 3045
(cd apps/web/games/out && exec setsid python3 -c "$games_server") \
  >"$log_dir/staging-local-games.log" 2>&1 &
record_app "$!" 3045
for pid in "${app_pids[@]}"; do
  port="${app_port[$pid]}"
  up=false
  for _ in $(seq 1 60); do
    # The app this script started must still be running: a different server on the port must not count.
    kill -0 "$pid" 2>/dev/null || break
    if curl -s -o /dev/null "http://localhost:$port/"; then up=true; break; fi
    sleep 2
  done
  [[ "$up" == true ]] || { echo "The app on :$port did not answer or exited (see $log_dir)." >&2; exit 1; }
done

phase "tests/staging against the local stack"
export STAGING_LOCAL_DESK_STARTS_AS_EXERCISE=1
STAGING_TARGET=local pnpm exec playwright test -c tests/staging/playwright.config.ts --trace off "$@"
