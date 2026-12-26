#!/usr/bin/env bash
# Puts a backup in the place of a live core database, without ever writing into the
# volume that holds the present data. The steps for a person, and who decides what:
# docs/operations/restore-live.md. Run on the server, as the account that runs the deploys:
#
#   scripts/production/restore-live.sh <step> --environment staging|production \
#     --confirm <environment> [--dumps <directory>] [--accept-data-loss]
#
#   status   what is going on; changes nothing
#   stop     refuse deploys and backups, stop every service that uses the database
#   restore  build a new volume from the dumps in a separate container, and check it
#   switch   make the next deploy run on the new volume
#   back     return to the old volume, before or after the switch
#
# The dumps are decrypted before they come here; the private key never does.
#
# Files in PG_UPGRADE_DIR (default /var/backups/grenmet/pg-major-upgrade), which core.sh
# and the backup jobs read:
#   <env>.in-progress      with kind=live-restore; no deploy and no backup while it exists
#   <env>.restored-volume  written by switch and back; core.sh then deploys on no other volume
#                          (a later postgres-major-upgrade.sh moves it to its new volume)
#
# "rehearsal" is a third environment, for a computer that serves nobody: its project is
# grenmet-rehearsal, and it refuses to use the directories of a real server.
set -euo pipefail
umask 077

usage() {
  echo "usage: scripts/production/restore-live.sh status|stop|restore|switch|back --environment staging|production --confirm <environment> [--dumps <directory>] [--accept-data-loss]"
}
reported=false failed_line="?"
refuse() {
  reported=true
  echo "restore-live: $*" >&2
  usage >&2
  exit 2
}
fail() {
  reported=true
  echo "STOPPED: $*" >&2
  exit 1
}
# A stop that no message above explains. It names the line, never the command or its values.
unexpected() {
  local status=$?
  if ((status != 0)) && ! $reported; then
    echo "STOPPED: the step $step ended unexpectedly (restore-live.sh, line $failed_line, exit code $status). Read the message above this line, if there is one. Run the same command again, or go back (docs/operations/restore-live.md, The way back)." >&2
  fi
  exit "$status"
}

step=${1:-}
case "$step" in
  status | stop | restore | switch | back) shift ;;
  -h | --help) usage; exit 0 ;;
  *) refuse "the first word must be status, stop, restore, switch or back" ;;
esac
environment="" confirm="" dumps="" accept_data_loss=false
while (($# > 0)); do
  case "$1" in
    --environment | --confirm | --dumps)
      (($# >= 2)) || refuse "$1 needs a value"
      case "$1" in --environment) environment=$2 ;; --confirm) confirm=$2 ;; *) dumps=$2 ;; esac
      shift 2 ;;
    --accept-data-loss) accept_data_loss=true; shift ;;
    *) refuse "unknown argument '$1'" ;;
  esac
done
case "$environment" in
  production) project=grenmet ;;
  staging) project=grenmet-staging ;;
  rehearsal)
    project=grenmet-rehearsal
    : "${PG_UPGRADE_DIR:?a rehearsal needs its own directory}" "${CORE_LOCK_DIR:?a rehearsal needs its own directory}" \
      "${DEPLOY_STATE_DIR:?a rehearsal needs its own directory}" ;;
  *) refuse "--environment must be staging or production" ;;
esac
[[ "$confirm" == "$environment" ]] || refuse "--confirm must repeat the environment name ('$environment')"
[[ "$step" == restore ]] || [[ -z "$dumps" ]] || refuse "--dumps only applies to restore"
[[ "$step" == back ]] || ! $accept_data_loss || refuse "--accept-data-loss only applies to back"

# -E: the line is also known when a function stops. Subshells keep their line to themselves
# and do not run the EXIT trap, so this is said once.
set -E
trap 'failed_line=$LINENO' ERR
trap unexpected EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

