# GMS authored products

**Status:** Active reference  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-11

The product desk in gaa-admin calls FastAPI, which owns authoring and migrations in the separate wxproducts Postgres database.

- Forecasts: `/wxproducts/fcsts` (morning, midday, evening).
- NHC Products: `/wxproducts/nhc` (source guidance collection, inspection and collected history).
- Alerts: `/wxproducts/alerts` (Tropical Weather Outlook and all nine hazard bulletin categories). Old Bulletin and NHC editor URLs redirect to Alerts.

Alerts uses the same segmented tab styling as Forecasts, with responsive rows
and wrapping labels. Product tabs omit the repeated word “Bulletin”; the tsunami
editor is labelled “Tsunami / Earthquake”. These navigation labels do not rename
stored product kinds or official document titles.

The evening forecast covers tonight (18:00–07:00) plus four days, each 07:00–07:00.
Morning covers 07:00–07:00 the next day; midday covers 12:00–07:00 the next day.
The editor and write boundary derive validity and evening dates from the issue date.
The existing JSON content storage is retained. A dedicated Alembic baseline adopts verified Drizzle history without resetting product records.
Morning is issued at 07:00, midday at 12:00, evening at 18:00; marine at 05:00.
Tropical Weather Outlook is issued at 02:00, 08:00, 14:00 and 20:00.
These are Grenada times. New forecasts use today's Grenada date and the fixed
Morning/Midday/Evening slot; issue and validity are read-only. Late publication
retains its scheduled slot and records the actual publication separately.
Bulletins and outlooks retain editable issue/validity fields in their forms,
without duplicate date or schedule selectors above the editor.
The shared Saved products archive includes all dates and authorized forecast,
bulletin and outlook types, paginated by latest update. Opening a saved product
preserves its original issue date; New starts a forecast for today.
Reports are independently entered; automatic carry-forward is not enabled.

Additional schedules supplied: METAR hourly; TAF 00:00/06:00/12:00/18:00;
SYNOP (wxRegister) hourly on the hour. Their timezone and activation scope
are awaiting confirmation. Aviation has a browser-saved draft composer and PDF preview; it does not transmit messages. wxRegister retains its development example.
Local test publications adapted from the September 10 PDFs can be created with
`node --env-file=.env.local scripts/publish-local-forecasts.mjs --date=2026-09-14 --apply`
from gaa-admin. These are explicitly labelled historical test weather; the fourth
evening day is invented. Set `AUTH_API_URL` to a local FastAPI URL and supply
`WXPRODUCTS_ACCESS_TOKEN` for an authorized local author. The script uses the
private authoring API, records the authenticated actor, and never overwrites existing
records. It no longer writes directly to PostgreSQL. With `--apply`, it calls FastAPI preview
validation before each new publication and submits the returned normalized values;
validation failures stop publication. The write endpoint revalidates every request.
Without `--apply`, it only prints unvalidated fixture JSON, requiring no API access.
Use a suitable current test date; historical dates can fail the backend expiry rules.
Outlook systems have separate typed data forms and stable GMS IDs. Legacy narrative-only outlooks remain readable. Each system owns its formation probabilities; an old bulletin-wide probability is never assigned to several systems.

## Publication process

The [public forecast quality audit](forecast-quality.md) records validation,
publication safeguards and the remaining observation-verification gaps against
WMO guidance. Validation is not an accuracy score or a WMO conformity certificate.

An active authenticated product author can save incomplete drafts. Publication
requires valid fields, explicit preview confirmation, and an issue/revision note
after the first save. Author identity is taken from the validated session; the
forecaster field records the operational forecaster. Superusers retain access.
Ordinary authors need active GMS employment, an active ingested grade, and an
unrevoked staff credential. The default permitted grades are GMS_MANAGER,
GMS_ASSISTANT_MANAGER and GMS_SENIOR_TECH. Account activation alone is insufficient.

Superusers can read `GET /api/v1/hr/setup/product-access` and replace a product's
policy with `PUT /api/v1/hr/setup/product-access/{kind}`, supplying
`{"grade_ids":["GMS_SENIOR_TECH"]}`. An empty list permits only superusers.
`GET /api/v1/hr/product-access/me` returns the current user's permitted kinds.
Policies are audited and evaluated on each request; different products may
permit different grades. CAP retains its independent authorization policy.

Each save records an immutable revision with actor, time, action, note and content.
A draft edit preserves the public snapshot. Conflicting saves are rejected.
Withdrawal requires a reason and removes the public snapshot; history remains.

