# Loading a month of register sheets from CSV

**Status:** Active runbook
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-22

Use this to load a past month of the paper register for station 78958 into the
eRegister: first the hourly sheet (CL1 SYNOP), then the observers' daily values.
Both importers are in `apps/api/fastapi/scripts/`. Their rules live in
`apps/api/fastapi/src/eregister/cl1_import.py` and `daily_import.py`; the
design notes are in `docs/api/eregister-reference.md` (Hourly sheet import).

Register staff can also upload an hourly sheet, as Excel or CSV, in GMS Admin under
wxRegister, **Old observations** (`/wxproducts/hourly/old`). A second person approves the
hours there and they become archive records. That page does not take the daily values.

## Before you start

- First set all columns of the sheet to the format "General". Excel writes to the CSV what
  a cell shows: a wind speed of 10.4 in a cell without decimals arrives as 10, and no
  check can see that.
- Save each month as its own file, in Excel as "CSV UTF-8 (Comma delimited)". A file in
  another encoding is refused, and so is one with a row of fewer than 37 columns: the
  output names the row and nothing is saved. Excel can leave out empty cells at the end of
  a row; type 0 in the last column (909) of that row and save again. Nothing may stand
  to the right of that column (AK): the file is refused and the output names the row and
  the column. Either the values of that row moved to the right, or somebody typed beside
  the table. A file that was cut off ("unexpected end of data") is refused too: save it
  again. Keep the
  files in the gitignored `temp-files/` folder or in `/private/`. Never commit a
  real sheet: the repository is public.
- Run the importers on the host machine that holds the local database, with
  `ENVIRONMENT=local`. They refuse to save anything otherwise, and they refuse a
  register database that is not on this machine. `--allow-non-local` is the
  owner's go only.
- Load the hourly sheet before the daily values. The daily importer only adds
  values to hourly drafts that the hourly importer made.
- The sheet does not hold the 24-hour pressure change. Compare it with the paper register;
  neither the import nor the comparison with the sheet can check it.

## Step 1: hourly sheet (dry run first)

```bash
cd apps/api/fastapi
uv run --frozen --package fast-back python scripts/import_cl1_synop.py \
  --csv /path/to/hourly-sheet.csv --report /path/to/hourly-report.csv
```

Without `--apply` nothing is saved. The output and the `--report` file list every
issue: a row whose pressure and dry bulb are both empty or zero is an hour that
was not observed; two or more rows for one hour (a row that holds nothing at all
does not count), values the register would refuse,
a typed cell with a fraction or text (a wind speed of 10.4), and a cloud layer with
a form or a height but no amount block that hour.

- **Month.** The sheet's month is the one that most rows have, and the output names it:
  check that it is the right one. A row of another month or year is refused
  (`other_month`): correct its date. If two months have the same number of rows, the whole
  file is refused and nothing is saved.
- **Hours without a row.** The output lists the hours of that month that no row has. An
  hour in this list beside an hour with two rows usually means a mistyped day.
- **Two rows for one hour.** None of them is saved, because nobody can say which one is
  right. The output names the rows. Correct the day or the hour, or delete the wrong row,
  and run again. A row counts also when it has no pressure and no dry bulb but holds
  something else, such as a wind. Only a row that holds nothing at all does not.
- **Warnings that a person must look at.** A sea level pressure of 0 in an observed hour is
  stored as 1000.0 hPa, and a dry bulb of 0 as 0.0 °C. A remark of more than 4000
  characters is cut there. A layer height that no code has is stored as the nearest one. An
  hour that counts as not observed but holds other values is not saved.

Read the report before going further. Fix the sheet or the decision, then repeat
the dry run until the report is acceptable.

An hour that is not saved is not changed in the register: a blocked hour, an hour
that was not observed, a row whose time cannot be read, and an hour that no row has (any
more). If an earlier import saved
it, the output lists it under "Hours still in the register from an earlier import": those
values stay, and a draft can still be approved. Correct the sheet and run again, or
correct the hour in the register. An hour in that list with "dated in another month" can be
right: the sheet of that month may have saved it. If the register does not answer, the
output says that this is not known; run it again before you save.

An importer from before 23 December 2026 saved a row with a mistyped month under that month.
Once its date is corrected in the sheet, the list no longer shows that wrong hour. Look in
the register at the month that was typed by mistake, and reject that hour if it is a draft.

When the dry run is clean, save the passing hours as drafts:

```bash
uv run --frozen --package fast-back python scripts/import_cl1_synop.py \
  --csv /path/to/hourly-sheet.csv --report /path/to/hourly-report.csv \
  --apply --actor <your-register-username>
```

Add `--historical` to `--apply` only when the hours are an archive (they are
saved as historical records, not drafts). Drafts may go back to 1 January 2000
and an archive to 1 January 1984; a row outside that, or dated in the future, is
listed as `impossible_date` and not saved. Pass `--historical` on the dry run
too when the archive is older than 2000.

## Step 2: daily values (dry run first)

```bash
uv run --frozen --package fast-back python scripts/import_daily_values.py \
  --csv /path/to/daily-values.csv --report /path/to/daily-report.csv
```

The CSV has one row per main-hour observation in local time: `local_time`,
`rainfall_24h_mm`, `highest_temp_c`, `lowest_temp_c`, `strongest_gust_kt` and
`gust_time_local`. The 24-hour rainfall belongs only to the 08:00 local row.
Then, once the report is clean:

```bash
uv run --frozen --package fast-back python scripts/import_daily_values.py \
  --csv /path/to/daily-values.csv --report /path/to/daily-report.csv \
  --apply --actor <your-register-username>
```

`--actor` must be the same username used in step 1, because only the importer's
own drafts can be updated.

## Re-running and idempotency

- A re-run refreshes only a draft the importer made and nobody has reviewed. A
  correction is never refreshed, also when its notes still name the import.
- A value that the draft had and the sheet no longer has is removed from it. The output
  lists each one ("removed, the sheet has no value there now"), right after it saved the
  hour. Daily values stay, except the gust when the sheet has another wind indicator than
  before: a gust is kept in the unit of that indicator, so it is removed and listed.
  Load the daily values again then.
- Every other entry for that hour (typed by an observer, reviewed, waiting for
  quality control, or accepted) is left alone and listed in the report.
- A rejected or superseded hour is not live, so a re-run saves a fresh draft over it.
  Check the report before re-running for such hours.

## Verification

1. The report shows no unexplained blocked hours.
2. In the register, the month shows one live entry per hour, and each importer draft
   is waiting for another register staff member to accept it. The importer cannot
   accept its own entries.
3. Keep the report files with the sheets, outside the repository.

## Related

- `docs/api/eregister-reference.md` (Hourly sheet import; Register states): importer design, carry-over rules and the
  archive path (`scripts/mark_imported_historical.py`).
- `docs/operations/eregister-wmo-conformance.md`: the checks each entry must pass.
