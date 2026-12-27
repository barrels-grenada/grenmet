# Weather pictures for the public site

**Status:** Steps to install and run it. Nothing in the repository installs or starts it.  
**Owner:** Barrels Grenada (GMS chooses what the desk needs)  
**Last updated:** 2026-12-27

"Weather now" on the weather site draws satellite pictures from NOAA and wind and wave
maps from ECMWF. A small program fetches them ([`scripts/scrapy-wxwatch`](../../scripts/scrapy-wxwatch/README.md)),
puts the pictures into the object storage and their descriptions into the weather archive
through the API. This page says how to run it on a machine that is always on, without a
container.

It never touches wis2box or SURFACE, their containers or their data, and it does not use
`deploy-weather.yml`.

## What it fetches

| Job | What | How often | One run | A year |
| --- | --- | --- | --- | --- |
| `goes19-phone` | Four satellite views, 900 x 540, for the public site | Every ten minutes | 1.4 to 1.9 MB | 75 to 100 GB |
| `goes19` | Eight views, 3600 x 2160, for the desk, and the four small ones | Every three hours | 27 MB | 80 GB |
| `ecmwf_charts` | A wind map and a wave map | Every hour; a new pair every three hours | 3 MB | 9 GB |

Sizes measured on 24 and 27 December 2026; a picture by day is larger than one at night. The originals (7200 x 4320) are three times as large
as the desk size and stay at NOAA, which keeps ten days of them.

