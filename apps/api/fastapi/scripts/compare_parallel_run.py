"""Compare the 78958 parallel run hour by hour: the Excel sheet against eRegister.

Reads two files and writes nothing to any database:

* the Excel sheet: the monthly hourly sheet (CL1) saved as CSV, the same sheet
  ``import_cl1_synop.py`` reads; hours are local standard time;
* eRegister's record: ``GET /api/v1/eregister/export?station_id=78958&format=json``
  saved to a file (accepted rows only).

    uv run --frozen --package fast-back python scripts/compare_parallel_run.py \
        --sheet /home/<you>/private/78958/january.csv \
        --export /home/<you>/private/78958/export.json \
        --report /home/<you>/private/78958/differences.csv \
        --start 2027-01-04T00:00:00Z --end 2027-01-05T00:00:00Z

Every difference is one line: hour, element, both values, reason. An hour of the
period that is in neither file is a difference. What a rule let pass (for example
weather without significance) is listed after them with the rule. Exit status 0 only when every hour of
the period is in both records and matches; 1 when there is any difference or an
unreadable sheet row; 2 when the files or the period cannot be used. Keep real sheets
and exports outside the repository, never inside it.
"""

import argparse
import csv
import json
import re
import sys
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.eregister import cl1_import, parallel_compare

PLAIN_NUMBER = re.compile(r"[+-]?\d+(\.\d+)?")
#: The longest period the export gives in one file.
MAX_PERIOD = timedelta(days=366)


def _safe(cell: str) -> str:
    """A leading apostrophe stops a spreadsheet reading the cell as a formula."""
    if cell == "-" or PLAIN_NUMBER.fullmatch(cell):
        return cell
    return "'" + cell if cell[:1] in ("=", "+", "-", "@") else cell


def _moment(value: str) -> datetime:
    moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    try:
        return moment.astimezone(UTC)
    except OverflowError as exc:
        raise ValueError(str(exc)) from exc


def _same_file(report: Path, source: Path) -> bool:
    """Also by another name: a link, or another letter case on a Windows drive."""
    if report.resolve() == source.resolve():
        return True
    return report.exists() and source.exists() and report.samefile(source)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument(
        "--sheet", required=True, type=Path, help="hourly Excel sheet (CSV)"
    )
    parser.add_argument("--export", required=True, type=Path, help="export (JSON)")
    parser.add_argument("--report", type=Path, help="write the differences as CSV")
    parser.add_argument(
        "--start", required=True, type=_moment, help="first hour, UTC (inclusive)"
    )
    parser.add_argument(
        "--end", required=True, type=_moment, help="end, UTC (exclusive)"
    )
    parser.add_argument(
        "--utc-offset-hours", type=int, default=cl1_import.UTC_OFFSET_HOURS
    )
    args = parser.parse_args(argv)
    for name, moment in (("--start", args.start), ("--end", args.end)):
        if (moment.minute, moment.second, moment.microsecond) != (0, 0, 0):
            parser.error(f"{name} must be on the hour (UTC)")
    if args.start >= args.end:
        parser.error("--end must be after --start")
    if args.end - args.start > MAX_PERIOD:
        parser.error(f"the period is longer than {MAX_PERIOD.days} days")
    if args.report and any(
        _same_file(args.report, source) for source in (args.sheet, args.export)
    ):
        parser.error("--report would overwrite one of the two records")

    try:
        old_dup: list[datetime] = []
        new_dup: list[datetime] = []
        off_hour: list[datetime] = []
        old, unreadable = parallel_compare.old_hours(
            args.sheet.read_text(encoding="utf-8"), args.utc_offset_hours, old_dup
        )
        rows = json.loads(args.export.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            print("The export must be the JSON list from /eregister/export.")
            return 2
        if not all(isinstance(item, dict) for item in rows):
            print("Every item in the export must be an object (a register row).")
            return 2
        new = parallel_compare.new_hours(rows, new_dup, off_hour=off_hour)
    except OSError as exc:
        # The name only: a full path holds a user name, and this output is shared.
        print(
            f"Cannot read {Path(str(exc.filename or 'the files')).name}: {exc.strerror}"
        )
        return 2
    except (ValueError, OverflowError, RecursionError, csv.Error) as exc:
        print(f"Cannot read the files: {exc}")
        return 2
    result = parallel_compare.compare(
        old,
        new,
        start=args.start,
        end=args.end,
        old_duplicates=old_dup,
        new_duplicates=new_dup,
        off_hour=off_hour,
    )
    print(
        f"Hours in both records: {result.hours_compared} of {result.hours_expected}; "
        f"identical: {result.hours_matching}; "
        f"differences: {len(result.differences)}; sheet rows unreadable: {len(unreadable)}; "
        f"period: {args.start:%Y-%m-%dT%H:%MZ} to {args.end:%Y-%m-%dT%H:%MZ}"
    )
    for item in unreadable:
        print(f"  cannot be read: {item}")
    for diff in result.differences:
        hour, element, before, after, reason = diff.as_row()
        print(f"  {hour} {element}: excel={before!r} eregister={after!r} ({reason})")
    # Never silent: what a rule let pass is named, with the values it was about.
    allowed = Counter(
        (diff.reason, diff.element, diff.old, diff.eregister)
        if diff.reason != parallel_compare.PASSED_TOLERANCE
        else (diff.reason, diff.element, "", "")
        for diff in result.passed
    )
    for (rule, element, before, after), count in sorted(allowed.items()):
        values = f": excel={before!r} eregister={after!r}" if before or after else ""
        print(f"  {element}{values} ({rule}); hours: {count}")
    if args.report:
        try:
            with args.report.open(
                "w", newline="", encoding="utf-8", errors="backslashreplace"
            ) as handle:
                writer = csv.writer(handle)
                writer.writerow(parallel_compare.REPORT_HEADER)
                writer.writerows(
                    [_safe(cell) for cell in d.as_row()]
                    for d in (*result.differences, *result.passed)
                )
        except OSError as exc:
            print(f"Cannot write {args.report.name}: {exc.strerror}")
            return 2
    return 1 if result.differences or unreadable else 0


if __name__ == "__main__":
    sys.exit(main())
