# Wind and wave maps for the public site

**Status:** Steps to install and run it. Nothing in the repository installs or starts it.  
**Owner:** Barrels Grenada (GMS chooses what the desk needs)  
**Last updated:** 2026-12-27

"Weather now" on the weather site draws wind and wave maps from ECMWF. A small program
fetches them ([`scripts/scrapy-wxwatch`](../../scripts/scrapy-wxwatch/README.md)), puts the
pictures into the object storage and their descriptions into the weather archive through
the API. This page says how to run it on a machine that is always on, without a container.

The satellite pictures of that page come from another source, not from this program's
timer.

It never touches wis2box or SURFACE, their containers or their data, and it does not use
`deploy-weather.yml`.

## What it fetches

| Source | What | How often | One run | A year |
| --- | --- | --- | --- | --- |
| `ecmwf_charts` | A wind map and a wave map | Every hour; a new pair every three hours | 3 MB | 9 GB |

Sizes measured in December 2026.

**Nothing is deleted.** The archive keeps every picture it collected
([decisions](../exec-plans/wxwatch-archive-model.md#decisions-and-remaining-confirmation)).
DigitalOcean's price for its object storage includes 250 GB for the whole account; each
further GB costs about two US cents a month
([prices](https://docs.digitalocean.com/products/spaces/details/pricing/)). Look at the
account's use before you start, and once a year after that.

**Limits.** One map may have 10 MB, and one run stores 250 MB at most. What the source
sends beyond that is not stored, and the run counts as failed.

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

In GitHub Settings, open Environments, choose the target environment and check whether
it already has the `WXWATCH_INGEST_TOKEN` secret. If it does, use its value from the
password manager in step 3 and leave the environment as it is. If there is no secret,
generate a key with `openssl rand -hex 32`, save it in the password manager, add it as
`WXWATCH_INGEST_TOKEN` and deploy the environment so the API picks it up.

All collectors in an environment share this key. To replace it, follow the steps below.

### Rotate the shared key

1. Pause every collector in the environment. For the map collector, run
   `sudo systemctl disable --now wxwatch-collector@ecmwf_charts.timer`.
   Pause the receiver check too if `WXWATCH_RECEIVER_TOKEN` is unset.
2. Let active runs finish with the old key. Check their logs for a successful close.
   Leave the API key in place until they close. If a run crashed, wait for its lease
   to expire before resuming that source.
3. Update `WXWATCH_INGEST_TOKEN` and deploy the API. Set the same key on every paused
   collector and on the receiver check if it uses that key.
4. Run each collector once by hand with the new key. For the maps, run
   `sudo systemctl start wxwatch-collector@ecmwf_charts.service`.
   When the runs succeed, resume the schedules that were paused.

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
The collector refuses any storage prefix other than `wxwatch`.

The program hands the keys to the storage directly. They are not among Scrapy's settings
and never belong in the journal.

## 4. The first run, by hand

Set `WXWATCH_VERIFY_FIRST_RUN=1` in the settings file from step 3. This run must add two
new maps, then download both by ID through the public API and match the bytes it stored.

```bash
sudo cp /opt/wxwatch-collector/scripts/scrapy-wxwatch/deploy/wxwatch-collector@* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start wxwatch-collector@ecmwf_charts.service
journalctl -u 'wxwatch-collector@*' -n 60 --no-pager
```

The start command returns when the run is over. If the download check fails, check that
the collector and API use the same bucket. If either map is already in the archive, wait
for the next pair before trying again.

## 5. The timer

Once the first run passes, remove `WXWATCH_VERIFY_FIRST_RUN` from the settings file.
Then enable the timer.

```bash
sudo systemctl enable --now wxwatch-collector@ecmwf_charts.timer
```

The run starts at 20 minutes past every hour. The same map again is stored once.

## How to check

- `systemctl list-timers 'wxwatch-collector@*'` names the next run.
- `curl -s https://<API host>/api/v1/wxwatch/public/latest` lists the two maps. The list
  has at most twenty pictures, and each source keeps two places in it, so newer pictures of
  another source never push the maps out.
- "Weather now" shows Wind and Waves.
- When a source has not finished a run for three hours, the roles chosen in the
  notification settings get a notice (`WXWATCH_FEED_STALE_MINUTES`).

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

1. Disable the timer with `sudo systemctl disable --now wxwatch-collector@ecmwf_charts.timer`.
2. If a run is still active, wait for `wxwatch-collector@ecmwf_charts.service` to finish
   or stop it with `sudo systemctl stop wxwatch-collector@ecmwf_charts.service`.
3. Revoke the storage access key made for this collector in step 2.
4. Remove `/etc/wxwatch-collector/env`.

Keep `WXWATCH_INGEST_TOKEN` set in the environment. Anyone who still has the shared key
can deliver to the API. If the machine is given away or may be compromised, replace the
key everywhere as described in step 1.

Pictures already in the archive stay there. The site stops showing the maps nine hours
after the last one.

- **The notice about it:** three hours after the last good run, and then once a day for up
  to 14 days, the source raises "Weather image feed stopped". It goes to the people with
  the roles `cap-admin` and `management`, or the roles chosen in the notification settings.
  `WXWATCH_FEED_IGNORED_SOURCES` of the API and the worker silences a source, but the deploy
  does not set it from GitHub yet.

## When something is wrong

A failed run says why in the line `Collection failed: ...`. No key is ever in it.

| What the journal says | Why | What to do |
| --- | --- | --- |
| `Nothing was fetched: WXWATCH_INGEST_TOKEN ...` | The settings file has no valid key | Set the environment's existing key from step 1 in the settings file in step 3 |
| `Nothing was fetched: the pictures would stay on this computer ...` | The `STORAGE_*` values are missing | Step 3 |
| `Nothing was fetched: STORAGE_PREFIX must be wxwatch` | The API reads only that prefix | Set `STORAGE_PREFIX=wxwatch` |
| `Archive API returned HTTP 503 for /runs` | The API has no active ingest key | Check the environment secret in step 1 and confirm it has been deployed |
| `Archive API returned HTTP 401 for /runs` | The collector's key differs from the API's key | Check that the settings file uses the shared key for the target environment |
| `Archive API returned HTTP 409 for /runs` | Another run of the same source is open. After a crash it stays open for 45 minutes | Wait. It ends by itself |
| `Archive API returned HTTP ... for /runs/.../finish` | The run could not be closed, after four tries. It stays open for 45 minutes | Wait. It ends by itself |
| `Skipping ECMWF chart ...` | The response did not match the product, valid time or area | Check the chart on the source's page. The next run tries again |
| `Crawl produced ... usable images; expected at least ...` | The source sent fewer pictures, or old ones | Look at the source's own page. The next run tries again |
