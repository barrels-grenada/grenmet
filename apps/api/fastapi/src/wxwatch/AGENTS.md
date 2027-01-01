# wxwatch domain — agent context

**Owner:** GMS (weather imagery archive). Barrels maintains the code.

## Data
Separate PostgreSQL database with its own Alembic history (`alembic.ini`, `migrations/`); image objects in S3-compatible storage.

## Layout
`router.py` (`/api/v1/wxwatch/*`: gallery, catalogue, metadata), `image_router.py` (`/wxwatch/images/…` signed redirects or local files, `/wxwatch/assets/{id}`; account-limited 600/minute; sends file bodies after `release_before_streaming` on the sign-in and archive sessions, #2599, tests `tests/test_stream_releases_session.py`), `ingestion.py` (worker-only archive writes), `catalogue.py`, `derivations.py`, `assets.py`, `service.py` (UTC gallery selection in three-hour floor buckets).

The NHC feed lives in `src/nhc/` (#2997); its tables stay in this archive database and migrations (`0005_nhc`, `0007_nhc_workspace`).

## Invariants
- Ingestion is **worker-only**: bearer token `INGEST_TOKEN` (≥32 chars) compared with `hmac.compare_digest`, per-source expiring leases, idempotency keys. The Scrapy collector (`scripts/scrapy-wxwatch`) submits through this API; it has no database credentials.
- `GET /api/v1/wxwatch/ready` is anonymous and returns only 204/503.
- Image bytes are served through authenticated storage routes, never public bucket URLs.
- `assets.find` does all the database work of a delivery and `assets.deliver` takes no session, so the route releases its connections between the two (#2599); `public_router.image` releases after its lookup.
- The only anonymous imagery is `public_router.py` (`GET /wxwatch/public/latest`, `/wxwatch/public/images/{id}`): rows of the sources in `SOURCES` only, by id, with CDN cache headers: GOES (`goes19`, NOAA/NESDIS public domain) and ECMWF open charts (`ecmwf_charts`, CC BY 4.0, owner decision 23 Dec 2026), each with its credit; a model map always says it is not an official GMS forecast; bytes come from the local archive or a 60 s signed redirect. Never add another source there without an owner decision.

- `archive_provider.py` registers this archive with the kernel `src/weather_archive.py`; `nhc` and `wxproducts` use it from there, never by importing `wxwatch` (#2873).
- NHC reads, requests, import and the NHC worker moved to `src/nhc/` (see its `AGENTS.md`). Here, `gms_sweeps.py` and `alerts.py` only read its tables.

- `alerts.py` only reads NHC job state to notify; it never writes the archive. Set `WXWATCH_ALERT_ORGANISATION_ID` (default `gaa`) and `nhc.pull_failed` goes to `cap-admin` and `management` by default; an admin can change the roles in notification settings (and with none chosen nobody is told).
- `alerts.py` also watches the collectors (`notify_stale_feeds`, worker job `check_feed_freshness`): a source in `collection_runs` whose last `finished` run is older than `WXWATCH_FEED_STALE_MINUTES` (default 180) raises `wxwatch.feed_stale` to the same default roles, once a day per source. Failed, expired and running runs do not count as good. A source with no run at all for 14 days is treated as retired; list a source in `WXWATCH_FEED_IGNORED_SOURCES` to silence it sooner.
- `POST /wxwatch/receiver-alerts` (its own `RECEIVER_TOKEN`, constant-time compare, scoped to this route; falls back to `INGEST_TOKEN` only while unset, #4142) is the GNC-A receiver check's hook (#4105): `alerts.notify_receiver_stalled` raises `wxwatch.receiver_stalled` (urgent) to the same default roles, at most once per 6 hours per source. Only `gnca` is accepted; the collector cannot see a stall itself.
- Audit: the archive is machine-ingested and has no human edits; image changes are not audited (#2906 non-goal).

- Source `model_monitoring` holds pictures imported once from old monitoring sheets. It is staff only (not in `public_router.SOURCES`) and not a collector (never reported stale). Its only time is `time_basis=sheet_date`, the date of the sheet, which is not an observation time: the archive filters by it, and the synoptic gallery (`service.load_images`) leaves those rows out. Without one the time is unknown. Products are one per sheet year until someone says what each picture shows. An undated picture whose month is known (`raw_metadata.sheet_month`, `YYYY-MM`) is grouped under that month; its time stays unknown, so no date is made up.

## Tests
`tests/wxwatch/` (public satellite, archive, assets, catalogue, gallery, ingestion, migration, NHC alerts). NHC tests are in `tests/nhc/`.

## Related
`docs/exec-plans/wxwatch-archive-model.md`, ADR-0003, `scripts/scrapy-wxwatch/README.md`.
