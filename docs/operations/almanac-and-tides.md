# Almanac and predicted tides: operations

**Status:** Active reference  
**Owner:** Barrels platform  
**Last updated:** 2026-12-23

Domain notes: `apps/api/fastapi/src/almanac/AGENTS.md`.
Public routes: `docs/api/contracts.md` (almanac section).

## What is stored

| Data | Table | Written by |
| --- | --- | --- |
| Sun, civil twilight, moonrise and moonset, moon phase name, per day and location (`mbia`, `lauriston`) | `almanac.astro_day` | `scripts/build_almanac_year.py` |
| Principal phases (new, first quarter, full, last quarter) | `almanac.moon_phase_event` | `scripts/build_almanac_year.py` |
| Predicted high and low tides, station `pric` (Prickly Bay): v1.4 (Oct to Dec 2026) and v1.5 (2027, loaded in production on 1 Dec 2026, #1200, and on staging on 23 Dec 2026) | `almanac.tide_prediction` | `scripts/import_tide_table.py` |

Astral computes rise, set and twilight locally. The almanac computes principal
moon phases from *Astronomical Algorithms*, chapter 49, also offline.
Tides come only from the owner's table. Neither the CSV nor its values go into git.

## Import next year's tide table (before 1 December)

Nothing alerts when the stored table is about to end, so file an issue each autumn
(the 2027 table was #1200; its owner hand-over and checks are archived in
[tides-2027.md](../archive/tides-2027.md)). The owner runs the Prickly Bay tide tool
for the next period and exports a CSV in the same columns as the current file.

1. Confirm the file has the expected header (`event_type`, `time_utc`,
   `height_m_relative_uhslc_mllw_provisional_crosswalk`, `status`, `timing_quality`).
2. Dry run first. It needs no database and writes nothing: it prints the event
   count, the first and last events in UTC and AST, events per month, and any gap
   over 13 hours, AST date with no event or duplicate time, and exits non-zero if
   a check fails or the file does not cover `--expect-from`/`--expect-to`.

   ```bash
   cd apps/api/fastapi
   uv run --frozen --package fast-back python -m scripts.import_tide_table \
       /path/to/pric-tides-2027-01-01-to-2027-12-31.csv --source-version v1.5 \
       --expect-from 2027-01-01 --expect-to 2027-12-31 --dry-run
   ```

3. Run it again without `--dry-run` against the target database. It is safe to
   re-run. The same checks run first and a file that fails them is refused
   before connecting. It then prints the target host and database. Unless
   `ENVIRONMENT=local` on a local host, the run is refused until you repeat the host
   with `--confirm-host <host>` (staging, production, a remote host, and `db` under
   production all need it).
   A bad row stops the import and names its line;
   nothing is written when parsing fails.
4. Check the public route for a date in the new period:
   `GET /api/v1/almanac/public/tides?station=pric&from=...&to=...`. Every response
   must carry the "predicted, not for navigation" note.
5. Load local, then staging, then production, and check that the new table joins
   the previous one with no gap (for 2027:
   `from=2026-12-31&to=2027-01-01`). Close that year's issue once it is live.

## Build a new year of sun and moon data (before 1 January)

**After the moon phase correction, rebuild every stored year**, including 2026
and 2027 where present. Run the command once per year without `--location` so
both locations receive the corrected daily names. The script replaces that
year's phase events, including any dates that moved. No migration is needed.

```bash
cd apps/api/fastapi
uv run --frozen --package fast-back python -m scripts.build_almanac_year --year 2027
```

It prints the target host and database first and, like the importer, needs
`--confirm-host <host>` for a non-local database. It upserts the day rows for
both locations and replaces the year's principal phases. Re-running is safe. Run it before the public site or product forms need
the year. The public routes return only the days that exist, so a missing year
shows as empty `days`, not as wrong data.

## Things to know

- Predictions are provisional and not for navigation. Keep that wording on every
  surface that shows tides.
- A principal phase belongs to the Grenada date of its estimated UTC instant
  (accurate to a few minutes). For example, the full moon at 01:28 UTC on
  24 December 2026 falls at 21:28 on 23 December in Grenada. Check that the
  astronomy response gives 23 December for `full`, with `Full Moon` on the 23rd
  and `Waning Gibbous` on the 24th. Cached responses can last a day.
- The Lauriston coordinate is an airfield reference from the guidance code, not a
  surveyed position. Confirm it before publishing Carriacou times as official.
- The sun and moon accuracy test compares against
  `apps/api/fastapi/tests/almanac/fixtures/reference_grenada_de421.json`, computed
  with Skyfield and JPL DE421 (independent of Astral) because the USNO API is
  unreachable from our hosts. Regenerate with
  `uv run --with skyfield==1.55 --no-project python scripts/almanac/make_reference_fixture.py`
  from `apps/api/fastapi` (Skyfield is not a project dependency). Sun times
  allow 120 seconds of error. Principal phase dates must match exactly.
- The CSV is the owner's data. Keep it outside the repository.
