#!/usr/bin/env bash
# Grenmet server health check. READ ONLY: changes nothing, restarts nothing.
# Run from your own machine, so nothing is copied to the server:
#   ssh -t deploy@<host> "$(cat scripts/ops/server-check.sh)" | tee ~/server-check.txt
# The output describes a live server: keep it out of this public repository.
# Prints names, counts and sizes. Never prints environment values or file contents. Error messages
# can carry secrets, so they are only counted; the one log text shown is proxy certificate errors.
export LC_ALL=C TERM=dumb
# Ask for the sudo password once (some checks need it). Skipping it is fine.
sudo -n true 2>/dev/null || sudo -v -p 'sudo password (Enter 3 times to skip): ' || true

s() { sudo -n timeout 40 "$@" 2>/dev/null; }
t() { timeout 40 "$@" 2>/dev/null; }
h() { printf '\n== %s ==\n' "$1"; }
# Lines matching a pattern in a command's output, or "?" if the command could not be run.
count() {
  local p=$1 o; shift
  if o=$("$@" 2>&1); then printf '%s' "$o" | grep -ciE -- "$p"; else echo '?'; fi
}
D=docker; t docker ps -q >/dev/null || D="sudo -n docker"
d() { timeout 40 $D "$@" 2>/dev/null; }

