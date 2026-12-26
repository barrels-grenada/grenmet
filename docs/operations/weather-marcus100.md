# Weather stack on marcus100 (SURFACE and local wis2box)

**Status:** Prepared, not running  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-21

Owner decision 15 Dec 2026 ([#4083](https://github.com/barrels-grenada/grenmet/issues/4083), [#928](https://github.com/barrels-grenada/grenmet/issues/928)): SURFACE and a local wis2box run on the home server marcus100 behind a Cloudflare Tunnel, replacing the droplet plan. Global WIS2 stays off until the owner says so. First data flow: eRegister 78958 manual SYNOP into the local wis2box.

Nothing in the repository starts containers, creates a tunnel or touches DNS. Every command below is run by the owner or the lead on marcus100. Secrets live in private files outside git (`~/.config/grenmet/weather/`, `~/.cloudflared/`).

## What is where

| Piece | File | Notes |
| --- | --- | --- |
| SURFACE profile | `infra/weather/docker-compose.surface.marcus100.yml` | Layered after `docker-compose.surface.yml`; memory caps, loopback port 8081, no Traefik |
| wis2box profile | `infra/weather/docker-compose.wis2box.marcus100.yml` | Layered last, after the four files `scripts/production/weather.py` uses; loopback port 8082 |
| Variable template | `infra/weather/marcus100.env.example` | Copy to a private path, fill, `chmod 600` |
| Tunnel template | `infra/weather/cloudflared/config.yml.example` | No secrets; credentials JSON stays in `~/.cloudflared/`; blocks `/data/` on SURFACE and the S3, admin, MQTT and `/sns` paths on wis2box, and routes the protected `wis2box-incoming` hostname |
| nginx files | `infra/weather/surface-nginx.marcus100.conf`, `wis2box-nginx.marcus100.conf`, `wis2box-realip.marcus100.conf` | SURFACE `/data/` returns 404 and nginx mounts no data; wis2box denies `/mqtt`, `/wis2box-incoming/`, `/wis2box-webapp/` and `/sns` on the public listener; real client address from `CF-Connecting-IP` |

The existing files are reused unchanged, except that SURFACE gets its own nginx conf: the shared one serves `/data/` (media and sequential-id export files such as `/data/exported_data/1.csv`) with no login check, so this profile mounts no data into nginx and returns 404 for `/data/`. SURFACE itself is also closed in code (`surface/api`, #4083): `REST_FRAMEWORK` defaults to `IsAuthenticated`, and `wx.middleware.LoginRequiredMiddleware` refuses anonymous requests to every non-DRF view (the plain-function data views such as `/api/rawdata/` and the summary lists answered anyone before). The CI test `wx/tests/test_login_required.py` covers it. Plain views need a signed-in session; token, JWT and Basic clients keep working on DRF views only. Downloads still work through the permission-checked Django views (`/wx/data/export/download/`); SURFACE has no X-Accel-Redirect view, so none is used. The profiles only add caps, restart policy, log rotation, loopback-only ports, and drop the Traefik network and labels. `scripts/production/weather.py` and the weather workflows are not used here (no runner, no droplet).

## Memory budget

Hard caps (`mem_limit` with equal `memswap_limit`, so no swap). The sum is 3,216 MiB, about 3.1 GiB, on the home server, shared with agents and dev servers. Caps are first estimates, not measurements: after bring-up read `docker stats --no-stream` and adjust.

| SURFACE service | Cap | wis2box service | Cap |
| --- | --- | --- | --- |
| postgres (shm 96m) | 448m | elasticsearch (heap 256m) | 512m |
| api | 224m | wis2box-management | 256m |
| celery default / summary / ingest (2 workers each) | 160m each | wis2box-api | 192m |
| celery maintenance / export (1 worker each) | 128m each | minio | 128m |
| celery beat | 96m | loki / prometheus / grafana | 96m each |
| redis | 64m | wis2box-ui / webapp / auth / mosquitto / mqtt metrics | 32m each |
| cache (memcached) | 48m | web-proxy / es exporter | 24m each |
| nginx | 16m | | |
| **SURFACE total** | **1,632m** | **wis2box total** | **1,584m** |

`migrate` (256m) is a one-shot that finishes before the workers start, so it is not in the total. `cloudflared` on the host adds roughly 50 MB. Celery concurrency is cut from 5/6/4/3/2 to 2/2/2/1/1; SURFACE summary and export jobs run slower. If a service is OOM-killed (`docker inspect -f '{{.State.OOMKilled}}' <name>`), raise that one cap, not the heap.

## One-time host preparation (owner or lead)

1. marcus100 is native Ubuntu with systemd: confirm `systemctl is-enabled docker` and that the machine boots unattended after a power cut (BIOS "restore on AC power"). Containers use `restart: unless-stopped`. `vm.max_map_count` is already 1048576 (Elasticsearch needs 262144); check `sysctl vm.max_map_count`.
2. The Loki Docker logging driver must be installed (`docker plugin ls`). wis2box services keep it on purpose (Grafana reads those logs), so this profile does not override logging there; SURFACE services use rotated `json-file` logs. wis2box monitoring uses the `10.5.0.0/24` subnet, so check it does not clash with another Docker network (`docker network ls`).
3. Memory is shared with agents and dev servers: check `free -m` for about 3.5 GB free before starting.
4. Create the private directory tree, volumes and shared network named in `marcus100.env.example`: `docker network create weather-bridge`, one `docker volume create` per `WIS2BOX_*_VOLUME` and `SURFACE_REDIS_VOLUME`, `${SURFACE_DATA_ROOT}/postgresql` owned by `1000:1000`, the snapshot directory writable by Elasticsearch ([README](../../infra/weather/README.md#operator-configuration) has the full list).
5. Fill the private variable file, `surface.env.local`, `wis2box.env.local` and `pg_hba.custom.conf` (SURFACE needs `WIS2BOX_ENDPOINT_LOCAL=http://wis2box-minio:9000` so its maintenance worker reaches the local MinIO over `weather-bridge`). Select reviewed `@sha256:` images.
6. Before starting, back up anything that already exists on the host. `grep -c CHANGEME` on the filled variable file must print 0, and `GRAFANA_ADMIN_PASSWORD` must be a strong value (the template leaves it empty and compose refuses to start without it).

Shorthand for the commands below (run from `infra/weather`, `V` is the private variable file):

```bash
S="docker compose --env-file $V -p surface-marcus100 -f docker-compose.surface.yml -f docker-compose.surface.marcus100.yml"
W="docker compose --env-file $V -p wis2box-marcus100 -f ../../wis2box/docker-compose.yml -f ../../wis2box/docker-compose.monitoring.yml -f docker-compose.wis2box.yml -f docker-compose.wis2box-images.yml -f docker-compose.wis2box.marcus100.yml"
```

## Bring-up, staging names first

Start on the `.staging.` hostnames; the same stack serves production hostnames afterwards. `SURFACE_HOST` is the only name Django accepts, so switching means editing it and restarting SURFACE.

1. Set `SURFACE_HOST=surface.staging.barrels.gd` and `WIS2BOX_HOST=wis2box.staging.barrels.gd` in the private variable file.
2. Validate without starting anything: `$S config -q && $W config -q`.
3. Start wis2box, then SURFACE: `$W up -d`, wait until `$W ps` shows `elasticsearch` and `wis2box-api` healthy, then `$S up -d`.
4. Local smoke checks (before any tunnel):
   - `curl -fsS http://127.0.0.1:8081/health/ready/` returns `{"status":"ready"}` (send `-H 'Host: surface.staging.barrels.gd'`; Django refuses other hosts).
   - `curl -fsS http://127.0.0.1:8082/oapi/collections` returns JSON.
   - `docker stats --no-stream`: every service under its cap, `docker ps --filter status=restarting` empty.
   - `ss -ltn` shows 8081, 8082 and 3100 bound to `127.0.0.1` only.
   - `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: surface.staging.barrels.gd' http://127.0.0.1:8081/data/exported_data/1.csv` prints 404, with no cookie. Repeat on the public hostname after the tunnel is up: 403 or 404, never 200.
   - Bridge: `docker exec surface-marcus100-celery_worker_maintenance-1 curl -sf http://wis2box-minio:9000/minio/health/live` succeeds.
5. Tunnel (owner): `cloudflared tunnel create weather-marcus100`, copy the template to `~/.cloudflared/config.yml` with the tunnel UUID, `cloudflared tunnel route dns` for the two staging hostnames, then run it as a service. Add both hostnames to the Cloudflare "Unbuilt and unknown hosts" allowlist (`docs/deployment.md`) first, or the edge redirects them to the homepage.
6. Public smoke checks. On wis2box, `/wis2box-incoming/`, `//mqtt`, `/./mqtt`, `/MQTT`, `/mqttx`, `/wis2box-webapp/` and `/sns` must all answer 404, locally on 8082 first. On SURFACE, an anonymous `/api/rawdata/`, `/api/livedata/x/` and `/` give 401 or a login redirect (Access in front of it answers first once enabled), and `/data/exported_data/1.csv` is 403 or 404: `https://surface.staging.barrels.gd/health/ready/` and `https://wis2box.staging.barrels.gd/oapi/collections` answer 200. Open SURFACE in a browser and sign in with a SURFACE staff account (login is required; an anonymous request must not show station data). The wis2box UI admin needs its own credentials; consider Cloudflare Access on that hostname.
7. Data flow check: follow the [end-to-end verification checklist](wis2-publishing-runbook.md#end-to-end-verification-checklist-per-station-per-hour) for one hour; eRegister 78958 manual SYNOP is the first source. Do not register the broker with the global WIS2 network.
8. Promote: set the two hosts to `surface.barrels.gd` and `wis2box.barrels.gd`, `$S up -d`, `$W up -d`, route DNS for the production names, repeat the public checks.
9. Remove the staging names: delete the two staging routes in the tunnel config and their DNS records (`cloudflared tunnel route dns` records are removed in the Cloudflare dashboard), restart cloudflared, confirm `surface.staging.barrels.gd` no longer answers.

## Access control (owner and lead steps, in Cloudflare)

None of this is in the repository. Step 1 is **mandatory before any DNS route is created**, including the staging names.

- **Cloudflare Access on the whole SURFACE hostname** (`surface.staging.barrels.gd` first, then `surface.barrels.gd`): one self-hosted application covering `/`, policy Allow with the one-time email code and an explicit list of allowed email addresses (the owner supplies the GMS and Barrels staff addresses; no domain-wide allow for GMS). Add a Bypass policy only for `/health/ready/` so probes work. Access also blocks token, JWT and Basic API clients unless they send a Cloudflare service token, so any scripted SURFACE client needs one. Access is the outer gate and SURFACE's own login the inner one, so a mistake in either does not expose observations.
- Do the same on `wis2box.barrels.gd` if it is not meant to be fully public; the public OGC API and UI are public by design in wis2box.
- **WAF rate limit** on the SURFACE sign-in path (for example 10 requests per minute per IP on `/accounts/login/` and the token endpoint; confirm the path in the browser first).
- **Real client address.** The tunnel connects from loopback, so without a fix every visitor shares one source IP and the wis2box nginx limit (25 requests per second) throttles everyone together. Both nginx files trust `CF-Connecting-IP` from the Docker bridge only (`set_real_ip_from 172.16.0.0/12`); this relies on the images including nginx's standard real_ip module, which is unverified until bring-up: after start, `$W logs web-proxy` should show visitor addresses, not 172.x.
- **eRegister publishing (the first data flow).** eRegister runs on the production droplet and must write to the `wis2box-incoming` bucket. It does not go through the public wis2box hostname (that path is denied). Instead the tunnel routes a separate hostname, `wis2box-incoming.barrels.gd`, straight to MinIO's S3 API on `127.0.0.1:9000`. Owner steps: (1) create a MinIO user whose policy allows only `s3:PutObject` on `arn:aws:s3:::wis2box-incoming/*` (no list, no get, not the root key) and put its keys in the production eRegister settings `WIS2BOX_S3_ACCESS_KEY_ID` and `WIS2BOX_S3_SECRET_ACCESS_KEY`, `WIS2BOX_S3_ENDPOINT_URL=https://wis2box-incoming.barrels.gd`; (2) protect that hostname with a Cloudflare Access application whose only policy is Service Auth for one service token (no human login, no bypass). Caveat, not solved in this PR: eRegister's S3 client would have to send the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers, which `src/eregister/publisher.py` does not do today. Until that change exists, use an Access Bypass policy limited to the droplet's single public address as a /32, with the write-only user, and record an expiry date for the bypass on a GitHub issue (remove it when eRegister sends the service-token headers). The tunnel routes only `^/wis2box-incoming/` to MinIO, so other buckets and MinIO's admin API are not reachable; the overlay sets `MINIO_PROMETHEUS_AUTH_TYPE=jwt` (the vendored env template says `public`; do not copy that value into `wis2box.env.local` expecting it to win, the overlay value does). Verify with an anonymous `curl -i https://wis2box-incoming.barrels.gd/` (Access challenge, not a MinIO response).
- **Real-IP limit.** `CF-Connecting-IP` is trusted from the Docker bridge, and the tunnel reaches nginx from there, so anyone who can open the loopback port locally (any local user or container on the host) can forge it. It is only for rate-limit and log accuracy, never for access decisions.

## Backup and restore drill on marcus100

`weather-backup.py` expects a droplet and runs from `scripts/production/weather.py`, so on marcus100 take the backup by hand. The encrypted off-host copy is the owner's step (age recipient in `infra/backups/age-recipients.txt`; the private key is never on this machine).

Backup (about 5 minutes of downtime for writers):

```bash
set -o pipefail; umask 077
D=~/weather-backups/$(date -u +%Y%m%dT%H%M%SZ); mkdir -p "$D"
$S stop celery_worker_default celery_worker_summary celery_worker_ingest celery_worker_maintenance celery_worker_export celery_beat api
$S exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$D/surface.dump"
$W stop wis2box-management
# Elasticsearch snapshot into the registered /snapshots repository, then verify it:
$W exec -T elasticsearch curl -fsS -XPUT 'http://localhost:9200/_snapshot/drill/complete?wait_for_completion=true'
tar -C "$WIS2BOX_SNAPSHOT_ROOT" -czf "$D/elasticsearch.tar.gz" .
$W exec -T minio sh -c 'tar -C /data -cf - .' | gzip > "$D/minio.tar.gz"
tar -C "$WIS2BOX_HOST_DATADIR" -czf "$D/wis2box-config.tar.gz" .
sha256sum "$D"/* > "$D/SHA256SUMS"
$W start wis2box-management; $S start api celery_beat celery_worker_default celery_worker_summary celery_worker_ingest celery_worker_maintenance celery_worker_export
tar -C "$D" -cf - . | age -R ../backups/age-recipients.txt -o "$D.tar.age" && rm -rf "$D"   # plaintext deleted only after encryption succeeds; then copy the .age file off the machine
```

(The `drill` snapshot repository is registered once with `PUT /_snapshot/drill {"type":"fs","settings":{"location":"/snapshots"}}`, using the `path.repo` the overlay already sets.)

Restore drill, into new throwaway projects and volumes, never over the running stack. Use a **separate variable file** (`$DV`, private like the live one) with its own project names, volume names, data directories, ports (`SURFACE_LOCAL_PORT=18081`, `WIS2BOX_LOCAL_PORT=18082`, `WIS2BOX_ADMIN_LOCAL_PORT=18083`, `WIS2BOX_MINIO_LOCAL_PORT=19000`, `WIS2BOX_GRAFANA_LOCAL_PORT=13100`) and `WEATHER_BRIDGE_NETWORK=weather-drill`, a network created with `docker network create --internal weather-drill`. The drill MinIO therefore never joins `weather-bridge` and cannot be reached by, or publish to, the live SURFACE; its `surface.env.local` must not point at the live MinIO either. Run the drill `$S`/`$W` shorthands with `--env-file $DV` and `-p ...-drill`.

1. Verify `sha256sum -c SHA256SUMS`, decrypt only with the owner's offline key on a trusted shell.
2. Start a second project (`-p surface-drill`) restore `pg_restore -d` into its postgres, bring up the api, and check `/health/ready/` and a known station's record count against the live database.
3. Start a drill wis2box with new volumes, untar the MinIO copy into its volume, register the snapshot repository read-only, `POST /_snapshot/drill/complete/_restore`, then compare index document counts and open a known BUFR from `wis2box-public`.
4. Record the backup cutoff, the time the drill took and the results on the issue. Target: recovery within one day, recovery point within 24 hours (as in the weather README). A drill that was not run is unverified, not passed.
5. Remove the drill: `docker compose -p surface-drill down -v`, `-p wis2box-drill down -v`, `docker network rm weather-drill`, and delete the decrypted files.

## Scheduled health check (#4083)

`scripts/monitoring/weather_health.py` runs every five minutes from `grenmet-weather-health.timer` (`infra/weather/systemd/`) and checks:

| Target | Check | Passes when |
| --- | --- | --- |
| `surface-local` | `http://127.0.0.1:8081/health/ready/` | HTTP 200 and `{"status":"ready"}` |
| `wis2box-local` | `http://127.0.0.1:8082/oapi/collections` | HTTP 200 and JSON with a `collections` list |
| `elasticsearch` | `docker inspect -f '{{.State.Health.Status}}' elasticsearch` | `healthy` |
| `surface-staging`, `wis2box-staging` | `https://surface.staging.barrels.gd/health/ready/`, `https://wis2box.staging.barrels.gd/oapi/collections` | same answers; only when `WEATHER_HEALTH_PUBLIC=staging` |

- **Local Host header.** The SURFACE probe uses `127.0.0.1` from its loopback URL. The SURFACE Compose profile allows that host alongside the configured external hostname.
- **Timeouts.** Each HTTP call has a hard 10 second timeout. A correct answer slower than 5 seconds counts as a failure ("slow"). Redirects are never followed: a redirect is a wrong answer.
- **Alerts.** After two failures in a row for one target (so within about ten minutes) it alerts once, with one comment per run listing every target that changed; it stays quiet while the target stays down; it alerts once more on recovery. State is `/var/lib/grenmet-weather-health/state.json` (failure count and alerted flag per target; no secrets). If an alert cannot be sent, the next run tries again and the unit exits 2, so `systemctl --failed` shows it.
- **Channel.** The same one the other factory checks use: a comment on the open `factory-landed` issue, which the owner's phone follows (as in `docs/agents/factory-health.md` and `backup-stale-alert.yml`). It needs `gh` and a `GH_TOKEN` in the environment file; with no open `factory-landed` issue no alert is sent, and the failure still shows in the journal and as a failed unit.
- **Public names and Cloudflare Access.** `*.staging.barrels.gd` sits behind the one Access gate (above; `docs/infrastructure.md`). The public checks send the Access service token (`PROBE_ACCESS_CLIENT_ID` and `PROBE_ACCESS_CLIENT_SECRET`, the same names `scripts/monitoring/probe.py` uses) read from the environment file, and only to https hosts under `staging.barrels.gd`. Without `WEATHER_HEALTH_PUBLIC=staging` only the local checks run. The production names are not live, so they are not checked yet; add them when they are.

Why a new script and not an existing mechanism: the API uptime worker (`apps/api/fastapi/src/monitoring/uptime.py`) records the QMS availability of the GMS website and CAP feed from the API host, so it cannot reach marcus100's loopback ports or Docker, and it stores history rather than alerting. `scripts/monitoring/probe.py` probes the service catalogue from the droplets and reports to Better Stack through `deploy.yml`; it also cannot see loopback or Docker, and wiring it in means editing `.github`. The new script reuses the monitoring folder (its tests already run in CI), the Access token names and the factory alert channel.

Install (owner, on marcus100; nothing here is run by the repository). The script must be in the trusted deployed checkout at `/opt/grenmet`, the same one the backup and collector units run from (`infra/weather/README.md`); do not point that checkout at a developer branch for this. `/etc/grenmet` already exists from the weather stack setup (`infra/weather/README.md`); these steps neither create it nor change its mode, and the env-file command leaves an existing file untouched.

```bash
sudo test -e /etc/grenmet/weather-health.env || sudo install -m 0600 -o root -g root /dev/null /etc/grenmet/weather-health.env
sudoedit /etc/grenmet/weather-health.env   # GH_TOKEN=<fine-grained, Issues: write on barrels-grenada/grenmet>
                                           # optional: WEATHER_HEALTH_PUBLIC=staging
                                           #           PROBE_ACCESS_CLIENT_ID=... PROBE_ACCESS_CLIENT_SECRET=...
sudo install -m 0644 /opt/grenmet/infra/weather/systemd/grenmet-weather-health.service /opt/grenmet/infra/weather/systemd/grenmet-weather-health.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start grenmet-weather-health.service   # one manual run first
journalctl -u grenmet-weather-health.service -n 20 --no-pager
sudo systemctl enable --now grenmet-weather-health.timer
```

Check: `systemctl list-timers grenmet-weather-health.timer`, and `sudo cat /var/lib/grenmet-weather-health/state.json`. Stop it with `sudo systemctl disable --now grenmet-weather-health.timer`.

## Stop it

- Pause (keeps data): `$S stop && $W stop`. Containers return only when started again, even with `unless-stopped`.
- Remove containers (keeps volumes and data): `$S down && $W down`.
- Take it off the internet without touching data: stop the tunnel (`sudo systemctl stop cloudflared`) or delete the DNS routes.
- Never `down -v` or `docker volume rm` on the live volumes without a verified backup.

## Health and ports

Health rows are in [docs/infrastructure.md](../infrastructure.md#weather-stack-on-marcus100); loopback ports are in [docs/ports.md](../ports.md).
