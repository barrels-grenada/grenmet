#!/usr/bin/env bash
# Rehearses docs/operations/restore-live.md with real containers and invented data, on a
# computer that serves nobody. Never on a server:
#
#   bash scripts/production/restore-live-rehearsal.sh run <folder with seven dumps of invented data> <empty folder for the output>
#   bash scripts/production/restore-live-rehearsal.sh clean
#
# The first run restores, switches and deploys; it is killed halfway once on purpose. The
# second goes back to the old volume after that deploy. The third goes back before a switch.
# Every step writes its whole output, with its exit code, to <output>/<number>-<step>.txt,
# and summary.txt says per step whether it answered as expected.
#
# Everything it makes is called grenmet-rehearsal*. It stops when such a name is taken, it
# publishes no port, and "clean" removes only these names with the label of this rehearsal. The deploy is a stand-in (Compose
# with the same provisioning scripts), because the real one needs the secrets of a server.
set -euo pipefail
name=grenmet-rehearsal
# What production ran on 22 December 2026 (CORE_POSTGRES_IMAGE in the log of its deploy).
image=${REHEARSAL_IMAGE:-postgres:17@sha256:67f41722b7a8cbdb868a44a4995c846eddfdc2973bccb291ce937dce88ad5675}
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
databases="app_prod wxwatch wxproducts eregister janitorial transport gms_cms"

stop_here() {
  echo "STOPPED: $1" >&2
  exit 1
}
ours() {
  docker ps -a --format '{{.Names}}' | grep "^$name" | sed 's/^/container /' || true
  docker volume ls --format '{{.Name}}' | grep "^$name" | sed 's/^/volume /' || true
  docker network ls --format '{{.Name}}' | grep "^$name" | sed 's/^/network /' || true
}
others() {
  docker ps -a --format 'container {{.Names}} {{.ID}}' | grep -v "^container $name" | sort || true
  docker volume ls --format 'volume {{.Name}}' | grep -v "^volume $name" | sort || true
}
[[ "$(ps -o pid= -C Runner.Listener | wc -l)" == 0 || -n "${REHEARSAL_BESIDE_A_RUNNER:-}" ]] ||
  stop_here "a GitHub runner works on this computer, so it may be a server. If you are sure that it serves nobody, set REHEARSAL_BESIDE_A_RUNNER=1."

if [[ "${1:-}" == clean ]]; then
  # Compose labels its containers and network, restore-live.sh its copies, seed_live its volume.
  while read -r kind thing; do
    labels=.Labels
    [[ "$kind" != container ]] || labels=.Config.Labels
    found=$(docker "$kind" inspect --format "{{index $labels \"com.docker.compose.project\"}} {{index $labels \"gd.barrels.live-restore\"}}" "$thing" </dev/null) || found=""
    if [[ " $found " != *" $name "* ]]; then
      echo "Left alone, not made by the rehearsal: $kind $thing"
      continue
    fi
    case "$kind" in container) docker rm -f "$thing" >/dev/null ;; volume) docker volume rm "$thing" >/dev/null ;; network) docker network rm "$thing" >/dev/null ;; esac
    echo "Removed: $kind $thing"
  done < <(ours)
  exit 0