# Last line of defence: hide addresses, e-mails, URL logins and long tokens.
mask() {
  sed -E \
    -e 's#://[^/@ ]+@#://***@#g' \
    -e 's/@([A-Za-z0-9_-]*)\.(timer|service)\b/qQa\1.\2/g' \
    -e 's/[[:alnum:]._%+-]+@[[:alnum:]-]+(\.[[:alnum:]-]+)*\.[[:alpha:]]{2,}/<email>/g' \
    -e 's/\b(127\.[0-9]+\.[0-9]+\.[0-9]+|0\.0\.0\.0)\b/qQz\1qQz/g' \
    -e 's/\b(10\.[0-9]+|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+\b/<private-ip>/g' \
    -e 's/\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+\b/<private-ip>/g' \
    -e 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/<public-ip>/g' \
    -e 's/\b([0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F:]*[0-9a-fA-F]{1,4}\b/<ip6>/g' \
    -e 's/\b[0-9a-fA-F]{1,4}(:[0-9a-fA-F]{1,4})*::([0-9a-fA-F]{1,4}(:[0-9a-fA-F]{1,4})*)?/<ip6>/g' \
    -e 's/qQz//g' -e 's/qQa/@/g' \
    -e 's/[A-Za-z0-9+=]{32,}/<long>/g'
}

main() {
  h HOST
  echo "name=$(hostname) utc=$(date -u +%FT%TZ)"
  (. /etc/os-release; echo "os=$PRETTY_NAME kernel=$(uname -r) cpus=$(nproc)")
  uptime -p; echo "boot=$(uptime -s) load=$(cut -d' ' -f1-3 /proc/loadavg)"
  echo "time: $(t timedatectl show -p Timezone -p NTPSynchronized | tr '\n' ' ')"

  h UPDATES
  up=$(t apt list --upgradable | grep '/')
  echo "upgradable=$(printf '%s' "$up" | grep -c /) security=$(printf '%s' "$up" | grep -c -- -security)"
  if [ -f /var/run/reboot-required ]; then echo "REBOOT REQUIRED: $(sort -u /var/run/reboot-required.pkgs 2>/dev/null | tr '\n' ' ')"; else echo "reboot-required=no"; fi
  echo "lists-updated=$(stat -c %y /var/lib/apt/periodic/update-success-stamp 2>/dev/null | cut -c1-16)"
  t apt-config dump | grep -E '^(APT::Periodic::(Unattended-Upgrade|Update-Package-Lists)|Unattended-Upgrade::Automatic-Reboot(-Time)?) ' | tr -d ';'

  h "DISK, INODES, MEMORY"
  df -h -x tmpfs -x devtmpfs -x overlay -x squashfs | awk 'NR>1{print $6, "size="$2, "used="$5, "free="$4}'
  df -i / | awk 'NR==2{print "inodes / used="$5}'
  free -m | awk 'NR==2{print "mem_mb total="$2, "used="$3, "available="$7} NR==3{print "swap_mb total="$2, "used="$3}'
  echo "swappiness=$(cat /proc/sys/vm/swappiness) overcommit_memory=$(cat /proc/sys/vm/overcommit_memory)"
  echo "swapping (si so, 3s): $(t vmstat 1 4 | awk 'NR>3{printf "%s/%s ",$7,$8}')"
  echo "top memory: $(ps -eo rss=,comm= --sort=-rss | head -6 | awk '{printf "%s=%dMB ",$2,$1/1024}')"
  echo "journal: $(t journalctl --disk-usage | grep -oE '[0-9.]+[KMG]' | head -1)"

  h CONTAINERS
  echo "engine=$(d version --format '{{.Server.Version}}') compose=$(d compose version --short)"
  ids=$(d ps -aq)
  if [ -z "$ids" ]; then echo "NO DOCKER ACCESS or no containers"; else
    echo "name | image:tag | state/health | restarts | oom | limit_mb | policy | started"
    for id in $ids; do
      d inspect --format '{{.Name}}|{{.Config.Image}}|{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}|{{.RestartCount}}|{{.State.OOMKilled}}|{{.HostConfig.Memory}}|{{.HostConfig.RestartPolicy.Name}}|{{.State.StartedAt}}' "$id" |
        awk -F'|' -v OFS=' | ' '{sub("^/","",$1); sub("@sha256:.*","",$2); sub(".*/","",$2); $6=int($6/1048576); $8=substr($8,1,16); print}'
    done | sed -E 's/([0-9a-f]{12})[0-9a-f]{28}/\1/' | sort
    echo "-- use now (name mem cpu)"
    d stats --no-stream --format '{{.Name}} {{.MemPerc}} {{.CPUPerc}}' | sort
    echo "-- error-like log lines in 24h (counts only)"
    for n in $(d ps -a --format '{{.Names}}' | sort); do
      c=$(count '\berror\b|exception|traceback|critical|fatal' timeout 40 $D logs --since 24h "$n")
      [ "$c" = 0 ] || printf '%s=%s ' "$n" "$c"
    done; echo
    echo "-- database error lines 24h (counts only)"
    n=$(d ps --filter label=com.docker.compose.service=db --format '{{.Names}}' | head -1)
    if [ -n "$n" ]; then
      if o=$(timeout 40 $D logs --since 24h "$n" 2>&1); then
        printf '%s' "$o" | grep -oE '(ERROR|FATAL|PANIC):' | tr -d ':' | sort | uniq -c | awk '{printf "%s=%s ",$2,$1}'; echo
      else echo '?'; fi
    fi
    echo "-- docker disk"
    d system df --format '{{.Type}}: total={{.TotalCount}} size={{.Size}} reclaimable={{.Reclaimable}}'
  fi

  h DATABASE
  db=$(d ps --filter label=com.docker.compose.service=db --format '{{.Names}}' | head -1)
  if [ -z "$db" ]; then echo "db container not found"; else
    q() { d exec "$db" sh -c 'PGOPTIONS="-c statement_timeout=30000" psql -U "$POSTGRES_USER" -d postgres -XAt -c "$1"' sh "$1"; }
    echo "version=$(q 'show server_version') connections=$(q 'select count(*) from pg_stat_activity')/$(q 'show max_connections')"
    echo "sizes: $(q "select string_agg(datname||'='||pg_size_pretty(pg_database_size(datname)), ' ' order by datname) from pg_database where not datistemplate")"
    echo "cache_hit_pct=$(q 'select round(100*sum(blks_hit)/nullif(sum(blks_hit+blks_read),0),2) from pg_stat_database') deadlocks=$(q 'select sum(deadlocks) from pg_stat_database') temp=$(q 'select pg_size_pretty(sum(temp_bytes)) from pg_stat_database')"
    echo "oldest_tx_s=$(q "select coalesce(round(max(extract(epoch from now()-xact_start))),0) from pg_stat_activity where state<>'idle' and pid<>pg_backend_pid() and backend_type='client backend'") idle_in_tx=$(q "select count(*) from pg_stat_activity where state like 'idle in%'") max_xid_age=$(q 'select max(age(datfrozenxid)) from pg_database')"
    echo "archive_mode=$(q 'show archive_mode') archive_failed=$(q 'select failed_count from pg_stat_archiver')"
  fi

  h REDIS
  r=$(d ps --filter label=com.docker.compose.service=redis --format '{{.Names}}' | head -1)
  if [ -z "$r" ]; then echo "redis container not found"; else
    d exec "$r" redis-cli info | tr -d '\r' | grep -E '^(redis_version|uptime_in_seconds|connected_clients|used_memory_human|used_memory_peak_human|maxmemory_human|maxmemory_policy|rejected_connections|evicted_keys|total_error_replies|latest_fork_usec|aof_enabled|aof_last_write_status|aof_delayed_fsync|rdb_last_bgsave_status|rdb_changes_since_last_save|db0):' | tr '\n' ' '; echo
    echo "snapshot rule: [$(d exec "$r" redis-cli config get save | tail -n +2 | tr '\r\n' '  ' | grep -oE '[0-9]+' | tr '\n' ' ')]"
  fi

  h "UNITS AND TIMERS"
  echo "failed: $(t systemctl --failed --no-legend --plain | awk '{printf "%s ",$1}')"
  for u in docker unattended-upgrades fail2ban probes.timer; do printf '%s=%s ' "$u" "$(systemctl is-active "$u" 2>/dev/null)"; done; echo
  echo "runners: $(t systemctl list-units --all 'actions.runner*' --no-legend --plain | awk '{printf "%s(%s) ",$1,$4}')"
  echo "timers (name, last run):"
  for u in $(t systemctl list-timers --all --no-legend --plain | grep -oE '[^ ]+\.timer'); do
    printf '  %s  %s\n' "$u" "$(systemctl show "$u" -p LastTriggerUSec --value 2>/dev/null)"
  done
  echo "probes result: $(systemctl show probes.service -p Result -p ExecMainStartTimestamp --value 2>/dev/null | tr '\n' ' ')"
  echo "monitoring revision: $(head -c 12 /opt/grenmet/monitoring-revision 2>/dev/null)"
  ls -l --time-style=+%F /opt/grenmet/monitoring-current/packages/ui/src/lib/service-catalogue.json 2>/dev/null | awk '{print "probe service list dated "$6}'
  echo "newest file under /var/backups/grenmet: $(s find /var/backups/grenmet -type f -printf '%TY-%Tm-%Td %TH:%TM\n' | sort | tail -1)"

  h "NETWORK AND ACCESS"
  echo "listening tcp: $(t ss -tlnH | awk '{print $4}' | sed -E 's/%[a-z0-9]+//' | mask | sort -u | tr '\n' ' ')"
  echo "ufw: $(s ufw status verbose | grep -E '^(Status|Default)' | tr '\n' ' ')"
  echo "ufw rules (port action from):"
  s ufw status | awk '/ALLOW|DENY|LIMIT|REJECT/' | mask | sed 's/ *#.*//' | sort | uniq -c | head -20
  echo "DOCKER-USER rules: $(count '^-A' s iptables -S DOCKER-USER)"
  s sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) ' | tr '\n' ' '; echo
  echo "failed ssh logins 24h: $(count 'Failed|Invalid user' s journalctl -u ssh --since -24h -q)"

  h CERTIFICATES
  hosts=$(for id in $(d ps -q); do d inspect --format '{{range $k,$v := .Config.Labels}}{{println $v}}{{end}}' "$id" | grep -oE 'Host(SNI)?\(`[a-z0-9.-]+`\)' | cut -d'`' -f2; done | sort -u)
  echo "origin certificate: days left, end date, host"
  for n in $hosts; do
    e=$(echo | timeout 8 openssl s_client -connect 127.0.0.1:443 -servername "$n" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
    if [ -n "$e" ]; then echo "  $(( ($(date -d "$e" +%s) - $(date +%s)) / 86400 )) $(date -u -d "$e" +%F) $n"; else echo "  - none $n"; fi
  done | sort -k1n
  px=$(d ps --filter label=com.docker.compose.service=proxy --format '{{.Names}}' | head -1)
  if [ -n "$px" ]; then
    if o=$(timeout 40 $D logs --since 336h "$px" 2>&1); then
      errs=$(printf '%s\n' "$o" | grep -v '^{' | grep -iE 'acme|certificate' | grep -E 'ERR|level=error')
      echo "proxy certificate errors, 14d of kept log: $(printf '%s' "$errs" | grep -c .) (last 3 below)"
      printf '%s\n' "$errs" | tail -3 | mask | cut -c1-300
    else echo "proxy certificate errors: ?"; fi
    echo "proxy log starts: $(timeout 40 $D logs -t "$px" 2>&1 | head -1 | cut -c1-16)"
  fi

  h "ERRORS, 24h and 7d"
  echo "system err lines 24h: $(count . s journalctl -p err --since -24h -q --no-pager)"
  echo "by source: $(s journalctl -p err --since -24h -q -o json --output-fields=SYSLOG_IDENTIFIER | grep -oE '"SYSLOG_IDENTIFIER":"[^"]*"' | cut -d'"' -f4 | sort | uniq -c | sort -rn | head -6 | awk '{printf "%s=%s ",$2,$1}')"
  echo "kernel out-of-memory kills 7d: $(count 'out of memory|oom-kill' s journalctl -k --since -7d -q)"
  echo "sudo used: $(sudo -n true 2>/dev/null && echo yes || echo 'NO, some lines above are empty')"
  echo "== END =="
}

# Control characters from log text must not reach the reader's terminal.
main 2>/dev/null | mask | tr -d '\000-\010\013-\037\177'