work_root=${PG_UPGRADE_DIR:-/var/backups/grenmet/pg-major-upgrade}
[[ "$work_root" == /* ]] || refuse "PG_UPGRADE_DIR must be an absolute path"
marker="$work_root/$environment.in-progress"
pin="$work_root/$environment.restored-volume"
migration_record="${DEPLOY_STATE_DIR:-$HOME/.local/state/grenmet-deploy}/$project/migrated"
sql_scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../infra/postgres" && pwd)"
label=gd.barrels.live-restore
min_free_gb=${RESTORE_LIVE_MIN_FREE_GB:-5}
[[ "$min_free_gb" =~ ^[0-9]{1,3}$ ]] || refuse "RESTORE_LIVE_MIN_FREE_GB must be 0 to 999"

# Another account cannot delete the right record of finished migrations, and files it
# leaves behind can lock the deploys out.
if [[ "$environment" != rehearsal ]]; then
  runner=$(ps -o user:64= -C Runner.Listener | tr -d ' ' | sort -u) || true
  [[ -n "$runner" && "$runner" == "$(id -un)" ]] ||
    fail "Run this as the account that runs the deploys: docs/operations/restore-live.md, step 1. Nothing was changed."
fi
docker version --format '{{.Server.Version}}' >/dev/null || fail "Docker does not answer. Nothing was changed."

value_of() { sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -n 1; }
db_containers() {
  docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=db"
}
volume_of() {
  docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{.Destination}}{{println}}{{end}}{{end}}' "$1" |
    awk '$2 == "/var/lib/postgresql/data" || $2 == "/var/lib/postgresql" {print $1; exit}'
}
volume_exists() { docker volume inspect "$1" >/dev/null 2>&1; }
# Only a volume that restore made may be removed, and never the one with the old data.
may_remove() {
  [[ "$1" != "$old_volume" && "$(docker volume inspect --format "{{index .Labels \"$label\"}}" "$1")" == "$project" ]]
}
# No -i: callers read lists on stdin, which an attached exec would swallow.
sql() {
  docker exec "$1" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -tA -F "	" -c "$2"' sh "$2" "$3"
}
missing_lines() { LC_ALL=C comm -23 <(LC_ALL=C sort -u "$1") <(LC_ALL=C sort -u "$2"); }

phase="" kind="" old_volume="" new_volume="" run_dir="" copy=""
read_marker() {
  [[ -e "$marker" ]] || return 0
  kind=$(value_of "$marker" kind)
  [[ "$kind" == live-restore ]] || fail "$marker belongs to an unfinished PostgreSQL upgrade. Finish or roll back that first (docs/operations/postgres-18-upgrade.md). Nothing was changed."
  phase=$(value_of "$marker" phase)
  old_volume=$(value_of "$marker" source_volume)
  new_volume=$(value_of "$marker" volume)
  run_dir=$(value_of "$marker" run)
  copy=$(value_of "$marker" container)
  [[ -n "$phase" && -n "$old_volume" && -d "$run_dir" ]] ||
    fail "$marker cannot be read, or its folder is gone. Change nothing and ask for help."
}
# Replaced in one move, so a stop halfway never leaves half a marker.
write_marker() {
  phase=$1
  printf 'kind=live-restore\nphase=%s\nvolume=%s\nsource_volume=%s\nrun=%s\ncontainer=%s\nwritten=%s\n' \
    "$phase" "$new_volume" "$old_volume" "$run_dir" "$copy" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$marker.new"
  chmod 644 "$marker.new"
  mv -f "$marker.new" "$marker"
}
# write_pin <volume of the next deploy> <the other one> <restored|back>
write_pin() {
  printf 'volume=%s\nprevious=%s\nstate=%s\nrun=%s\n' "$1" "$2" "$3" "$run_dir" > "$pin.new"
  chmod 644 "$pin.new"
  mv -f "$pin.new" "$pin"
}

# The services that use the database, in <run>/stopped: <id> <service> <restart policy>.
# Their policy is "no" meanwhile, so that a reboot of the server starts none of them.
stop_services() {
  local id service policy
  if [[ ! -s "$run_dir/stopped" ]]; then
    docker ps --filter "label=com.docker.compose.project=$project" --format '{{.ID}} {{.Label "com.docker.compose.service"}}' |
      awk '$2 != "db" && $2 != "redis" && $2 != "proxy" && $2 != "traefik-socket-proxy"' > "$run_dir/running"
    while read -r id service; do
      policy=$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}{{if .HostConfig.RestartPolicy.MaximumRetryCount}}:{{.HostConfig.RestartPolicy.MaximumRetryCount}}{{end}}' "$id" </dev/null)
      echo "$id $service ${policy:-no}"
    done < "$run_dir/running" > "$run_dir/stopped.new"
    mv -f "$run_dir/stopped.new" "$run_dir/stopped"
  fi
  while read -r id service policy; do
    docker update --restart=no "$id" >/dev/null </dev/null
  done < "$run_dir/stopped"
  # shellcheck disable=SC2046
  [[ ! -s "$run_dir/stopped" ]] || docker stop --time 60 $(cut -d' ' -f1 "$run_dir/stopped") >/dev/null
  echo "Stopped: $(cut -d' ' -f2 "$run_dir/stopped" | sort | tr '\n' ' ')"
}
restore_policies() {
  local id service policy
  while read -r id service policy; do
    docker inspect --format '{{.Id}}' "$id" >/dev/null 2>&1 </dev/null || continue
    docker update --restart="$policy" "$id" >/dev/null </dev/null || return 1
  done < "$run_dir/stopped"
}
# waiting <table> <name for the reader> <condition> [<column to count by>]: what the worker
# would send from the copy as soon as it runs.
waiting() {
  local there counts=""
  if ! there=$(sql "$copy" "$main" "SELECT to_regclass('$1') IS NOT NULL" 2>/dev/null) ||
    { [[ "$there" == t ]] && ! counts=$(sql "$copy" "$main" "SELECT ${4:-'all'}, count(*) FROM $1 WHERE $3 GROUP BY 1 ORDER BY 1" 2>/dev/null); }; then
    echo "  $2: could not be counted. Treat it as not 0."
    return 0
  fi
  [[ "$there" == t ]] || return 0
  if [[ -z "$counts" ]]; then echo "  $2: 0"; else awk -F '\t' -v name="$2" '{ print "  " name ", " $1 ": " $2 }' <<<"$counts"; fi
}
# A deploy makes a new db container only when there is none: Compose does not have to
# notice that only the name of the volume changed. The volume itself stays.
remove_db_container() {
  local id
  for id in $(db_containers); do
    docker logs "$id" > "$run_dir/db-$id.log" 2>&1 || true
    docker stop --time 120 "$id" >/dev/null
    docker rm "$id" >/dev/null
  done
}
remove_copy_container() {
  local id
  for id in $(docker ps -aq --filter "label=$label=$project"); do docker rm -f "$id" >/dev/null; done
}
forget_migrations() {
  rm -rf "$migration_record"
  echo "Removed the record of finished migrations: the next deploy runs them."
}
deploy_next() {
  echo
  echo "NEXT, by the owner:"
  echo "  1. GitHub, Settings, Environments, $environment, Environment variables: CORE_PGDATA_VOLUME = $1"
  echo "  2. Run the deploy of the release that was live."
  echo "Until the variable has that value, a deploy stops before it changes anything."
}

if [[ "$step" == status ]]; then
  read_marker
  echo "Environment $environment, project $project"
  for id in $(db_containers); do
    echo "db container $id: $(docker inspect --format '{{.State.Status}}' "$id"), volume $(volume_of "$id")"
  done
  if [[ -n "$phase" ]]; then
    echo "A restore is under way: phase $phase, old volume $old_volume, new volume ${new_volume:-none yet}. Deploys and backups are refused."
  else
    echo "No restore is under way."
  fi
  if [[ -e "$pin" ]]; then
    wanted=$(value_of "$pin" volume)
    echo "Deploys run only on the volume $wanted (before that: $(value_of "$pin" previous))."
    [[ -n "$phase" || "$(for id in $(db_containers); do volume_of "$id"; done)" == "$wanted" ]] || echo "That deploy has not run yet."
  fi
  exit 0
fi

mkdir -p "$work_root"
chmod 755 "$work_root"
exec 9>"${CORE_LOCK_DIR:-/var/lock}/grenmet-core-$environment.lock"
flock -w "${PG_UPGRADE_LOCK_WAIT:-60}" 9 || fail "A deploy or a backup is running. Nothing was changed. Run this again when it has finished."
read_marker

case "$step" in
  stop)
    if [[ -n "$phase" ]]; then
      [[ "$phase" == stopping || "$phase" == stopped ]] || fail "A restore is under way (phase $phase), so this is not the next step. Run status. Nothing was changed."
    else
      db=$(db_containers)
      [[ -n "$db" && "$db" != *$'\n'* ]] || fail "Expected one db container of project $project, found: ${db:-none}. Nothing was changed."
      image=$(docker inspect --format '{{.Config.Image}}' "$db")
      [[ "$image" != */postgres-walg[@:]* ]] || fail "Point-in-time recovery is on, and this script does not know it (docs/operations/pitr.md). Nothing was changed."
      old_volume=$(volume_of "$db")
      [[ -n "$old_volume" ]] || fail "The db container has no data volume. Nothing was changed."
      run_dir=$(mktemp -d "$work_root/live-restore-$environment-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")
    fi
    prior_phase=$phase
    if [[ -z "$prior_phase" ]]; then
      date -u +'%Y-%m-%d %H:%M:%S' > "$run_dir/stop-started"
    elif [[ "$prior_phase" == stopped ]]; then
      # Remember the first confirmed cutoff even if a repeated stop fails.
      [[ -s "$run_dir/stop-time" ]] || fail "Missing the previous stop time. Check the restore folder before continuing."
      touch "$run_dir/stop-confirmed"
    fi
    # Restore must stay blocked until this attempt stops every service.
    write_marker stopping
    stop_services
    stopped_at=$(date -u +'%Y-%m-%d %H:%M:%S')
    if [[ ! -e "$run_dir/stop-confirmed" ]]; then
      printf '%s\n' "$stopped_at" > "$run_dir/stop-time"
    fi
    if [[ "$prior_phase" == stopping ]]; then
      # Some workers may have stopped before other services.
      printf '%s\n' "$stopped_at" > "$run_dir/stop-resumed"
    fi
    write_marker stopped
    echo "The database still runs on $old_volume. Deploys and backups are refused from now on."
    echo "NEXT: restore. To undo this step: back." ;;

  restore)
    [[ -n "$phase" ]] || fail "Run stop first. Nothing was changed."
    [[ "$phase" != verified ]] || fail "The copy $new_volume is there and passed its checks. NEXT: switch."
    [[ "$phase" == stopped || "$phase" == restoring ]] || fail "This cannot follow phase $phase. Run status. Nothing was changed."
    [[ "$dumps" == /* && -d "$dumps" ]] || fail "Give the folder with the decrypted dumps: --dumps /full/path. Nothing was changed."
    db=$(db_containers)
    [[ -n "$db" && "$db" != *$'\n'* && "$(volume_of "$db")" == "$old_volume" ]] ||
      fail "The db container on $old_volume is gone; its settings are needed. Nothing was changed."
    # What an earlier attempt left. It was never used, and the dumps are still here.
    remove_copy_container
    if [[ -n "$new_volume" ]] && volume_exists "$new_volume"; then
      may_remove "$new_volume" ||
        fail "The volume $new_volume was not made by this script. Nothing was changed."
      docker volume rm "$new_volume" >/dev/null
      echo "Removed the unfinished copy $new_volume of the last attempt."
    fi

    image=$(docker inspect --format '{{.Config.Image}}' "$db")
    [[ "$image" =~ ^(postgres:|postgis/postgis:)(17|18)[^0-9] ]] || fail "The live database runs the image $image, which this script does not know."
    major=${BASH_REMATCH[2]}
    # render-env.py reads the major from the name, and a volume without it counts as 17.
    stamp=$(date -u +%Y%m%dt%H%M%S)
    if ((major == 17)); then new_volume="${project}_pgdata_r$stamp" mount=/var/lib/postgresql/data; else new_volume="${project}_r${stamp}_pgdata$major" mount=/var/lib/postgresql; fi
    volume_exists "$new_volume" && fail "The volume $new_volume is there already. Run this again."
    docker_root=$(docker info --format '{{.DockerRootDir}}')
    free_kb=$(df -Pk "$docker_root" | awk 'NR == 2 {print $4}')
    ((free_kb >= min_free_gb * 1024 * 1024)) || fail "$((free_kb / 1024)) MB free on $docker_root, $min_free_gb GB needed. The services stay stopped; free space and run this again, or run back."

    copy="$project-live-restore-$stamp"
    write_marker restoring
    docker volume create --label "$label=$project" "$new_volume" >/dev/null
    # No network, and only the settings that the provisioning scripts read. They go from
    # one container to the other and are neither printed nor written down.
    docker run -d --name "$copy" --label "$label=$project" --network none --memory 1g --restart no \
      --env-file <(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$db" | grep -E '^(POSTGRES_(DB|USER|PASSWORD|INITDB_ARGS)|[A-Z]+_DB_(NAME|USER|PASSWORD))=') \
      -v "$new_volume:$mount" -v "$dumps:/dumps:ro" -v "$sql_scripts:/opt/grenmet:ro" "$image" >/dev/null
    # The first start runs a server without TCP for its set-up; only the real one answers there.
    for _ in $(seq 1 60); do
      if docker exec "$copy" sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER"'; then break; fi
      sleep "${RESTORE_LIVE_POLL_SECONDS:-2}"
    done
    docker exec "$copy" sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER"' || fail "The new database did not start. Run this again, or run back."
    echo "New volume $new_volume, container $copy, image ${image%%@*}"

    # Every database a deploy provisions, with the role that must own it.
    # shellcheck disable=SC2016
    docker exec "$copy" bash -c 'echo "$POSTGRES_DB $POSTGRES_USER"
      for domain in WXWATCH WXPRODUCTS EREGISTER JANITORIAL TRANSPORT CMS; do
        name="${domain}_DB_NAME" user="${domain}_DB_USER"; echo "${!name} ${!user}"
      done' > "$run_dir/databases"
    [[ "$(grep -cE '^[A-Za-z_][A-Za-z0-9_]* [A-Za-z_][A-Za-z0-9_]*$' "$run_dir/databases")" == 7 ]] || fail "The live database container does not name all seven databases. Run back."
    main=$(head -n 1 "$run_dir/databases" | cut -d' ' -f1)

    # The dumps: complete, of the right databases, and of one backup run. The main database
    # records how far the others are, so dumps of different runs do not fit together.
    first="" last=""
    echo "The dumps, which must all be of one backup run:"
    while read -r database owner; do
      [[ -s "$dumps/$database.dump" ]] || fail "$dumps/$database.dump is missing or empty. All seven are needed. Send it, then run this again, or run back."
      [[ "$(head -c 5 "$dumps/$database.dump" | tr -d '\0')" == PGDMP ]] || fail "$database.dump is not a decrypted dump. Send it again, then run this again."
      docker exec "$copy" pg_restore --list "/dumps/$database.dump" > "$run_dir/list.$database" || fail "$database.dump cannot be read. Send it again, then run this again."
      [[ "$(sed -n 's/^; *dbname: //p' "$run_dir/list.$database")" == "$database" ]] || fail "$database.dump is a dump of another database. Send the right one, then run this again."
      made=$(sed -n 's/^; Archive created at //p' "$run_dir/list.$database")
      seconds=$(date -ud "$made" +%s) || fail "$database.dump does not say when it was made."
      echo "  $database: made $(date -ud "@$seconds" +'%Y-%m-%d %H:%M:%S') UTC"
      [[ -n "$first" ]] && ((first <= seconds)) || first=$seconds
      [[ -n "$last" ]] && ((last >= seconds)) || last=$seconds
      # Reads the whole dump, without printing any of it: rows per table, and every role it names.
      docker exec "$copy" sh -c 'pg_restore -f - "/dumps/$1.dump"' sh "$database" |
        awk -v rows_file="$run_dir/rows.$database" -v roles_file="$run_dir/roles.$database" '
          function role(name) { gsub(/^"|"?;?$/, "", name); if (name ~ /^[A-Za-z_][A-Za-z0-9_-]*$/) print name > roles_file }
          BEGIN { printf "" > rows_file; printf "" > roles_file }
          rows_follow && $0 == "\\." { print table "\t" rows > rows_file; rows_follow = 0; next }
          rows_follow { rows++; next }
          /^COPY .* FROM stdin;$/ { table = $2; gsub(/"/, "", table); rows = 0; rows_follow = 1; next }
          /^ALTER .* OWNER TO [^ ]+;$/ { role($NF) }
          /^ALTER DEFAULT PRIVILEGES FOR ROLE / { role($6) }
          /^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) .*;$/ { for (i = 2; i < NF; i++) if ($i == "TO" || $i == "FROM") role($(i + 1)) }
          END { if (rows_follow) exit 1 }' ||
        fail "$database.dump is cut off. Send it again, then run this again."
    done < "$run_dir/databases"
    # The backup job is ended after 30 minutes (timeout-minutes in backup-database.yml).
    ((last - first <= 1800)) || fail "The dumps are not of one backup run: they are $(((last - first) / 60)) minutes apart. Send seven of the same run, then run this again."
    echo "Backup of $(date -ud "@$first" +'%Y-%m-%d %H:%M') UTC. What was entered after that is not in it."

    # Roles first: the dumps give every table to its owner and name the rights of others.
    docker exec "$copy" bash /opt/grenmet/init-databases.sh > "$run_dir/init-databases.log"
    # shellcheck disable=SC2016
    docker exec -i "$copy" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres' >/dev/null 2>&1 <<'SQL' ||
\getenv role FASTAPI_DB_USER
\getenv password FASTAPI_DB_PASSWORD
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'role', :'password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
SQL
      fail "The login of the applications could not be made. Run this again, or run back."
    role_sql="SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY 1"
    old_answers=false
    if sql "$db" postgres "$role_sql" > "$run_dir/roles-old" 2>/dev/null; then old_answers=true; else : > "$run_dir/roles-old"; fi
    sort -u "$run_dir"/roles.* "$run_dir/roles-old" | grep -vxE 'PUBLIC|pg_.*' > "$run_dir/roles-needed" || true
    sql "$copy" postgres "$role_sql" > "$run_dir/roles-new"
    missing=$(missing_lines "$run_dir/roles-needed" "$run_dir/roles-new")
    if [[ -n "$missing" ]] && $old_answers; then
      # Roles made by hand, such as the one for monitoring, with their password hashes.
      docker exec "$db" sh -c 'pg_dumpall -U "$POSTGRES_USER" --globals-only' |
        awk 'NR == FNR { want[$0] = 1; next }
          function bare(name) { gsub(/^"|"?;?$/, "", name); return name }
          /^(CREATE|ALTER) ROLE / && (bare($3) in want) { print }
          /^GRANT / { for (i = 2; i < NF; i++) if ($i == "TO" && (bare($(i + 1)) in want)) { print; next } }' <(printf '%s\n' "$missing") - |
        docker exec -i "$copy" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres' >/dev/null 2>&1 ||
        fail "The roles that were made by hand could not be copied: $(tr '\n' ' ' <<<"$missing"). Run this again, or run back."
      sql "$copy" postgres "$role_sql" > "$run_dir/roles-new"
      still_missing=$(missing_lines "$run_dir/roles-needed" "$run_dir/roles-new")
      copied=$(missing_lines <(printf '%s\n' "$missing") <(printf '%s\n' "$still_missing"))
      [[ -z "$copied" ]] || echo "Copied from the live server: $(tr '\n' ' ' <<<"$copied")"
      missing=$still_missing
    fi
    if [[ -n "$missing" ]]; then
      while IFS= read -r role; do sql "$copy" postgres "CREATE ROLE \"$role\" NOLOGIN" </dev/null; done <<<"$missing"
      echo "WARNING: the live server does not answer or no longer has these roles, so they have no login until somebody makes them again: $(tr '\n' ' ' <<<"$missing")"
    fi

    while read -r database owner; do
      # As the administrator, and without --no-owner: every table goes to the owner it had.
      # The log can quote rows, so only the lines of pg_restore itself are shown.
      docker exec "$copy" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error "/dumps/$1.dump"' sh "$database" > "$run_dir/restore.$database.log" 2>&1 </dev/null || {
        grep '^pg_restore: error:' "$run_dir/restore.$database.log" | cut -c1-300 | head -n 5 >&2 || true
        fail "Restoring $database failed. Run this again, or run back."
      }
    done < "$run_dir/databases"
    # What the deploy will run. It stops when an owner is wrong, so better here than there.
    docker exec "$copy" bash /opt/grenmet/init-databases.sh > "$run_dir/init-databases.log" || fail "The deploy would refuse these databases (init-databases.sh, message above). Run back."
    docker exec "$copy" bash /opt/grenmet/grant-api-runtime.sh || fail "The deploy would refuse the main database (message above). Run back."
    docker exec "$copy" bash /opt/grenmet/grant-wxproducts-runtime.sh || fail "The deploy would refuse the weather database (message above). Run back."
    docker exec "$copy" sh -c 'vacuumdb -U "$POSTGRES_USER" --all --analyze-only --quiet'

    # The checks. Rows and owners against the dumps, not against the damaged database.
    not_extension="NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')"
    tables="FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND $not_extension"
    count_sql="SELECT n.nspname || '.' || c.relname, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM ONLY %I.%I', n.nspname, c.relname), false, true, '')))[1]::text $tables AND c.relkind = 'r'"
    owner_sql="SELECT n.nspname || '.' || c.relname || ' ' || pg_get_userbyid(c.relowner) $tables AND c.relkind IN ('r', 'p')"
    problems=0
    printf '\n%-14s %-14s %8s %10s %12s  %s\n' database owner tables rows "rows now" revision
    while read -r database owner; do
      sql "$copy" "$database" "$count_sql" > "$run_dir/restored.$database"
      sql "$copy" "$database" "$owner_sql" > "$run_dir/owners.$database"
      # Lines such as: 215; 1259 16390 TABLE public user app
      awk '$4 == "TABLE" && $5 != "DATA" && $5 != "ATTACH" { print $5 "." $6 " " $NF }' "$run_dir/list.$database" > "$run_dir/owners-dump.$database"
      if [[ -n "$(missing_lines "$run_dir/rows.$database" "$run_dir/restored.$database")$(missing_lines "$run_dir/restored.$database" "$run_dir/rows.$database")" ]]; then
        echo "$database: the number of rows differs from the dump (rows.$database, restored.$database)" >&2
        problems=1
      fi
      if [[ -n "$(missing_lines "$run_dir/owners-dump.$database" "$run_dir/owners.$database")" ]]; then
        echo "$database: a table has another owner than in the dump (owners-dump.$database, owners.$database)" >&2
        problems=1
      fi
      actual=$(sql "$copy" postgres "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '$database'")
      [[ "$actual" == "$owner" ]] || { echo "$database belongs to $actual, not to $owner" >&2; problems=1; }
      version_table=$(sql "$copy" "$database" "SELECT format('%I.%I', n.nspname, c.relname) $tables AND c.relkind = 'r' AND c.relname ~ 'alembic_version\$' ORDER BY 1 LIMIT 1")
      revision=-
      [[ -z "$version_table" ]] || revision=$(sql "$copy" "$database" "SELECT string_agg(version_num, ',' ORDER BY version_num) FROM $version_table")
      # Payload keeps its own list; every other database must say how far it is.
      if [[ -z "$revision" || ( "$revision" == - && "$owner" != "$(docker exec "$copy" printenv CMS_DB_USER </dev/null)" ) ]]; then
        echo "$database has no migration revision" >&2
        problems=1
      fi
      now="?"
      if $old_answers && sql "$db" "$database" "$count_sql" > "$run_dir/live.$database" 2>/dev/null; then now=$(awk -F '\t' '{s += $2} END {print s + 0}' "$run_dir/live.$database"); fi
      printf '%-14s %-14s %8s %10s %12s  %s\n' "$database" "$owner" "$(grep -c . "$run_dir/restored.$database" || true)" \
        "$(awk -F '\t' '{s += $2} END {print s + 0}' "$run_dir/restored.$database")" "$now" "$revision"
    done < "$run_dir/databases"
    ((problems == 0)) || fail "The copy is not equal to the dumps (above; the files are in $run_dir). Nothing uses it. Run this again, or run back."
    # What was due when the backup was made has gone out since; it would go out again. Only
    # what was due before the stop: later mail was sent by nobody and must still go. The page
    # has the same conditions in its UPDATEs. 5 is the number of attempts of the worker.
    stop_time=$(cat "$run_dir/stop-time")
    echo
    echo "Waiting in the copy and due before the site stopped, so probably sent already. For what is not 0: docs/operations/restore-live.md, step 5."
    echo "stop_time=$stop_time"
    if [[ -s "$run_dir/stop-resumed" ]]; then
      echo "WARNING: interrupted stop. Check individual deliveries before holding anything back in step 5."
      if [[ -s "$run_dir/stop-started" ]]; then
        echo "stop_started=$(cat "$run_dir/stop-started")"
      else
        echo "stop_started=unknown (check the operator log)"
      fi
      echo "stop_resumed=$(cat "$run_dir/stop-resumed")"
    fi
    waiting platform.outbox "messages (platform.outbox)" "status = 'pending' AND next_attempt_at <= '$stop_time'" topic
    waiting public.outbound_email "mail (outbound_email)" "(status = 'pending' OR (status = 'failed' AND next_retry_at <= '$stop_time' AND attempts < 5)) AND NOT EXISTS (SELECT FROM platform.outbox o WHERE o.topic = 'email.deliver' AND o.dedupe_key = outbound_email.id::text AND o.status = 'pending')"
    waiting public.notification_delivery "mail (notification_delivery)" "status = 'pending' OR (status = 'failed' AND next_retry_at <= '$stop_time' AND attempts < 5)"
    waiting cap.job_event "warnings (cap.job_event)" "kind IN ('publish.email', 'publish.push', 'publish.webhooks', 'publish.wis2box') AND (status IN ('QUEUED', 'RUNNING') OR (status = 'FAILED' AND attempts < 5))" kind
    waiting public.eregister_send "eRegister hours for WIS2 (eregister_send)" "target = 'wis2' AND status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= '$stop_time')"
    waiting public.content_distribution_delivery "social posts (content_distribution_delivery)" "platform <> 'whatsapp' AND (status = 'scheduled' OR (status = 'pending' AND publish_at <= '$stop_time'))" platform
    write_marker verified
    echo
    echo "PASSED: seven databases, every row and every owner as in the dumps, and the checks of a deploy."
    echo "Nothing uses the copy yet. Look at it: docker exec -it $copy sh -c 'psql -v stop_time=\"$stop_time\" -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\"'"
    echo "NEXT: switch. To give up: back." ;;

  switch)
    [[ "$phase" == verified || "$phase" == switching ]] || fail "There is no copy that passed its checks (phase ${phase:-none}). Nothing was changed."
    for volume in "$new_volume" "$old_volume"; do
      volume_exists "$volume" || fail "The volume $volume is gone. Change nothing and ask for help."
    done
    # Before the phase changes, so that back still finds everything in its place.
    if docker inspect --format '{{.Id}}' "$copy" >/dev/null 2>&1; then
      docker stop --time 120 "$copy" >/dev/null
      [[ "$(docker inspect --format '{{.State.ExitCode}}' "$copy")" == 0 ]] || fail "The copy did not close cleanly. Run back, then start again from stop."
    fi
    write_marker switching
    remove_copy_container
    remove_db_container
    forget_migrations
    restore_policies || fail "The restart settings of the services could not be put back. Run this step again."
    write_pin "$new_volume" "$old_volume" restored
    rm -f "$marker"
    echo "The next deploy runs on $new_volume. The old data is untouched in $old_volume: do not delete it."
    deploy_next "$new_volume" ;;

  back)
    if [[ "$phase" =~ ^(stopping|stopped|restoring|verified|restarting)$ ]]; then
      # Not switched: the database never stopped, so the services just start again. When
      # they cannot, a deploy on the same old volume makes them new.
      db=$(db_containers) deploy_reason="" second_try=false
      [[ "$phase" != restarting ]] || second_try=true
      volume_exists "$old_volume" || fail "The volume $old_volume is gone. Change nothing and ask for help."
      remove_copy_container
      if [[ -n "$new_volume" ]] && volume_exists "$new_volume"; then
        if ! may_remove "$new_volume"; then
          echo "The volume $new_volume was not made by this script, so it stays. Ask for help before anybody removes it."
        elif [[ "$phase" == verified || "$phase" == restarting ]]; then
          echo "The copy that passed its checks stays in the volume $new_volume."
        else
          docker volume rm "$new_volume" >/dev/null
        fi
      fi
      # From here on people may enter data again, so no switch may follow.
      write_marker restarting
      if [[ -s "$run_dir/stopped" ]]; then
        restore_policies || fail "The restart settings of the services could not be put back. Run this step again."
      fi
      if [[ -z "$db" ]]; then
        deploy_reason="The db container is gone"
      elif ! { docker start "$db" && { [[ ! -s "$run_dir/stopped" ]] || cut -d' ' -f1 "$run_dir/stopped" | xargs docker start; }; } >/dev/null; then
        $second_try || fail "Not every service started. Run this step again; if they do not start then either, it makes the way free for a deploy."
        deploy_reason="Not every service started, for the second time"
      fi
      # Only this script removes the marker, and only when the restart settings are back.
      rm -f "$marker"
      if [[ -n "$deploy_reason" ]]; then
        echo "$deploy_reason. The data is untouched in $old_volume, and deploys are possible again."
        echo "NEXT, by the owner: run the deploy of the release that was live; it starts or replaces the containers. Leave CORE_PGDATA_VOLUME as it is: the volume is $old_volume."
        exit 0
      fi
      echo "Back: the services run on $old_volume as before. No deploy is needed. Check the site."
      exit 0
    fi
    if [[ -z "$phase" ]]; then
      [[ "$(value_of "$pin" state)" == restored ]] || fail "No restored copy is in use here, so there is nothing to go back from. Run status. Nothing was changed."
      new_volume=$(value_of "$pin" volume) old_volume=$(value_of "$pin" previous)
      volume_exists "$old_volume" || fail "The volume $old_volume is gone, so there is no way back. Nothing was changed."
      # Without a db container it is still possible that a deploy ran and somebody removed it.
      if ! $accept_data_loss; then
        fail "The services may have run on $new_volume. What was entered there is not in $old_volume. If the owner agrees to leave it behind, run back with --accept-data-loss. Nothing was changed."
      fi
      run_dir=$(mktemp -d "$work_root/live-restore-$environment-$(date -u +%Y%m%dT%H%M%SZ)-back.XXXXXX")
    fi
    # Phase switching or going-back continues here as well.
    copy=""
    if [[ "$phase" == switching ]]; then remove_copy_container; fi
    write_marker going-back
    stop_services
    remove_db_container
    forget_migrations
    restore_policies || fail "The restart settings of the services could not be put back. Run this step again."
    write_pin "$old_volume" "$new_volume" back
    rm -f "$marker"
    echo "The next deploy runs on the old volume $old_volume again. The restored copy stays in $new_volume."
    deploy_next "$old_volume" ;;
esac
