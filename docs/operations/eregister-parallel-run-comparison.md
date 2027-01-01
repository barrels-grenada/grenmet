# Comparing the 78958 parallel run with the Excel sheet, hour by hour

**Status:** Active runbook (for the run from 1 January 2027, 00 UTC)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-26
**Issue:** #4227 (plan: `eregister-78958-cutover.md`, section 3 step 5)

Station 78958 has three records during the run: the paper register, the Excel sheet (the
eRegister in Excel, a workbook per month, also called the CL1 sheet) and the new eRegister in
GMS Admin. This page compares **eRegister with the Excel sheet**, because that one can be saved
as a file. **The paper register settles a difference**: it says which of the two is right.

The platform runtime does this once for every UTC day, when the sheet for that day is complete and a
GMS lead has handed it over, and the reviewer explains the differences. It may be some days later if
the sheet is filled in from paper, but all 17 days are compared before the decision on 18 January.
The files are handed over privately, never through an issue or a pull request.
The script reads two files, writes to no database and lists every difference as one
line: hour, element, both values and the reason.

## Steps

1. The GMS lead opens the month's workbook at the hourly sheet, once the 19:00 hour in Grenada
   is in it, and uses File, Save a Copy, "CSV UTF-8 (Comma delimited)". Save a **copy**: "Save
   As" turns the open workbook itself into a CSV. This should take about two minutes a day (an
   estimate, not timed yet). The CSV is better than a copy of the whole workbook, because it holds only
   the hourly sheet. If it is the workbook, the platform runtime saves the CSV and deletes its copy of
   the workbook at once. Keep the CSV outside the repository (for example
   `/home/<you>/private/78958/`), in a folder that only you can open; never keep station sheets or
   exports inside the repo, and never commit a real sheet. See "The copies" below.
   A cell is compared as Excel shows it. A 10.4 that is shown as 10 is compared as 10.
   *Once, for the platform runtime, with the first real sheet before 30 December:* look whether the
   columns with typed values hide decimals. If they do, the format is changed one time in the
   template, not every day. Look too whether anything stands to the right of the last column
   (AK, group 909): such a file is refused, and the output names the row and the column.
2. Save eRegister's accepted hours of the same days: sign in as a user who may export
   and open `/api/v1/eregister/export?station_id=78958&format=json&start=...&end=...`
   (dates in UTC, at most 366 days), then save the answer as a `.json` file.
3. For **1 January 2027 UTC**, save both monthly sheets and the single 24-hour export.
   Run both commands from `apps/api/fastapi` on the host. Keep the two reports separate.

```bash
folder="$HOME/private/78958"
uv run --frozen --package fast-back python scripts/compare_parallel_run.py \
  --sheet "$folder/december.csv" --export "$folder/export.json" \
  --report "$folder/differences-jan01-december.csv" \
  --start 2027-01-01T00:00:00Z --end 2027-01-01T04:00:00Z
uv run --frozen --package fast-back python scripts/compare_parallel_run.py \
  --sheet "$folder/january.csv" --export "$folder/export.json" \
  --report "$folder/differences-jan01-january.csv" \
  --start 2027-01-01T04:00:00Z --end 2027-01-02T00:00:00Z
```

`--start` (inclusive) and `--end` (exclusive) are required: UTC, on the hour, at most 366
days apart. They limit both records, so the whole month's sheet can be checked against one
day's export: hours that are still empty, zero or show an Excel error in a calculated column do
no harm. Every hour between them must be in the records: an hour that is in neither is
listed too. Run a day only after it has ended, or the hours still to come are listed as well.

The sheet's hours are local standard time (UTC-4); `--utc-offset-hours` changes that. A UTC
day is therefore the sheet's hours 20 to 23 of the day before and 0 to 19 of the day itself:
2 January UTC starts at 20:00 on 1 January in Grenada.

**1 January, the first day of the run, needs two workbooks.** Its first four hours are 20:00 to 23:00 on
31 December in Grenada, so they are in the December workbook. Save both months as CSV and run the
script twice with the same export, with a different `--report` file each time:

| Sheet | `--start` | `--end` | A pass reads |
| --- | --- | --- | --- |
| December | `2027-01-01T00:00:00Z` | `2027-01-01T04:00:00Z` | 4 of 4 |
| January | `2027-01-01T04:00:00Z` | `2027-01-02T00:00:00Z` | 20 of 20 |

With the January sheet alone the day fails with four hours "not recorded in the Excel sheet".

## The copies

