# FastAPI Scripts

Development, seeding, import and operations scripts for the FastAPI backend.
Run them from inside the running API container:

```bash
docker compose exec api bash
```

Each Python script's docstring explains its arguments; most writing scripts
preview by default and write only with `--apply`.

## Scripts

| Script | Purpose |
|---|---|
| `format.sh` | Run ruff check --fix + ruff format |
| `lint.sh` | Check the Python version, then run ruff check, ruff format --check and mypy |
| `dev.sh` | Convenience wrapper for common docker compose commands |
| `prestart.sh`, `backend_pre_start.py`, `initial_data.py` | Container start-up: wait for the database, run migrations, create initial data |
| `backup-database.sh` | Manual database backup |
| `generate-secrets.sh` | Generate strong secrets for a deployment |
| `seed_data.py` | Create the local development users in `CUSTOM_USERS` (refused outside `ENVIRONMENT=local`) |
| `clear_seed_data.py` | Remove test users matching `testuser*@example.com` |
| `seed_production.py` | First-time initialisation of a deployed environment; preview by default, `--apply --environment <exact environment>` writes once |
| `grant_superuser.py` | Grant superuser to the first administrator of an empty system (ADR-0059 rule 1) |
| `seed_auth_catalogue.py` | Initialise permission and role definitions without creating accounts |
| `seed_catalogues.py` | Create-once seeds for the FastAPI-owned GAA catalogues |
| `seed_gaa_organisation.py`, `seed_department.py` | Preview, then add missing GAA structure or department membership |
| `seed_public_holidays.py` | Seed a year of Grenada public holidays into `hr.public_holiday` |
| `seed_staging_demo.py` | Staging-only demo data for Barrels Bookings and Barrels Events (see below) |
| `seed_sample.py` | Made-up sample data for local development and staging, one area at a time (see below) |
| `seed_events_demo.py`, `seed_hr_leave_demo.py` | Local demo data for Events and HR leave approval |
| `seed_e2e_cap.py`, `seed_e2e_hr.py`, `e2e_wis2.py`, `e2e_worker.py` | Browser-journey fixtures (ADR-0081 step 5) |
| `check_onboarding.py` | Read-only onboarding preflight; `--require-complete` for acceptance gates |
| `leave_reconciliation.py` | Read-only CSV comparing the leave ledger with legacy balance and carry-over tables; `--require-reconciled` exits 1 on findings. Output contains staff emails: HR only |
| `import_roster.py`, `import_roster_json.py` | Import a monthly duty roster from a CSV grid or the converter's JSON file |
| `import_cl1_synop.py`, `import_daily_values.py`, `mark_imported_historical.py` | Import a month of the hourly register sheet (CL1) as drafts, add daily values, mark the importer's drafts historical |
| `rehearse_observation_day.py` | Staging only, run by hand: record and approve 24 made-up hours of 78958 for a past UTC day with sending off, then PASS or FAIL for daily checks 1 to 3 and the export of check 5 of the parallel run. Runs on the host, not in the container (`docs/operations/eregister-78958-parallel-run-runbook.md`, section 2) |
| `import_nhc_archive.py` | Verify and preview an NHC run manifest; `--apply` writes the catalogue |
| `verify_tafs.py` | Score a month of TAF and METAR text files, no database (`docs/operations/taf-verification.md`) |
| `import_tide_table.py`, `build_almanac_year.py` | Load the predicted tide table and build a year of the almanac |
| `backfill_wxwatch_catalogue.py` | Preview or apply one bounded WxWatch catalogue batch |
| `fetch_iwxxm_schemas.py` | Fetch the pinned WMO IWXXM schemas for offline validation |
| `metpy_fixtures.py` | MetPy oracle fixtures for the TypeScript met calculations |

## Seeding

```bash
# From inside the container
python scripts/seed_data.py            # create the users in CUSTOM_USERS
python scripts/seed_data.py --reset    # clear test users first, then create
python scripts/clear_seed_data.py      # remove test users only
```