fi
[[ "${1:-}" == run && $# == 3 ]] || stop_here "usage: restore-live-rehearsal.sh run <folder with dumps> <folder for the output> | clean"
seed=$(cd "$2" && pwd)
mkdir -p "$3"
out=$(cd "$3" && pwd)
[[ -z "$(ls -A "$out")" ]] || stop_here "$out is not empty. Give a new folder."
[[ -z "$(ours)" ]] || { ours; stop_here "these names are taken. Look at them, then run: $0 clean"; }
command -v age >/dev/null && command -v age-keygen >/dev/null || stop_here "age is not on this computer. Run: sudo apt install age"
for database in $databases; do [[ -s "$seed/$database.dump" ]] || stop_here "$seed/$database.dump is missing"; done

work="$out/work"
mkdir -p "$work"/{markers,locks,state,bin,server,backup}
export PG_UPGRADE_DIR="$work/markers" CORE_LOCK_DIR="$work/locks" DEPLOY_STATE_DIR="$work/state"
others > "$work/others-before"

# ── Steps and their output ──────────────────────────────────────────────────────────
number=0
# step <name> <exit code that is expected> <text that must be there, or -> <command...>
step() {
  local title=$1 expected=$2 text=$3 file code=0 verdict=OK started
  shift 3
  number=$((number + 1))
  file="$out/$(printf '%02d' "$number")-$title.txt"
  started=$(date +%s)
  { echo "\$ $*"; "$@"; } > "$file" 2>&1 || code=$?
  [[ "$code" == "$expected" ]] || verdict=WRONG
  [[ "$text" == - ]] || grep -qF -- "$text" "$file" || verdict=WRONG
  echo "[exit code $code, expected $expected; $(($(date +%s) - started)) s]" >> "$file"
  printf '%-6s %02d %-34s exit %s (expected %s) %4ss\n' "$verdict" "$number" "$title" "$code" "$expected" "$(($(date +%s) - started))" | tee -a "$out/summary.txt"
  [[ "$verdict" == OK ]] || { cat "$file"; stop_here "step $title did not answer as expected. Its output is in $file. Everything is left as it is; \"clean\" removes it."; }
}
live() { bash "$here/restore-live.sh" "$1" --environment rehearsal --confirm rehearsal "${@:2}"; }
db() { docker ps -q --filter "label=com.docker.compose.project=$name" --filter label=com.docker.compose.service=db; }
query() { docker exec "$(db)" psql -X -q -v ON_ERROR_STOP=1 -U app -d "$1" -tAc "$2"; }
# One sum over the data of every table; the table of the writing stand-in has its own check.
fingerprint() {
  local database sum
  for database in $databases; do
    # Without its warnings about circular references, which do not matter for a sum.
    sum=$(docker exec "$(db)" pg_dump -U app --data-only --exclude-table=public.rehearsal_writes "$database" 2>/dev/null | grep -vE '^(--|\\(un)?restrict )' | LC_ALL=C sort | sha256sum) || return 1
    echo "$database ${sum:0:32}"
  done
}
same_data() { fingerprint > "$work/now" || return 1; cat "$work/now"; diff "$1" "$work/now" && echo "same data as in ${1##*/}"; }

cat > "$work/live.env" <<'ENV'
POSTGRES_DB=app_prod
POSTGRES_USER=app
POSTGRES_PASSWORD=invented-0
WXWATCH_DB_NAME=wxwatch
WXWATCH_DB_USER=wxwatch
WXWATCH_DB_PASSWORD=invented-1
WXPRODUCTS_DB_NAME=wxproducts
WXPRODUCTS_DB_USER=wxproducts
WXPRODUCTS_DB_PASSWORD=invented-2
EREGISTER_DB_NAME=eregister
EREGISTER_DB_USER=eregister
EREGISTER_DB_PASSWORD=invented-3
JANITORIAL_DB_NAME=janitorial
JANITORIAL_DB_USER=janitorial
JANITORIAL_DB_PASSWORD=invented-4
TRANSPORT_DB_NAME=transport
TRANSPORT_DB_USER=transport
TRANSPORT_DB_PASSWORD=invented-5
CMS_DB_NAME=gms_cms
CMS_DB_USER=gms_cms
CMS_DB_PASSWORD=invented-6
FASTAPI_DB_USER=app_runtime
FASTAPI_DB_PASSWORD=invented-7
ENV
# The stand-ins get a tmpfs where the image declares a volume; Docker would make one without a name.
# db as in infra/docker/docker-compose.deploy.yml, without the port. "api" writes a row every second.
cat > "$work/compose.yml" <<COMPOSE
name: $name
services:
  db:
    image: $image
    mem_limit: 768m
    restart: always
    stop_grace_period: 60s
    env_file: [live.env]
    volumes:
      - pgdata:${REHEARSAL_MOUNT:-/var/lib/postgresql/data}
      - $here/../../infra/postgres/init-databases.sh:/docker-entrypoint-initdb.d/init-databases.sh:ro
      - $here/../../infra/postgres/grant-api-runtime.sh:/opt/grenmet/grant-api-runtime.sh:ro
      - $here/../../infra/postgres/grant-wxproducts-runtime.sh:/opt/grenmet/grant-wxproducts-runtime.sh:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U app -d app_prod"]
      interval: 2s
      retries: 30
  api:
    image: $image
    restart: always
    environment: { PGHOST: db, PGUSER: app, PGPASSWORD: invented-0, PGDATABASE: app_prod }
    tmpfs: ["${REHEARSAL_MOUNT:-/var/lib/postgresql/data}"]
    entrypoint: ["sh", "-c", "while sleep 1; do psql -X -q -c 'INSERT INTO public.rehearsal_writes DEFAULT VALUES'; done"]
  worker:
    image: $image
    restart: on-failure:3
    tmpfs: ["${REHEARSAL_MOUNT:-/var/lib/postgresql/data}"]
    entrypoint: ["sleep", "infinity"]
  redis:
    image: $image
    restart: always
    tmpfs: ["${REHEARSAL_MOUNT:-/var/lib/postgresql/data}"]
    entrypoint: ["sleep", "infinity"]
volumes:
  pgdata:
    external: true
    name: \${PGDATA_VOLUME}
COMPOSE

# What core.sh does with the marker, the volume and the database, and nothing else of it.
deploy() {
  local volume=$1 pin="$PG_UPGRADE_DIR/rehearsal.restored-volume" wanted
  [[ ! -e "$PG_UPGRADE_DIR/rehearsal.in-progress" ]] || { echo "refusing to deploy: a restore is under way"; return 1; }
  if [[ -e "$pin" ]]; then
    wanted=$(sed -n 's/^volume=//p' "$pin")
    [[ "$volume" == "$wanted" ]] || { echo "refusing to deploy on $volume: set CORE_PGDATA_VOLUME to $wanted"; return 1; }
  fi
  PGDATA_VOLUME=$volume docker compose -f "$work/compose.yml" -p "$name" up -d --wait db redis || return 1
  docker inspect --format '{{range .Mounts}}{{.Name}}{{println}}{{end}}' "$(db)" | grep -xF "$volume" || return 1
  docker exec "$(db)" bash /docker-entrypoint-initdb.d/init-databases.sh || return 1
  [[ "${2:-}" != first ]] || return 0
  docker exec "$(db)" bash /opt/grenmet/grant-api-runtime.sh || return 1
  docker exec "$(db)" bash /opt/grenmet/grant-wxproducts-runtime.sh || return 1
  [[ -z "${3:-}" ]] || same_data "$3" || return 1
  PGDATA_VOLUME=$volume docker compose -f "$work/compose.yml" -p "$name" up -d --wait || return 1
  echo "deployed on $volume"
}
seed_live() {
  docker volume create --label "gd.barrels.live-restore=$name" "${name}_pgdata"
  deploy "${name}_pgdata" first || return 1
  query postgres "CREATE ROLE app_runtime LOGIN PASSWORD 'invented-7'" || return 1
  query postgres "CREATE ROLE grenmet_monitor LOGIN NOINHERIT CONNECTION LIMIT 2 PASSWORD 'invented-8'; ALTER ROLE grenmet_monitor SET statement_timeout = '5s'; CREATE ROLE reporting NOLOGIN; GRANT reporting TO grenmet_monitor" || return 1
  local database
  for database in $databases; do
    docker exec -i "$(db)" pg_restore -U app -d "$database" --exit-on-error < "$seed/$database.dump" || return 1
  done
  query app_prod "CREATE TABLE public.rehearsal_writes (at timestamptz NOT NULL DEFAULT now())" || return 1
  deploy "${name}_pgdata"
}
# As the backup job: one file per database, encrypted. The key is made here and thrown away.
backup() {
  local database stamp
  stamp=$(date -u +%Y%m%d_%H%M%S)
  age-keygen -o "$work/throwaway-key" 2>/dev/null
  for database in $databases; do
    docker exec "$(db)" pg_dump -U app -d "$database" --format=custom --compress=9 |
      age -r "$(age-keygen -y "$work/throwaway-key")" -o "$work/backup/${database}_$stamp.dump.age" || return 1
  done
  ls -l "$work/backup"
}
damage() {
  query app_prod 'DELETE FROM platform.outbox; UPDATE "user" SET is_active = false' || return 1
  query wxwatch "CREATE TABLE public.typed_after_the_backup (id int); INSERT INTO public.typed_after_the_backup VALUES (1)" || return 1
  echo "damaged"
}
writes() { query app_prod "SELECT count(*) FROM public.rehearsal_writes"; }
nothing_writes() {
  local before after
  before=$(writes); sleep 4; after=$(writes)
  echo "rows written: $before, four seconds later $after"
  [[ "$before" == "$after" ]]
}
services_write() {
  local before after
  before=$(writes); sleep 4; after=$(writes)
  echo "rows written: $before, four seconds later $after"
  ((after > before))
}
policies() {
  docker ps -a --filter "label=com.docker.compose.project=$name" --format '{{.Label "com.docker.compose.service"}} {{.ID}}' | sort |
    while read -r service id; do echo "$service $(docker inspect --format '{{.State.Status}} {{.HostConfig.RestartPolicy.Name}}' "$id")"; done | tee "$work/policies"
  diff "$work/policies" <(printf 'api running always\ndb running always\nredis running always\nworker running on-failure\n')
}
# Kills the restore outright while the main database is being filled.
killed_restore() {
  local pid
  bash "$here/restore-live.sh" restore --environment rehearsal --confirm rehearsal --dumps "$work/server/live-restore-in" &
  pid=$!
  for _ in $(seq 1 600); do
    compgen -G "$work/markers/live-restore-*/restore.app_prod.log" >/dev/null && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.1
  done
  kill -9 "$pid"
  wait "$pid"
}
new_volume() { sed -n 's/^volume=//p' "$PG_UPGRADE_DIR/rehearsal.restored-volume"; }

# ssh stand-in: "the server" is a folder here.
printf '#!/bin/bash\ncd "%s" && shift && exec bash -c "$*"\n' "$work/server" > "$work/bin/ssh"
chmod +x "$work/bin/ssh"
send() { PATH="$work/bin:$PATH" bash "$here/restore-live-send.sh" "$work/backup" "$work/throwaway-key" me@server; }
versions() { docker version; docker compose version; echo "image $image"; docker image inspect --format '{{.Id}}' "$image" >/dev/null 2>&1 || docker pull "$image"; }
others_untouched() { others > "$work/others-after"; diff "$work/others-before" "$work/others-after" || { echo "the list above changed; was somebody else at work on this computer?"; return 1; }; echo "no other container or volume was made, removed or replaced"; }

echo "== Run 1: restore, killed halfway on purpose, switch, deploy"
step versions 0 - versions
step live-database 0 "deployed on ${name}_pgdata" seed_live
fingerprint > "$work/data-at-the-backup"
step backup 0 - backup
step damage 0 damaged damage
step services-write 0 - services_write
step send 0 "SENT: seven dumps" send
step status-before 0 "No restore is under way" live status
step stop 0 "Deploys and backups are refused" live stop
step nothing-writes 0 - nothing_writes
fingerprint > "$work/data-at-the-stop"
step deploy-refused-meanwhile 1 "a restore is under way" deploy "${name}_pgdata"
step restore-killed-halfway 137 - killed_restore
step status-after-the-kill 0 "phase restoring" live status
step switch-refused 1 "no copy that passed its checks" live switch
step old-data-untouched 0 "same data as in data-at-the-stop" same_data "$work/data-at-the-stop"
step restore-again 0 "PASSED: seven databases" live restore --dumps "$work/server/live-restore-in"
step switch 0 "CORE_PGDATA_VOLUME = ${name}_" live switch
restored=$(new_volume)
step deploy-with-the-old-name 1 "refusing to deploy" deploy "${name}_pgdata"
step deploy-with-the-new-name 0 "same data as in data-at-the-backup" deploy "$restored" "" "$work/data-at-the-backup"
step status-after-the-deploy 0 "$restored" live status
step services-write-again 0 - services_write
step services-as-before 0 - policies

echo "== Run 2: the way back to the old volume, after the deploy"
step back-refused 1 "accept-data-loss" live back
step back-with-consent 0 "CORE_PGDATA_VOLUME = ${name}_pgdata" live back --accept-data-loss
step deploy-on-the-old-volume 0 "same data as in data-at-the-stop" deploy "${name}_pgdata" "" "$work/data-at-the-stop"
step services-after-the-way-back 0 - policies

echo "== Run 3: the way back before a switch"
step stop-once-more 0 - live stop
step restore-once-more 0 "PASSED: seven databases" live restore --dumps "$work/server/live-restore-in"
step back-before-the-switch 0 "No deploy is needed" live back
step services-after-run-3 0 - policies
step old-data-still-untouched 0 "same data as in data-at-the-stop" same_data "$work/data-at-the-stop"

step others-untouched 0 "no other container" others_untouched
rm -f "$work/throwaway-key"
echo "REHEARSAL PASSED: $number steps. Output: $out. Remove what it made with: $0 clean" | tee -a "$out/summary.txt"