- **Remarks.** The hourly sheet has a free text column for remarks, which could hold a name. The
  comparison does not use it. The platform runtime clears that text in the CSV as soon as it has it, and
  keeps the column. The GMS lead need not do this: saving a CSV again in Excel can change its values.
- **Deletion.** After the final go or stop (not an extension), the platform runtime, the reviewer and
  the GMS lead each delete their own CSV copies, exports and differences files, also from the message
  they were sent in. The sheet of the test before the run is deleted after the test, also the hours
  loaded into the local test register.
- **What stays.** Nobody deletes the workbook or anything in eRegister. The explanations stay in the
  private log.

## Reading the result

The first line counts the hours that are in both records out of the hours in the period (24
for a day), identical hours and differences. The exit status is 0 only when every hour of the
period is in both records and matches, 1 when any hour differs or is missing or a sheet row
cannot be read, and 2 when a file or the period cannot be used, a sheet row is short or the
export holds another station (export `station_id=78958` only). Each JSON row needs
`station_id`, `kind`, `state` and an `observed_at` with a UTC offset, such as
`2027-01-01T00:00:00Z` or `2026-12-31T20:00:00-04:00`. If a field is missing or
blank, save a fresh JSON export from eRegister.

A sheet row without a date that can be read (a totals row, for example) is listed as "sheet row
N" and fails every day of that month, because nobody can tell which hour it is. Delete such a
row in the CSV copy, never in the workbook, and run again.

A sheet cell that cannot be read shows as `(cannot be read)` and is always listed, also a cloud
height that no cloud can have, and a typed value with a fraction (a wind speed of 10.4): it is
never rounded to the value in eRegister. An element that is empty in both records is not listed. What the
sheet holds is compared even where it is incomplete: weather beside any weather indicator, and
the type or height of a cloud layer without an amount. Weather typed as 0 counts as nothing
recorded, unless the indicator says that weather is in the report. A sheet without a weather
indicator is not a difference by itself. An eRegister row that is not accepted does not count.

Weather without significance (ww 00 to 03, W 0 to 2, for example past weather 22) is left out
of a report when the indicator is 2, 3, 5 or 6 (WMO-No. 306, 12.2.6.2), and eRegister does not
accept it there. So it is not a difference when only the sheet shows it, eRegister's indicator
is one of those, the sheet's own indicator is one of those, 0 or empty, and no other weather
code of that hour is significant.
Weather of significance that only one record shows is always a difference: correct the record
that is wrong.

What a rule let pass is never hidden. It is printed after the differences with the rule and how
often, and each one is a line with both values in the report, with a reason that starts with
`not counted`: weather without significance, no weather indicator in the Excel sheet, or a
calculated value within the tolerance. It does not change the exit status. Read these lines
too, and raise one that looks wrong with the GMS lead. Reasons for a difference:

| Reason | Meaning |
| --- | --- |
| `recorded in the Excel sheet, not accepted in eRegister` | The hour is missing in eRegister, or is not accepted yet (drafts, awaiting, rejected rows are not in the export). Cross-check `missing-hours`. |
| `accepted in eRegister, not recorded in the Excel sheet` | The Excel sheet has no row for this hour, or the row is all zeros (hour not observed). |
| `not recorded in the Excel sheet, not accepted in eRegister` | Neither record holds this hour: the observation was missed, or both files leave it out. Check `missing-hours` and the paper register the same day. |
| `values differ` | Both recorded the element and the values differ. Coded elements match exactly (leading zeros ignored); dew point (0.3 degrees) and humidity (3 percent) are calculated by each system and allowed the importer's tolerance. |
| `more than one record for this hour (first one used)` | Two sheet rows or two accepted eRegister rows share one UTC hour; fix the source. |
| `accepted in eRegister at a time that is not on the hour` | An accepted row between two hours, with its time. It is not used for the hour: reopen and reject it, then enter the hour itself. |
| `the Excel sheet has no value` / `eRegister has no value` | One side left the element empty. |

Compared: wind indicator, direction and speed, visibility, total cloud, dry and wet bulb,
dew point, humidity, sea level pressure, the weather indicator, present and past weather,
cloud types, the four cloud layers and the 909 group. The sheet has no rainfall, gust, extremes, pressure tendency or
station pressure, so those are not compared.

Log each difference with its explanation (plan, section 4.1): a data-entry difference
is training; one that points to an eRegister fault blocks the go decision (section 4.2). If the
paper register shows that the report which went out was wrong, tell the GMS lead at once: a corrected
report is sent the way it is done today (runbook, top of the page).