Times are Grenada local time (UTC−04:00). Only issued, currently valid publications
appear publicly. Future, expired and withdrawn products are excluded. Feed
failure is shown as unavailable, never as an all-clear.

Forecasts may be published before their issue time. `publishedAt` records the
publication event; `values.issuedAt` gates public visibility. At noon a published
midday report replaces morning, and at 18:00 evening replaces midday. Late
midday/evening reports leave the previous report visible. Tonight retains its
issue-date tab across midnight until 07:00. At 07:00 the date strip advances;
until a report issued today is published, today shows the matching day of the
newest visible evening outlook (day 1 of last night's, or day 2–4 of an older
one), titled “From the <date> evening forecast” (owner decision, 28 October
2026). Only when no evening outlook is still in date does today say “Awaiting
today’s morning forecast”. Future date tabs use the latest visible evening
outlook, showing full weather details and each period’s coverage. An open weather page refreshes every 30 seconds.
Forecasters do not write impact-based content: it is authored only in GMS alerts
and CAP warnings (owner decision, 23 October 2026). Forecast warnings and impacts
are legacy fields kept so older issues still open, and excluded from forecast
forms and displays. The forecast PDF, and weather.gd's "What to watch", show the
CAP alerts and GMS bulletins in force when the revision was saved (captured by
FastAPI, not entered by the forecaster); forecasts issued before that capture
fall back to their typed text. No missing assessment is rendered as “Minimal” or
an all-clear.

Temperatures follow the GMS sheets: morning and midday require today's maximum
and tonight's minimum; the evening tonight block has only the minimum, and sun
times appear on each of the four outlook days rather than on tonight. The
midday sheet prints the midday temperature at MBIA first.

Forecast choices carry SYNOP meaning so forecasts can later be verified against
the eRegister hourlies at MBIA (owner decision, 23 October 2026). Conditions
(Clear, Fair, Partly cloudy, Cloudy, Overcast) map to total cloud N in oktas
(0, 1–2, 3–4, 5–7, 8); the Weather type picker on every period maps to present
weather ww (for example Light showers 80, Thunderstorms 95); chance of rain
(Low, Medium, High) maps to 0–30, 30–60 and 60–100 % for scoring. The tables are
`CONDITION_OKTAS`, `WEATHER_TYPES` and `RAIN_CHANCE_BANDS` in
`packages/gms/src/products.ts`, mirrored by `src/synop_codes.py`
(kept equal by `tests/wxproducts/test_synop_codes.py`). Which hours count when
verifying is still to be agreed with GMS.

CAP is independent: these bulletins do not automatically create CAP messages,
synchronize their statuses, or contribute to CAP warning counts. Per
[ADR-0013](../adr/0013-cap-alert-self-publish-and-bulletin-linkage.md), an
author who escalates a bulletin to a CAP Alert records the source product's
kind, ID and revision in the CAP Alert's `note` field as a manual convention
— not a database relationship. The admin UI reminds the author to check the
other side on withdraw/cancel, but nothing cascades automatically.

## Configuration and rollout

The FastAPI prestart container applies the wxproducts migration before the desk
starts. For a manual local migration, run:

```sh
cd apps/api/fastapi
uv run --frozen --package fast-back alembic -c src/wxproducts/alembic.ini upgrade head
```

The gms server reads published products straight from FastAPI
(`AUTH_API_URL` + `/api/v1/wxproducts/public/products`), never through
gaa-admin. No browser token or CORS setup is needed. Unavailable
feeds never fall back to the dated September reference weather on the homepage.

The public GET endpoint accepts an optional `kind` query parameter and returns
`{ products: PublishedProduct[] }`. Only current published snapshots cross this
boundary; draft values, actor IDs, and revision history are never exposed. Invalid
kinds return 400; a storage outage returns 503. Responses are not cached.

Public pages: `/weather/issued`, `/weather/tropics` (NHC outlook),
`/alerts/bulletins`, and `/weather/issued/<id>` (the old `/products/*`
URLs redirect).
`/marine/forecast` also shows issued marine bulletins.
Each hazard page (`/alerts/bulletins/<hazard>`, plus the richer `/alerts/cyclone`
and `/alerts/tsunami`) shows both kinds of notice: yellow, orange and red CAP
warnings, and the green-level products issued by GMS, which the site calls
**GMS alerts**. Where GMS has a how-to-prepare page the hazard page links to it
(`src/lib/hazard-pages.ts`). The old `/alerts/marine` address redirects to
`/alerts/bulletins/marine` (`ROUTE_MOVES`). The issued-forecast archive
(`/weather/issued`) lists every product kind; Fisher's forecast reads the
`marine-forecast` kind.
All product forms have printable PDF previews, including the restored forecast and marine layouts and complete data sheets. The public archive of issued products is `/weather/issued` (above); scheduled NHC collection is off by default (see Product model below). Existing legacy product tables and example document components
remain available; the new desk stores authored drafts/publications separately.

