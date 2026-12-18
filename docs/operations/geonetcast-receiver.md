# GeoNetCast Americas Receiver Runbook

**Status:** Draft — receiver installed; collector not yet deployed  
**Owner:** GMS (receiver and data); maintained by Barrels Grenada  
**Last updated:** 2026-12-11  

The Met office runs a GeoNetCast Americas (GNC-A) receiving station on a
separate Linux PC on the office network. This runbook covers what it receives,
how [`scripts/gnc-collector`](../../scripts/gnc-collector/README.md) turns
GOES-19 files into WxWatch images, and the housekeeping the station needs.
Hostnames, IP addresses, accounts and credentials stay out of this public
repository; record them in `/private/` or the owner's password manager.

## What GNC-A is

GNC-A is a free, one-way satellite broadcast run by NOAA with partners such as
INPE. It carries environmental satellite data, model output and other
products in DVB-S2 on transponder 19C of Intelsat IS-21 (58° W, C-band). A
station needs a dish, LNB, DVB-S2 receiver and the Kencast FAZZT Professional
Client, which writes each product to disk **in its original format,
unchanged**. Products are grouped into channels that the station switches on
or off.

Why it matters here:

- **Works without the internet.** Imagery keeps arriving during an office or
  island-wide connectivity outage, which is exactly when forecasters need it.
- **Raw science files.** GOES-19 arrives as NOAA's full-resolution netCDF, so
  we can make our own Caribbean crops and enhancements instead of copying
  pre-rendered web images.
- **Model data.** NWP output (GRIB) on the broadcast can feed the research
  notebooks in `notebooks/`, following the examples in `geonetcast/NWP/`.

