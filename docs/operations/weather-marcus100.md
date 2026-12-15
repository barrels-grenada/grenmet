# Weather stack on marcus100 (SURFACE and local wis2box)

**Status:** Prepared, not running. Owner decision 15 Dec 2026 ([#4083](https://github.com/barrels-grenada/grenmet/issues/4083), [#928](https://github.com/barrels-grenada/grenmet/issues/928)): SURFACE and a local wis2box run on the home server marcus100 behind a Cloudflare Tunnel, replacing the droplet plan. Global WIS2 stays off until the owner says so. First data flow: eRegister 78958 manual SYNOP into the local wis2box.

Nothing in the repository starts containers, creates a tunnel or touches DNS. Every command below is run by the owner or the lead on marcus100. Secrets live in private files outside git (`~/.config/grenmet/weather/`, `~/.cloudflared/`).

## What is where

| Piece | File | Notes |
| --- | --- | --- |
| SURFACE profile | `infra/weather/docker-compose.surface.marcus100.yml` | Layered after `docker-compose.surface.yml`; memory caps, loopback port 8081, no Traefik |
| wis2box profile | `infra/weather/docker-compose.wis2box.marcus100.yml` | Layered last, after the four files `scripts/production/weather.py` uses; loopback port 8082 |
| Variable template | `infra/weather/marcus100.env.example` | Copy to a private path, fill, `chmod 600` |
| Tunnel template | `infra/weather/cloudflared/config.yml.example` | No secrets; credentials JSON stays in `~/.cloudflared/` |

The existing files are reused unchanged. The profiles only add caps, restart policy, log rotation, loopback-only ports, and drop the Traefik network and labels. `scripts/production/weather.py` and the weather workflows are not used here (no runner, no droplet).

## Memory budget

Hard caps (`mem_limit` with equal `memswap_limit`, so no swap). The sum is 3,216 MiB, about 3.1 GiB, in a WSL VM of about 10 GB shared with agents and dev servers. Caps are first estimates, not measurements: after bring-up read `docker stats --no-stream` and adjust.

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

1. Docker Engine in WSL starts on boot (systemd enabled in `/etc/wsl.conf`) and the WSL VM itself starts at Windows logon or boot (a Windows scheduled task); containers use `restart: unless-stopped`.
2. Elasticsearch needs `vm.max_map_count=262144` in the WSL VM (`sudo sysctl -w vm.max_map_count=262144`, persisted in `/etc/sysctl.d/`).
3. The Loki Docker logging driver must be installed (`docker plugin ls`); wis2box monitoring uses the `10.5.0.0/24` subnet, so check it does not clash with another Docker network (`docker network ls`).
4. Create the private directory tree, volumes and shared network named in `marcus100.env.example`: `docker network create weather-bridge`, one `docker volume create` per `WIS2BOX_*_VOLUME` and `SURFACE_REDIS_VOLUME`, `${SURFACE_DATA_ROOT}/postgresql` owned by `1000:1000`, the snapshot directory writable by Elasticsearch ([README](../../infra/weather/README.md#operator-configuration) has the full list).
5. Fill the private variable file, `surface.env.local`, `wis2box.env.local` and `pg_hba.custom.conf` (SURFACE needs `WIS2BOX_ENDPOINT_LOCAL=http://wis2box-minio:9000` so its maintenance worker reaches the local MinIO over `weather-bridge`). Select reviewed `@sha256:` images.
6. Before starting, back up anything that already exists on the host.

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
   - Bridge: `docker exec surface-marcus100-celery_worker_maintenance-1 curl -sf http://wis2box-minio:9000/minio/health/live` succeeds.
5. Tunnel (owner): `cloudflared tunnel create weather-marcus100`, copy the template to `~/.cloudflared/config.yml` with the tunnel UUID, `cloudflared tunnel route dns` for the two staging hostnames, then run it as a service. Add both hostnames to the Cloudflare "Unbuilt and unknown hosts" allowlist (`docs/deployment.md`) first, or the edge redirects them to the homepage.
6. Public smoke checks: `https://surface.staging.barrels.gd/health/ready/` and `https://wis2box.staging.barrels.gd/oapi/collections` answer 200. Open SURFACE in a browser and sign in with a SURFACE staff account (login is required; an anonymous request must not show station data). The wis2box UI admin needs its own credentials; consider Cloudflare Access on that hostname.
7. Data flow check: follow the [end-to-end verification checklist](wis2-publishing-runbook.md#end-to-end-verification-checklist-per-station-per-hour) for one hour; eRegister 78958 manual SYNOP is the first source. Do not register the broker with the global WIS2 network.
8. Promote: set the two hosts to `surface.barrels.gd` and `wis2box.barrels.gd`, `$S up -d`, `$W up -d`, route DNS for the production names, repeat the public checks.

## Backup and restore drill on marcus100

`weather-backup.py` expects a droplet and runs from `scripts/production/weather.py`, so on marcus100 take the backup by hand. The encrypted off-host copy is the owner's step (age recipient in `infra/backups/age-recipients.txt`; the private key is never on this machine).

Backup (about 5 minutes of downtime for writers):

```bash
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
age -R ../backups/age-recipients.txt -o "$D.tar.age" <(tar -C "$D" -cf - .)   # then copy off the machine
```

(The `drill` snapshot repository is registered once with `PUT /_snapshot/drill {"type":"fs","settings":{"location":"/snapshots"}}`, using the `path.repo` the overlay already sets.)

Restore drill, into new throwaway projects and volumes, never over the running stack:

1. Verify `sha256sum -c SHA256SUMS`, decrypt only with the owner's offline key on a trusted shell.
2. Start a second project (`-p surface-drill`) on different loopback ports (`SURFACE_LOCAL_PORT=18081`), with its own data directory, restore `pg_restore -d` into its postgres, bring up the api, and check `/health/ready/` and a known station's record count against the live database.
3. Start a drill wis2box with new volumes, untar the MinIO copy into its volume, register the snapshot repository read-only, `POST /_snapshot/drill/complete/_restore`, then compare index document counts and open a known BUFR from `wis2box-public`.
4. Record the backup cutoff, the time the drill took and the results on the issue. Target: recovery within one day, recovery point within 24 hours (as in the weather README). A drill that was not run is unverified, not passed.
5. Remove the drill: `docker compose -p surface-drill down -v`, `-p wis2box-drill down -v`.

## Stop it

- Pause (keeps data): `$S stop && $W stop`. Containers return only when started again, even with `unless-stopped`.
- Remove containers (keeps volumes and data): `$S down && $W down`.
- Take it off the internet without touching data: stop the tunnel (`sudo systemctl stop cloudflared`) or delete the two DNS routes.
- Never `down -v` or `docker volume rm` on the live volumes without a verified backup.

## Health and ports

Health rows are in [docs/infrastructure.md](../infrastructure.md#weather-stack-on-marcus100); loopback ports are in [docs/ports.md](../ports.md).