## Starting a land forecast from the last one

"Start from issue of <date>" on the morning, midday and evening forecasts copies the wording of the latest published issue of the same kind that has no unfinished edit. Tide, sun and moon times and the midday temperature are not copied. A new or copied form fills them by itself from the tide table, the almanac (morning) and the register (midday) where those have them; "Fill again" asks once more. Type the sun times where there is no button. A filled value can be changed. If you change the date, the sun, moon and temperature values you did not change follow it, and the tides of that day are replaced together; when you had corrected a tide, the form says `Your change to the tides was for <date>.` Tides you typed yourself are left alone. A saved forecast is not refilled by itself: if its date changed, each section says which day its times are for, and "Fill again" replaces only what came from the table (it names the sun or moon times it kept as typed). When you save such a draft, close it and open it again, the line is gone, because the form does not store for which day the times were read: check them against the date yourself. On the evening forecast a line above the tabs names the days whose tides need a look. On the evening forecast each outlook day takes the earlier wording for the same date; a day the earlier issue did not cover stays empty and must be written.

## Issuing the Marine Forecast and the Climate Bulletin

Both are authored in GMS Admin under the weather desk and published by the author (no second reviewer). Field rules and validation are in [the API contracts](../api/contracts.md#marine-forecast-and-climate-bulletin).

**Marine Forecast** (Forecasts page, kind "Marine forecast"; daily, before 05:00 Grenada time):

1. Open Forecasts and choose the Marine forecast tab. "Start from issue of <date>" copies the wording of that published issue (the one before the latest while the latest has an unfinished edit); issue time, validity (05:00 to 05:00 next day), area and forecaster are set for today. Tide times and heights, sun and moon times and the moon phase are not copied; they fill by themselves for the new date, and "Fill again" asks once more. Changing the date replaces the tides together (the form names a corrected tide it replaced); tides you typed yourself stay. A saved forecast says which day its tides and its sun and moon times are for when the date was changed; "Fill again" replaces them only if they came from the table.
2. Fill or check the synopsis, wind, sea state, swell and outlook. Enter wind in knots and waves in metres. Do not type alert or small craft text: the CAP warnings and GMS alerts in force are imported when you save or preview.
3. Choose "Validate and preview", read the preview and the PDF, then tick the review box ("I have checked the content...").
4. Choose "Publish to GMS". The forecast appears on the public marine page and in the issued archive. To pull it back, use Withdraw and give the reason in the revision note.

**Climate Bulletin** (Climate Bulletin page; monthly, issued on the 15th, reviewing the month before):

1. Open Climate Bulletin and start a new issue. Set the volume, issue number and month reviewed (`YYYY-MM`; it defaults to the month before the issue date).
2. The month's rainfall, rain days and temperature figures are shown beside the form from the eRegister month summary; copy them into the bulletin fields (the looking-back rows are typed by hand for now).
3. Fill the ENSO, sea surface temperature, outlook and SPI text and the sector impact rows (at least one impact row or the general implications are needed to publish).
4. Choose "Validate and preview". The PDF is two pages; the editor warns when it runs past two. Tick the review box and choose "Publish to GMS". The bulletin stays live until the next issue.

## Database handover

FastAPI prestart owns weather migrations. The weather URL must target the existing
separate database; this is not a database consolidation. The baseline verifies
Drizzle hashes and the expected table/column/constraint/index/enum structure before
adoption. Stop and reconcile a mismatch rather than stamping an unknown schema.
The adopted history is recorded in `src/wxproducts/migrations/drizzle-history.json` (the web-side Drizzle files were removed on 2026-09-23); new weather migrations use
`src/wxproducts/alembic.ini`. No production migration or deployment is performed
merely by editing these files.

Backend authorization reads identity/grade policy from the main database; product
writes and their audit records use one transaction in the weather database. No
cross-database write transaction is assumed. CAP authorization is unchanged.
The unused structured morning-product server action and its direct database client have been removed. Legacy tables and pure assembly/schema helpers remain for compatibility. Gaa-admin weather readiness now checks FastAPI, and the web runtime no longer needs weather database credentials. Hono is deferred. The product editor now calls FastAPI using the existing HttpOnly session cookie and a session-bound CSRF token. Next.js performs runtime URL rewriting only; it no longer exchanges sessions or executes product server actions. Server-rendered page guards and other apps retain their existing session adapters. Add the editor origin to FastAPI BACKEND_CORS_ORIGINS for cookie-authenticated mutations. Production browser acceptance remains required.

## NHC guidance operations

The NHC workspace contains collection and viewing tools only. Authors select exact
source editions inside Alerts, review deterministic proposed fields, and accept
prefills explicitly. Existing edits are preserved unless the author selects their
replacement. Cross-description identity links and embedded-feature relationships
require confirmation. Regional marine guidance requires a local assessment before
publication. New source editions produce review flags without modifying saved or
published content. Preview confirmation and each product's publication policy
remain in force; no CAP message is generated.

`Pull latest NHC products` defaults to all four families. Optional update and aviation
wallet products are discovered from active Atlantic metadata and official NHC feeds.
The dedicated `nhc-worker` uses Redis queue `grenmet:nhc` and drains durable WxWatch
requests; its dispatcher never initiates a collection without an operator request.
Worker leases recover after interruption and overlapping pulls share one request.
Per-product failures retain the last successful edition and its source timestamps.

The worker needs `WXWATCH_DATABASE_URL`, `REDIS_URL` and `WXWATCH_NHC_ROOT` pointing
to the shared NHC archive volume. API mounts that volume read-only; the dedicated
worker mounts it read/write. Prestart applies the separate WxWatch migration before
serving. The NHC health probe checks its Redis heartbeat without loading database
or image-processing dependencies. Deployment stacks allow 180 seconds of startup
grace: staging cold startup first recorded a heartbeat after 167 seconds. Missing
or stale heartbeats still fail the probe after startup. Grid subsets retain the collector's
existing Atlantic/Caribbean bounding box and are independent of outlook interest
areas. Native-cell point requests use the same worker and retain coordinates,
distance, source units and forecast validity. Guidance reads and original downloads
require existing authenticated archive access. Pulls and prefills require existing
outlook, cyclone or marine author permissions; publication uses its own kind policy.

Source facts, editions, verified assets and decoder lineage remain in WxWatch.
Reviewed guidance is saved alongside scalar values in immutable WxProducts revisions.
Logical edition IDs connect these separate databases. Source passages, qualified
values and unknown meteorological times are retained. Public scalar summaries are
composed by FastAPI, without exposing archive paths or draft guidance. There is no
historical backfill, AI extraction, automatic publication or production rollout.

Feed references: [NHC RSS products](https://www.nhc.noaa.gov/mobile/rss.html) and
[NHC active storm JSON reference](https://www.nhc.noaa.gov/productexamples/NHC_Tropical_Cyclone_Status_JSON_File_Reference.pdf).

Withdrawing an already saved product preserves its revision content and remains available when the NHC archive is unavailable. Saving new guidance and generating source graphics still require archive access.

## Product model (ADR-0051)

Landed on `dev` and staging with the GMS/GAA work of 26 October 2026;
[ADR-0051](../adr/0051-gms-product-model.md) was accepted by the owner on 15 November 2026. In force:

- GMS alerts are green only (notice types Information, Advisory and All clear,
  pending confirmation). A Green bulletin with notice type "All clear" is
  information, not an alert in effect: the weather site lists it as
  "All clear: <title>" and never counts it (owner decision, 30 Oct 2026). Yellow, orange and red are CAP warnings, started from a
  "Raise to warning" button that opens a pre-filled CAP draft (a repeat raise opens
  the existing open warning instead). The green alert stays in force until a
  forecaster withdraws it (open decision); the desk notes "Warning raised".
- The Tropical Weather Outlook sits under Forecasts, with tracked systems. NHC data
  is downloaded by hand; scheduled NHC pulls (every few hours 15 May to 30 November,
  every 6 hours off season) are off by default per environment.

Built since (2 to 4 November 2026, PRs #1029 and #1053):

- The 05:00 Marine Forecast is a forecast (kind `marine-forecast`), valid 05:00 to 05:00
  the next day for Grenada, Carriacou and Petite Martinique waters. It imports the green
  alerts and CAP warnings in force, has no typed small-craft field, has its own
  printable sheet, and is covered by the overdue-forecast reminder at 05:00.
  The older Small Craft bulletin (kind `marine`) remains a separate bulletin kind.

Not built yet:

- A separate `marine-alert` product kind (ADR-0051 proposed one). There is no such kind
  in the code; marine hazards use the existing "Marine / Small Craft" and "Coastal Hazard"
  bulletin categories and CAP.
