# Weather stack on marcus100 (SURFACE and local wis2box)

**Status:** Staging bring-up verified on 16 December 2026

**Owner:** Barrels Grenada

**Last updated:** 2026-12-26

Owner decision 15 Dec 2026 ([#4083](https://github.com/barrels-grenada/grenmet/issues/4083), [#928](https://github.com/barrels-grenada/grenmet/issues/928)): SURFACE and a local wis2box run on the home server marcus100 behind a Cloudflare Tunnel, replacing the droplet plan. Global WIS2 stays off until the owner says so. First data flow: eRegister 78958 manual SYNOP into the local wis2box.

Staging smoke checks passed on 16 December at `surface.staging.barrels.gd` and `wis2box.staging.barrels.gd`. Keep those routes for staging. Production acceptance requires a verified restore and observation handoff. The lead's production plan proposes `surface.weather.gd` and `wis2.weather.gd`. [Staging receipt](https://github.com/barrels-grenada/grenmet/issues/4083#issuecomment-7754673796) · [17 December production plan](https://github.com/barrels-grenada/grenmet/issues/4265#issuecomment-7808740732) · [Production acceptance #4265](https://github.com/barrels-grenada/grenmet/issues/4265) · [National domains #4266](https://github.com/barrels-grenada/grenmet/issues/4266)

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

Use these steps for staging. Django accepts the loopback address and the configured `SURFACE_HOST`. Keep eRegister WIS2 and email sending off during the record-only trial.

1. Set `SURFACE_HOST=surface.staging.barrels.gd` and `WIS2BOX_HOST=wis2box.staging.barrels.gd` in the private variable file.
2. Validate without starting anything: `$S config -q && $W config -q`.
3. Start wis2box, then SURFACE: `$W up -d`, wait until `$W ps` shows `elasticsearch` and `wis2box-api` healthy, then `$S up -d`.
4. Local smoke checks (before any tunnel):
   - `curl -fsS http://127.0.0.1:8081/health/ready/` returns `{"status":"ready"}`. To check the configured staging name as well, repeat with `-H 'Host: surface.staging.barrels.gd'`.
   - `curl -fsS http://127.0.0.1:8082/oapi/collections` returns JSON.
   - `docker stats --no-stream`: every service under its cap, `docker ps --filter status=restarting` empty.
   - `ss -ltn` shows 8081, 8082 and 3100 bound to `127.0.0.1` only.
   - `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: surface.staging.barrels.gd' http://127.0.0.1:8081/data/exported_data/1.csv` prints 404, with no cookie. Repeat on the public hostname after the tunnel is up: 403 or 404, never 200.
   - Bridge: `docker exec surface-marcus100-celery_worker_maintenance-1 curl -sf http://wis2box-minio:9000/minio/health/live` succeeds.
5. The owner verifies [Access on both staging names](#access-control-owner-and-lead-steps-in-cloudflare) before creating DNS routes. Add those names to the Cloudflare "Unbuilt and unknown hosts" allowlist (`docs/deployment.md`) to avoid the homepage redirect. Run `cloudflared tunnel create weather-marcus100`, copy the template to `~/.cloudflared/config.yml` with the tunnel UUID and run `cloudflared tunnel route dns` for the two staging names only. Run the tunnel as a service. Leave the separate incoming route disabled.
6. Check the listeners locally, then repeat through Cloudflare Access as authorised staff or with the approved staging probe.
   - On wis2box, `/wis2box-incoming/`, `//mqtt`, `/./mqtt`, `/MQTT`, `/mqttx`, `/wis2box-webapp/` and `/sns` must all answer 404. The OGC API and UI should open after Access admits the caller.
   - Without a SURFACE login, `/api/rawdata/`, `/api/livedata/x/` and `/` should return 401 or a login redirect. Check that station data only appears after a SURFACE staff sign-in. The export path in step 4 must remain blocked.
   - Verify HTTP 200 and the same response bodies as in step 4 at `https://surface.staging.barrels.gd/health/ready/` and `https://wis2box.staging.barrels.gd/oapi/collections`. An Access login page is a failed smoke check.
7. The first publishing source is eRegister 78958 manual SYNOP. After the owner approves a separate publishing exercise, follow the [78958 sending checks](eregister-78958-cutover.md#12-sending-wis2-and-email-before-cutover-not-before-the-run) for that source. Keep global WIS2 registration off until the owner approves it.

## Access control (owner and lead steps, in Cloudflare)

The owner verifies these controls before creating any DNS route, including staging.

- **Cloudflare Access on both staging names.** Keep `surface.staging.barrels.gd` and `wis2box.staging.barrels.gd` behind the [staging gate](../security.md). Allow only named staff addresses and the approved staging service token. Scripted clients need the token even when they have application credentials. Keep SURFACE login in place behind Access.
- Before routing any production SURFACE hostname, including `surface.barrels.gd`, verify Cloudflare Access on the whole host and keep SURFACE sign-in enabled.
- Keep the wis2box admin paths blocked. Follow the separate national-domain plan for production.
- **WAF rate limit** on the SURFACE sign-in path (for example 10 requests per minute per IP on `/accounts/login/` and the token endpoint; confirm the path in the browser first).
- **Real client address.** The tunnel connects from loopback, so without a fix every visitor shares one source IP and the wis2box nginx limit (25 requests per second) throttles everyone together. Both nginx files trust `CF-Connecting-IP` from the Docker bridge only (`set_real_ip_from 172.16.0.0/12`); this relies on the images including nginx's standard real_ip module, which is unverified until bring-up: after start, `$W logs web-proxy` should show visitor addresses, not 172.x.
- **eRegister publishing.** Leave WIS2 and email sending off during the record-only trial. Keep the separate [incoming route](#before-enabling-the-incoming-route) disabled.
- **Real-IP limit.** `CF-Connecting-IP` is trusted from the Docker bridge, and the tunnel reaches nginx from there, so anyone who can open the loopback port locally (any local user or container on the host) can forge it. It is only for rate-limit and log accuracy, never for access decisions.

### Before enabling the incoming route

The tunnel template includes `wis2box-incoming.barrels.gd`. Copying the template gives no approval to route it. The owner must approve a separate publishing exercise and verify all of the following first.

1. Limit the incoming hostname to `^/wis2box-incoming/` on MinIO at `127.0.0.1:9000`. All other paths must return 404. Keep the console, admin API and other buckets unreachable and `MINIO_PROMETHEUS_AUTH_TYPE=jwt` in the overlay.
2. Create a dedicated write-only MinIO user with only `s3:PutObject` on `arn:aws:s3:::wis2box-incoming/*`. Grant no list or read access. Never use the root key. The owner supplies the private eRegister settings `WIS2BOX_S3_ACCESS_KEY_ID`, `WIS2BOX_S3_SECRET_ACCESS_KEY` and `WIS2BOX_S3_ENDPOINT_URL=https://wis2box-incoming.barrels.gd`.
3. Require Cloudflare Access Service Auth for one service token on the whole incoming hostname. Allow no human login. The eRegister S3 client does not yet send `CF-Access-Client-Id` and `CF-Access-Client-Secret`. Keep the route disabled until the client supports them.
4. Any temporary exception requires separate owner approval. Limit it to the publishing droplet's single public address (`/32`) and the same write-only user. Record an expiry date and removal owner before activation. Remove the exception at expiry or as soon as the client sends the headers, whichever comes first. Never extend it to a staging host.
5. Before sending, verify that an anonymous request from outside any approved exception meets an Access challenge or denial and receives no MinIO response. Stop on any unexpected result. Only then follow the [78958 sending checks](eregister-78958-cutover.md#12-sending-wis2-and-email-before-cutover-not-before-the-run) for the approved exercise.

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

The owner must leave `grenmet-weather-health.timer` disabled on staging while the installed probe forces `Host: surface.barrels.gd`. The staging profile rejects that name. Verify that the installed probe uses loopback or the configured `SURFACE_HOST` and that `surface-local` passes before enabling the timer. Once enabled, the unit in `infra/weather/systemd/` runs `scripts/monitoring/weather_health.py` every five minutes.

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
- **Staging and Cloudflare Access.** Both staging hosts require Access. The optional checks send the service token (`PROBE_ACCESS_CLIENT_ID` and `PROBE_ACCESS_CLIENT_SECRET`) only to HTTPS hosts under `staging.barrels.gd`. Without `WEATHER_HEALTH_PUBLIC=staging` only the local checks run. Enable production checks only after production acceptance under the national-domain plan.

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