**Nothing is deleted.** The archive keeps every picture it collected
([decisions](../exec-plans/wxwatch-archive-model.md#decisions-and-remaining-confirmation)).

**Expected growth:** about 165 to 190 GB a year for one environment when all three jobs run,
and 75 to 100 GB with `goes19-phone` alone. DigitalOcean's price for its object storage
includes 250 GB for the whole account, so everything else that is stored there counts
too; each further GB costs about two US cents a month
([prices](https://docs.digitalocean.com/products/spaces/details/pricing/)). Look at the
account's use before you start, and once a year after that.

**Limits.** One satellite picture may have 20 MB, one map 10 MB, and one run stores
250 MB at most. What a source sends beyond that is not stored, and the run counts as
failed.

## Before you start

- The owner has agreed to the storage and its price.
- The machine is always on, reaches the internet over HTTPS and has `git`, `uv` and
  systemd. It needs no open port.
- The target environment runs a release with this page in it.
- `uv --version` says 0.13.8 or newer.
- The API of that environment reads its pictures from a bucket of the app, **never the
  backup bucket**. All `STORAGE_*` secrets of the environment are set: while they are
  missing, staging falls back to the store named by `DO_SPACES_*`.

## 1. The key

The API refuses every delivery until it has the key, and it gets the key only with a
deploy. So set it before a release.

1. Make a key: `openssl rand -hex 32`. Keep it in the password manager.
2. GitHub, Settings, Environments, choose the environment, add the environment secret
   `WXWATCH_INGEST_TOKEN` with that key. Each environment has a key of its own.
3. Deploy the environment as usual.

## 2. The storage

Make an access key for the collector alone, limited to the bucket of that environment's
app, with read and write. A key of its own can be taken away without touching the app.

## 3. The program

`<release>` is the tag that the environment runs.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin wxwatch
sudo git clone --depth 1 --branch <release> https://github.com/barrels-grenada/grenmet.git /opt/wxwatch-collector
cd /opt/wxwatch-collector
sudo env "PATH=$PATH" UV_PYTHON_INSTALL_DIR=/opt/wxwatch-collector/.python \
  uv sync --frozen --no-dev --package wxwatch
```

The settings, in a file that only root can read. systemd hands them to the program:

```bash
sudo install -d -m 0700 -o root -g root /etc/wxwatch-collector
sudo install -m 0600 -o root -g root /dev/null /etc/wxwatch-collector/env
sudoedit /etc/wxwatch-collector/env
```

| Setting | Value |
| --- | --- |
| `WXWATCH_API_URL` | `https://<API host>/api/v1/wxwatch` |
| `WXWATCH_INGEST_TOKEN` | the key of step 1 |
| `STORAGE_ENDPOINT_URL`, `STORAGE_REGION`, `STORAGE_BUCKET` | as the app of that environment has them |
| `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | the key of step 2 |
| `STORAGE_PREFIX` | `wxwatch` |
| `STORAGE_OBJECT_ACL` | `private` |

A key goes over HTTPS only. Without the `STORAGE_*` values the program refuses to send to
an API on another computer, because the site would list pictures that it cannot reach.

The program hands the keys to the storage directly. They are not among Scrapy's settings
and never belong in the journal.

## 4. The first run, by hand

```bash
sudo cp /opt/wxwatch-collector/scripts/scrapy-wxwatch/deploy/wxwatch-collector@* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start wxwatch-collector@ecmwf_charts.service
sudo systemctl start wxwatch-collector@goes19-phone.service
sudo systemctl start wxwatch-collector@goes19.service
journalctl -u 'wxwatch-collector@*' -n 60 --no-pager
```

Each command returns when its run is over. Go on only when all three ended without an
error.

## 5. The timers

```bash
sudo systemctl enable --now wxwatch-collector@goes19-phone.timer \
  wxwatch-collector@goes19.timer wxwatch-collector@ecmwf_charts.timer
```

The desk run starts at 22 minutes past 00, 03, 06 ... UTC. NOAA's picture of the full hour
is out about 16 minutes later, and the phone runs start at :07, :17, :27 and so on: the API
takes one run of a source at a time, so keep the minutes apart when you change one.

## How to check

- `systemctl list-timers 'wxwatch-collector@*'` names the next run of each.
- `curl -s https://<API host>/api/v1/wxwatch/public/latest` lists fourteen pictures: eight
  for the desk, four for the public site and two maps. Sizes that were collected earlier
  come after them, up to twenty in all; the two maps always keep their places.
- "Weather now" shows Satellite, Wind and Waves.
- When a source has not finished a run for three hours, the roles chosen in the
  notification settings get a notice (`WXWATCH_FEED_STALE_MINUTES`).
- `goes19` and `goes19-phone` count as one source there. While the small run succeeds, a
  failing desk run gives no notice: `systemctl --failed 'wxwatch-collector@*'` names it.

## A new release

```bash
cd /opt/wxwatch-collector
sudo git fetch --depth 1 origin tag <release> && sudo git checkout <release>
sudo env "PATH=$PATH" UV_PYTHON_INSTALL_DIR=/opt/wxwatch-collector/.python \
  uv sync --frozen --no-dev --package wxwatch
```

Copy the unit files again when they changed (step 4). A release that does not touch
`scripts/scrapy-wxwatch` needs nothing here.

## How to stop it

- **Stop fetching:** `sudo systemctl disable --now` with the three timers of step 5. After
  30 minutes the site marks the last satellite pictures as old, and after nine hours it
  no longer draws the maps.
- **The notice about it:** three hours after the last good run, and then once a day for up
  to 14 days, each source raises "Weather image feed stopped". It goes to the people with
  the roles `cap-admin` and `management`, or the roles chosen in the notification settings.
  `WXWATCH_FEED_IGNORED_SOURCES` of the API and the worker silences a source, but the deploy
  does not set it from GitHub yet.
- **Shut the door:** take `WXWATCH_INGEST_TOKEN` off the environment and deploy. The API
  refuses deliveries again. Pictures that are already in the archive stay.

## When something is wrong

A failed run says why in the line `Collection failed: ...`. No key is ever in it.

| What the journal says | Why | What to do |
| --- | --- | --- |
| `Nothing was fetched: WXWATCH_INGEST_TOKEN ...` | The settings file has no key, or a short one | Step 3 |
| `Nothing was fetched: the pictures would stay on this computer ...` | The `STORAGE_*` values are missing | Step 3 |
| `Archive API returned HTTP 503 for /runs` | The API has no key yet | Step 1, then a deploy |
| `Archive API returned HTTP 401 for /runs` | The two keys differ | Compare step 1 and step 3 |
| `Archive API returned HTTP 409 for /runs` | Another run of the same source is open. After a crash it stays open for 45 minutes | Wait. It ends by itself |
| `Archive API returned HTTP ... for /runs/.../finish` | The run could not be closed, after four tries. It stays open for 45 minutes | Wait. It ends by itself |
| `Crawl produced ... usable images; expected at least ...` | The source sent fewer pictures, or old ones | Look at the source's own page. The next run tries again |