Or via docker compose from `apps/api/fastapi`:

```bash
docker compose exec api python scripts/seed_data.py --reset
```

`seed_data.py` options:

| Option | Description | Default |
| --- | --- | --- |
| `--count` | Number of users to create from `CUSTOM_USERS` | All |
| `--reset` | Clear existing test users before creating | False |
| `--verbose`, `-v` | Enable detailed logging | False |

Edit the `CUSTOM_USERS` list at the top of `seed_data.py` to choose which users
are created; there are no automatic generic users. Existing users are skipped,
so use `--reset` for a clean slate. If the database connection fails, check
that the stack is running (`pnpm status`).

Staging only: `seed_staging_demo.py` creates a synthetic studio (bookings in every state, a deposit service) and a verified and a pending events organiser with orders. It refuses unless `ENVIRONMENT=staging`, `DEMO_SEED_ENABLED=true` and the database name ends with `_staging` (see `docs/env.md`); it previews by default and `--apply` writes. Safe to repeat; demo bookings are matched by their `[demo] <key>` notes, so do not edit those.

### Sample data for local and staging

`seed_sample.py` loads the same made-up set into a local or a staging system. It previews by default, `--apply` writes and `--only <area>` picks one area. It only adds: a second run adds nothing twice, and a record that is already there is never changed or deleted. There are two exceptions: a sample the tool has not finished itself, such as last month's draft roster, and only while nobody else has worked on it; and the payment link of the demo studio, which a run puts back when somebody cleared it.

```bash
# local, from apps/api/fastapi
uv run --frozen --package fast-back python scripts/seed_sample.py --apply

# staging
docker compose -p grenmet-staging exec -e SAMPLE_SEED_ENABLED=true api python scripts/seed_sample.py --apply --only weather
```

| Area | What it adds |
| --- | --- |
| `weather` | Seven past UTC days of hourly readings as `historical` (archive) rows, which are never sent and never the current reading; published forecasts marked SAMPLE; one outlook and two bulletins as drafts; three CAP Exercise warnings as drafts |
| `people` | A department of its own, `sample-services`, with eight invented staff; this month's duty roster published and next month's as a draft; leave requests in every state except waiting; absence, daily status and training records. A later run publishes that draft, adds the next month's roster, and finishes what a run that broke off left half done |
| `ops` | A log of its own in the GAA organisation, with entries on the last three days, and four incidents: closed, open, an exercise and a draft. A later run fills the last three days again, so days further back without a run stay empty, and a run later the same day adds the hours passed since |
| `stores` | One store room and five items whose codes start with `SAMPLE`, their opening stock, and six requisitions of `sample-services` in different states. Needs `people` first |
| `shop` | A business of its own, "Sample Corner Shop (made-up data)": six priced products, today's three cash sales, a sales route with today's run, and a second route that a tester can drive. A later run adds that day's sales and run |
| `bookings` | The demo studio and events organiser of `seed_staging_demo.py`, now also for local development. When no demo booking or event is still to come, a new set with current dates is added beside the old one |

