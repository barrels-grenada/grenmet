#!/usr/bin/env bash
# The journey stack and one web app in a cloud container (no Docker).
#
#   bash .claude/skills/verify/cloud-stack.sh up <app>   # app folder under apps/web, e.g. hr
#   bash .claude/skills/verify/cloud-stack.sh role <email> <role>   # after up
#   bash .claude/skills/verify/cloud-stack.sh down
#
# `down` stops only what `up` started. Made-up data, local addresses only.
set -euo pipefail

cd "$(dirname "$0")/../../.."
root=$PWD
state=/tmp/verify-cloud
uvdir=/tmp/verify-uv
node_bin=/opt/node24/bin
export NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1

stop() {
  # Each server was started with setsid, so its pid names a session. Kill the
  # whole session: `next dev` runs in a process group of its own.
  for f in "$state"/*.pid; do
    [[ -e $f ]] || continue
    sid=$(cat "$f")
    pkill -TERM -s "$sid" 2>/dev/null || true
    for _ in $(seq 20); do
      pgrep -s "$sid" >/dev/null || break
      sleep 0.5
    done
    rm -f "$f"
  done
}

wait_for() { # url log
  for _ in $(seq 120); do
    curl -s -o /dev/null -m 60 "$1" && return 0
    sleep 1
  done
  echo "cloud-stack: nothing answers on $1; last lines of $2:" >&2
  tail -20 "$2" >&2
  exit 1
}

case "${1:-}" in
  down) stop; exit 0 ;;
  role)
    [[ $# == 3 ]] || { echo "usage: cloud-stack.sh role <email> <role>" >&2; exit 2; }
    cd apps/api/fastapi
    exec env -i "HOME=$HOME" "PATH=$uvdir/bin:$PATH" \
      POSTGRES_SERVER=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_USER=app \
      POSTGRES_PASSWORD=changethis POSTGRES_DB=grenmet_e2e \
      "PROJECT_NAME=Barrels Grenada (browser journeys)" ENVIRONMENT=local \
      SECRET_KEY=test-secret-key-min-32-characters-long \
      FIRST_SUPERUSER=admin@example.com FIRST_SUPERUSER_PASSWORD=changethis \
      uv run --frozen --package fast-back python -W ignore \
      "$root/.claude/skills/verify/cloud-role.py" "$2" "$3"
    ;;
  up) ;;
  *) echo "usage: cloud-stack.sh up <app> | role <email> <role> | down" >&2; exit 2 ;;
esac

app=${2:?usage: cloud-stack.sh up <app>}
[[ -f apps/web/$app/package.json ]] || { echo "cloud-stack: no apps/web/$app" >&2; exit 2; }
port=$(grep -oP '"dev":.*?(--port|-p) \K[0-9]+' "apps/web/$app/package.json") ||
  { echo "cloud-stack: no port in the dev script of $app (see docs/ports.md)" >&2; exit 2; }
[[ -x $node_bin/node ]] || { echo "cloud-stack: Node 24 not found in $node_bin" >&2; exit 1; }
export PATH=$node_bin:$PATH

mkdir -p "$state"
stop
for p in 8000 "$port"; do
  if curl -s -o /dev/null -m 3 "http://127.0.0.1:$p"; then
    echo "cloud-stack: port $p is already taken by something this script did not start" >&2
    exit 1
  fi
done

pg_ctlcluster 16 main start 2>/dev/null || true
pg_isready -q -h 127.0.0.1 -p 5432 -t 30
redis-cli ping >/dev/null 2>&1 || redis-server --daemonize yes --save '' --appendonly no >/dev/null
# The placeholders scripts/verification/e2e-api.sh expects, in this container only.
su postgres -c "psql -Atc \"select 1 from pg_roles where rolname='app'\"" | grep -q 1 ||
  su postgres -c "psql -qc \"create role app login superuser password 'changethis'\""
su postgres -c "psql -Atc \"select 1 from pg_database where datname='grenmet_e2e'\"" | grep -q 1 ||
  su postgres -c "createdb -O app grenmet_e2e"

# The repository pins a newer uv than the image has.
[[ -x $uvdir/bin/uv ]] || { python3 -m venv "$uvdir" && "$uvdir/bin/pip" install -q 'uv>=0.13.8,<0.14'; }

echo "cloud-stack: installing and building (log: $state/build.log)"
{
  pnpm install --frozen-lockfile --prefer-offline
  "$uvdir/bin/uv" sync --frozen --package fast-back --all-groups
  # Stale package builds show as false type errors and failures after a dev merge.
  ./node_modules/.bin/turbo run build --filter="@barrelsgd/web-$app^..."
} >"$state/build.log" 2>&1 || { tail -30 "$state/build.log" >&2; exit 1; }

# An emptied environment, so nothing points at a shared or remote service.
clean=(env -i "HOME=$HOME" "PATH=$uvdir/bin:$PATH" POSTGRES_PORT=5432 POSTGRES_DB=grenmet_e2e)

echo "cloud-stack: migrating and seeding (log: $state/prepare.log)"
"${clean[@]}" scripts/verification/e2e-api.sh prepare >"$state/prepare.log" 2>&1 ||
  { tail -30 "$state/prepare.log" >&2; exit 1; }

setsid nohup "${clean[@]}" E2E_WORKER=0 scripts/verification/e2e-api.sh serve >"$state/api.log" 2>&1 &
echo $! >"$state/api.pid"
wait_for http://127.0.0.1:8000/api/v1/utils/health-check/ "$state/api.log"

# `cd` on its own line: joined with `&&`, the `&` would background a shell that
# keeps this script's output open, and $! would name that shell, not the server.
(
  cd "$root/apps/web/$app"
  setsid nohup env -i "HOME=$HOME" "PATH=$PATH" NEXT_TELEMETRY_DISABLED=1 pnpm run dev >"$state/web.log" 2>&1 &
  echo $! >"$state/web.pid"
)
wait_for "http://localhost:$port/" "$state/web.log"

echo "cloud-stack: up. App http://localhost:$port, API http://127.0.0.1:8000"