References: [GNC-A architecture and coverage](https://www.geonetcastamericas.noaa.gov/architecture-and-coverage.html),
[product list](https://www.geonetcastamericas.noaa.gov/docs/GNC-A%20Product%20List%20-%20v2019-07-02.pdf),
[tutorials](https://www.geonetcastamericas.noaa.gov/tutorials.html). The
public product lists predate GOES-19; the station's own channel list is the
authority.

## First survey (record results in `/private/`)

Copy [`survey-receiver.sh`](../../scripts/gnc-collector/deploy/survey-receiver.sh)
to the receiver PC and run it. It is read-only: it reads no file contents and
prints no environment variables, configuration or credentials, but it does print
network addresses, mount points and file names, so keep the output out of this repository.

```bash
bash survey-receiver.sh > survey-$(date +%F).txt 2>&1
# optional: SURVEY_FOLDER=/path/to/fazzt/output bash survey-receiver.sh
```

It reports the operating system and kernel, disk space, network addresses, DVB
receiver hardware, FAZZT services (program names only, never their arguments),
the folders that hold recent GOES and model files, which products and bands
arrived, whether a file's time matches the scan time in its name, and whether
`python3`, `uv` and `systemctl` are available.

- It searches every drive except virtual (`/proc`, `/sys`, devices) and network
  mounts, at low priority. A full search can take several minutes; each search
  stops after `FIND_TIMEOUT` seconds (default 300) and prints `SEARCH
  INCOMPLETE`, so a count is never silently too low. Narrow it with
  `SEARCH_ROOTS="/data /var"` if it is slow.
- Paths in `SEARCH_ROOTS` and `SURVEY_FOLDER` must be absolute.
- The output still identifies the machine (addresses, folder and file names).

Answer these before deploying the collector:

1. The FAZZT output folder for GOES-R files, and how long files are kept.
2. Which channels are enabled, and whether GOES-19 full-disk `CMIPF` bands 8
   and 13 arrive every ten minutes.
3. Which NWP models and fields arrive (GRIB), and how often.
4. Whether this PC can reach the API over HTTPS, or only the office network.
5. Whether NOAA LRGS or the existing path is the authoritative source for the
   automatic weather station feed (see the WIS2 roadmap).

## Network access

Preferred: SSH from an office machine with key-only login, no password login,
and the PC kept off any public address. Do not open inbound ports from the
internet. The collector only needs **outbound** HTTPS to the API and object
storage, so the receiver never needs to accept connections for it.

## Deploying the collector

1. Create an unprivileged `gnc` user that can read the FAZZT output folder.
2. Install `uv`, then copy `scripts/gnc-collector` to `/opt/gnc-collector` and
   run `uv sync --frozen` there (uv supplies Python 3.14 even on an older
   distribution). Pre-download cartopy's 10 m coastlines once, or run with
   `--no-coastlines` if the PC has no internet.
3. Prove it offline: `gnc-collector collect --input-dir <fazzt-folder>
   --work-dir /var/lib/gnc-collector --dry-run`, then look at the PNGs.
4. Put `WXWATCH_API_URL`, `WXWATCH_INGEST_TOKEN` and the four `STORAGE_*`
   values in `/etc/gnc-collector/env` (mode 600, owned by root). The API accepts
   the `gnca` source (`src/wxwatch/ingestion.py`); the target environment must run
   a release that includes it.
5. Copy `deploy/gnc-collector.service` and `.timer` to `/etc/systemd/system/`,
   set the real `--input-dir`, then `systemctl enable --now gnc-collector.timer`.
6. Check: `journalctl -u gnc-collector -n 50` shows `archived gnca/...` lines
   and the images appear in the WxWatch gallery.
7. Install the stall check the same way (`gnc-collector-check.service` and
   `.timer`; set the same real `--input-dir`, and make sure the `gnc` user can
   read that folder). `gnc-collector check --input-dir <folder>` prints the newest file
   per band and exits 1 if either band has not arrived for `--max-age-minutes`
   (default 45). A stalled receiver then shows in `systemctl --failed` and the
   journal. The unit reads only `/etc/gnc-collector/check-env` (mode 600, owned
   by root: `WXWATCH_API_URL` and `WXWATCH_RECEIVER_TOKEN`) and, when the check
   fails, posts to `POST /api/v1/wxwatch/receiver-alerts` (outbound HTTPS). That
   token opens this route and nothing else, so a leak of `check-env` cannot
   write to the archive (the PC still holds the collector env, so a full PC
   compromise is not covered). The API raises the `wxwatch.receiver_stalled` notification to the
   `cap-admin` and `management` roles by default (an admin changes the roles in
   notification settings; the organisation is `WXWATCH_ALERT_ORGANISATION_ID`),
   at most once every six hours while the stall lasts. If the post fails the
   check still exits 1 and the journal says `could not alert the archive API`.

### Rolling out the receiver token (#4142)

Nothing breaks if you do this in any order, because the API accepts
`WXWATCH_INGEST_TOKEN` on `receiver-alerts` until `WXWATCH_RECEIVER_TOKEN` is set.

1. Make a token: `openssl rand -hex 32`.
2. Server: add `WXWATCH_RECEIVER_TOKEN` as a secret to the staging and the
   production GitHub environments (the same value or one each), then deploy.
   `deploy.yml` passes it to `render-env.py`, which keeps it on every deploy. On a
   hand-managed API (local or devcontainer) set it in the API environment and
   restart the API instead.
   From this moment the ingest token no longer opens `receiver-alerts`, so finish
   step 3 straight away or the stall alert is silent (the unit still fails).
3. Receiver PC (after the deploy): write `/etc/gnc-collector/check-env` (mode 600, owner root) with
   `WXWATCH_API_URL` and `WXWATCH_RECEIVER_TOKEN=<token>`, then copy the updated
   `gnc-collector-check.service` to `/etc/systemd/system/` and run
   `systemctl daemon-reload`. Test with a tiny `--max-age-minutes`.
4. The check unit no longer loads `/etc/gnc-collector/env`, so the ingest token and
   `STORAGE_*` keys stay with the collector unit only.

## Housekeeping

- **FAZZT database:** the vendor procedures in
  `geonetcast/GNC-A Hardware and Software/FAZZT/GENERAL PROCEDURES/` clean and
  reset the FAZZT database. Follow them as written; the collector never
  touches FAZZT files.
- **Disk:** received data grows continuously. Use FAZZT's own retention or a
  dated cleanup of the output folder that keeps at least a day; the collector
  only needs files for about an hour.
- **Collector work folder:** rendered images under
  `/var/lib/gnc-collector/images` are copies of what is in the archive; they
  can be pruned after upload. `processed.json` must be kept.

## Failure signs

| Symptom | Likely cause | First check |
| --- | --- | --- |
| No new `archived` lines | Broadcast or FAZZT stopped, or wrong `--input-dir` | `gnc-collector check --input-dir <folder>`: newest file per band |
| `gnc-collector-check` unit failed | No GOES-19 file for 45 minutes | Dish and receiver lock, FAZZT service and channel list |
| `failed …: OSError` lines | Truncated file written during a reception error | Same file is retried next pass; persistent → FAZZT logs |
| `Archive API returned HTTP 401` | Token mismatch | Token in `/etc/gnc-collector/env` vs FastAPI |
| `HTTP 409` | Previous pass crashed with its archive run still open | The API expires a run's lease after 45 minutes; later passes succeed after that |
| `failed … (attempt 3 of 3)` | File is permanently unreadable | Given up on; check FAZZT reception logs for that time |
| `HTTP 422` | The environment runs a release from before `gnca` was accepted | Deploy a current release first |

## Not yet decided

- Whether GNC-A images may appear on the anonymous GMS website (today only
  the `goes19` web source is public). Owner decision.
- Which additional products to automate (visible band, true colour,
  rainfall rate, lightning, NWP charts) after the first two run reliably.
- Whether the stall alert should repeat more or less often than every six
  hours, and whether another role should hear it (a notification setting).