- Readings go only into UTC days without any reading, and the newest two days stay empty. `rehearse_observation_day.py` needs an empty day: use one of those two, or one older than nine days. A day of 2026 works only while it is less than 7 days old.
- The daily newsletter leaves out every forecast marked SAMPLE (`src/forecasts/newsletter_source.py`). A real forecast keeps its place: no sample land forecast is published for a day that has a real one of any kind, nor while a real evening forecast runs. A real one that is published after the samples is not protected: a later sample of the same day still replaces it at 12:00 and 18:00, so withdraw that sample first. The sample evening forecast also supplies the four following days until a real evening forecast is issued.
- Published means published: anyone who can open the test site can read these texts, a forecast of today also before its issue time.
- To the duty reminders and the forecast scores a sample is an ordinary issued forecast: a sample of today stops the "forecast overdue" notice of its kind, and a sample evening forecast can be scored. Do not load samples on a day when those are tested.
- `--evening-file <file>` (`-` for standard input) also adds one evening forecast from a private JSON file, for a sample that may not be in this repository. It is marked SAMPLE too, and checked in full before anything is written, also in the preview. Load it before the other samples: when a newer sample evening forecast would hide it, it is not saved and the report says so.
- The samples are signed by accounts of the seed's own. When such an address or username belongs to an account it did not make, or that somebody has signed in to or given a role since, the run is refused.
- Nothing may leave the system: the run stops with an error if a sample would queue mail, a notification, a warning delivery, a social post or a WMO send. The check watches the main database's session; it does not see SQL written as text, so a new area must not insert that way.
- Locally every database must be on the same server and port, on this machine, with the server written the same way (`localhost` and `127.0.0.1` count as two). This stops a run when one address goes through a tunnel to a deployed database.
- The sample staff have no role, and their addresses are on the do-not-mail list. None of their forms waits for a decision and none of their courses is about to run out, because the daily HR reminders tell everyone with the `hr-admin` role. If a run stops with an error, run it again the same day: it finishes the forms that the first one left waiting. To try approvals, make a form with a tester's own account. As with any form, its final approval tells the `hr-admin` holders.
- The seed gives nobody access. To see the shop, add a tester to that business in the admin app and give them the role of the Shop Keeper or Salesbus app. They must be an owner or admin of the business: a plain member finds it in the list but cannot open its products and sales. The log and the incidents show only while those apps are switched on for GAA.
- The sample log takes no automatic entries. Its daily summary goes to whoever subscribes to that log. The seed leaves a log of that name alone when somebody else made it or lets it take automatic entries. Also, loading the sample incidents posts nothing to the other logs. Opening, closing or reopening one by hand does: like any incident, it writes a line in the real GAA log.
- `bookings` queues nothing while it runs, and saves its bookings and events all together or not at all. The reminders and expiry notices that the hourly jobs would send later for the demo's own bookings and tickets are closed in advance, for the invented customers and for the studio. What a tester books is mailed as usual. If a tester sets a web hook or the waiting list at the demo studio, a demo booking that runs out reaches those like any other. An organiser that a moderator has decided about stays as decided; without approval no events are added. When somebody switched Events or payments off for the demo, or lets the studio collect deposits itself, that part is skipped and reported.
- A new area is one module in `scripts/sample_data/` and one line in `AREAS`. Invented names and `example.com` addresses only, never an export of a real database.

**Taking samples away.** There is no clean-up command, because most of these records are append-only.

| Sample | How to find it | What can be done |
| --- | --- | --- |
| Hourly reading | `register_observations.body ->> 'notes'` is `SAMPLE DATA: made-up values, not an observation.` | It holds its hour of station 78958: an import skips that hour and an observer's new entry for it is refused (409). Correct it on the Old observations page of GMS Admin, where a second person approves it; the sample is kept as the superseded row. The corrected reading stays an archive row (`historical`) as well, so it can never be sent, exported or scored as an accepted reading. Load real hours for those days before the samples, not after |
| Forecast, bulletin, outlook | Its texts start with `SAMPLE DATA` | Withdraw a published one at the forecast desk. Its revisions stay |
| Forecast from `--evening-file` | The same | The same, so the private text stays in that database and in its backups for good. Load only text that may stay there |
| Roster, leave and other HR forms | They belong to the department `sample-services` | Ordinary HR actions. The department and its people stay |
| Log, incidents | The log and the incident category say "made-up data"; texts start with `SAMPLE:` | Archive the log and the category. Incidents keep their number in the organisation's series |
| Stores | Codes start with `SAMPLE` | Make the items and the store room inactive. Stock movements stay |
| Shop | The business "Sample Corner Shop" | Switch the app off for that business. Sales are append-only |
| Warning | Its note and headline start with `SAMPLE` | It is a draft and nothing sends it. There is no delete; leave it |
