"""Compare the 78958 parallel run hour by hour: old hourly sheet against eRegister.

Reads two files and writes nothing to any database:

* the old system's record: the monthly hourly sheet (CL1) saved as CSV, the same sheet
  ``import_cl1_synop.py`` reads; hours are local standard time;
* eRegister's record: ``GET /api/v1/eregister/export?station_id=78958&format=json``
  saved to a file (accepted rows only).

    uv run --frozen --package fast-back python scripts/compare_parallel_run.py \
        --old /home/<you>/private/78958/january.csv \
        --export /home/<you>/private/78958/export.json \
        --report /home/<you>/private/78958/differences.csv \
        --start 2027-01-04T00:00:00Z --end 2027-01-05T00:00:00Z

Every difference is one line: hour, element, both values, reason. An hour of the
period that is in neither file is a difference. Exit status 0 only when every hour of
the period is in both records and matches; 1 when there is any difference or an
unreadable old row; 2 when the files or the period cannot be used, or nothing was
compared. Keep real sheets and exports outside the repository, never inside it.
"""

import argparse
import csv
import json
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.eregister import cl1_import, parallel_compare

PLAIN_NUMBER = re.compile(r"[+-]?\d+(\.\d+)?")


def _safe(cell: str) -> str:
    """A leading apostrophe stops a spreadsheet reading the cell as a formula."""
    if cell == "-" or PLAIN_NUMBER.fullmatch(cell):
        return cell
    return "'" + cell if cell[:1] in ("=", "+", "-", "@") else cell


def _moment(value: str) -> datetime:
    moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--old", required=True, type=Path, help="hourly sheet (CSV)")
    parser.add_argument("--export", required=True, type=Path, help="export (JSON)")
    parser.add_argument("--report", type=Path, help="write the differences as CSV")
    parser.add_argument("--start", type=_moment, help="first hour, UTC (inclusive)")
    parser.add_argument("--end", type=_moment, help="end, UTC (exclusive)")
    parser.add_argument(
        "--utc-offset-hours", type=int, default=cl1_import.UTC_OFFSET_HOURS
    )
    args = parser.parse_args(argv)
    for name, moment in (("--start", args.start), ("--end", args.end)):
        if moment and (moment.minute, moment.second, moment.microsecond) != (0, 0, 0):
            parser.error(f"{name} must be on the hour")
    if args.start and args.end and args.start >= args.end:
        parser.error("--end must be after --start")

    try:
        old_dup: list[datetime] = []
        new_dup: list[datetime] = []
        old, unreadable = parallel_compare.old_hours(
            args.old.read_text(encoding="utf-8"), args.utc_offset_hours, old_dup
        )
        rows = json.loads(args.export.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            print("The export must be the JSON list from /eregister/export.")
            return 2
        if not all(isinstance(item, dict) for item in rows):
            print("Every item in the export must be an object (a register row).")
            return 2
        new = parallel_compare.new_hours(rows, new_dup)
    except (OSError, ValueError) as exc:
        print(f"Cannot read the files: {exc}")
        return 2
    result = parallel_compare.compare(
        old,
        new,
        start=args.start,
        end=args.end,
        old_duplicates=old_dup,
        new_duplicates=new_dup,
    )
    print(
        f"Hours compared: {result.hours_compared} of {result.hours_expected}; "
        f"identical: {result.hours_matching}; "
        f"differences: {len(result.differences)}; old rows unreadable: {len(unreadable)}"
    )
    if args.start is None or args.end is None:
        print(
            "Give --start and --end to check a whole day: without them, hours missing "
            "from both records before the first or after the last one are not seen."
        )
    for item in unreadable:
        print(f"  old record cannot be read: {item}")
    for diff in result.differences:
        hour, element, before, after, reason = diff.as_row()
        print(f"  {hour} {element}: old={before!r} eregister={after!r} ({reason})")
    if args.report:
        with args.report.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(parallel_compare.REPORT_HEADER)
            writer.writerows(
                [_safe(cell) for cell in d.as_row()] for d in result.differences
            )
    if result.differences or unreadable:
        return 1
    if not result.hours_compared:
        print("Nothing was compared: neither record holds an hour of the period.")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
