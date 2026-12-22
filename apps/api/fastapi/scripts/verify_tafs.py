"""Score TAF and METAR text files, without a database (TAF verification, #4102).

For reports kept outside the platform, such as a month saved from the message
switch. The two files are plain text; a message may run over several lines and
starts with ``TAF``, ``METAR`` or ``SPECI``. A message does not state its month, so
name the month of the first one; the files must be in time order.

    uv run --frozen --package fast-back python scripts/verify_tafs.py \
        --tafs /home/<you>/private/taf-2026-11.txt \
        --metars /home/<you>/private/metar-2026-11.txt --month 2026-11

Prints a short table, and each TAF that could not be read with the reason;
``--json`` prints everything the API route returns. Keep real files outside the
repository. Method: ``docs/operations/taf-verification.md``.
"""

import argparse
import re
import sys
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.forecast_verification import taf_service
from src.forecast_verification.schemas_taf import TafCategoryScores, TafVerification
from src.forecast_verification.taf import score as taf_score
from src.iwxxm import taf as taf_reader
from src.verification_sources import IssuedTaf, ReportText

_START = re.compile(r"(?=\b(?:TAF|METAR|SPECI)\b)")
#: ``TAF AMD TGPY 051600Z``: the kind, the aerodrome, and day, hour and minute.
_HEAD = re.compile(
    r"^(TAF|METAR|SPECI)\s+(?:(?:AMD|COR|CNL)\s+)?([A-Z]{4})\s+"
    r"(?:(?:AMD|COR)\s+)?(\d{2})(\d{2})(\d{2})Z?\b"
)
#: The day of the month falling by more than this means a new month began.
_NEW_MONTH_DROP = 15


def messages(
    text: str, *, kinds: tuple[str, ...], aerodrome: str, month: date
) -> Iterator[tuple[datetime, str]]:
    """Each message of ``aerodrome`` with its full time, in the order of the file."""
    year, number, last_day = month.year, month.month, 0
    for chunk in _START.split(text.upper()):
        message = " ".join(chunk.split("=")[0].split())
        head = _HEAD.match(message)
        if head is None or head.group(1) not in kinds or head.group(2) != aerodrome:
            continue
        day, hour, minute = (int(v) for v in head.groups()[2:])
        if day < last_day - _NEW_MONTH_DROP:
            year, number = (year + 1, 1) if number == 12 else (year, number + 1)
        try:
            moment = datetime(year, number, day, hour, minute, tzinfo=UTC)
        except ValueError:
            print(f"Skipped, not a time in the month: {message[:60]}", file=sys.stderr)
            continue
        last_day = day
        yield moment, message


def unreadable(issued: list[IssuedTaf]) -> Iterator[str]:
    """Each TAF the reader refuses, with what is wrong with it."""
    for item in issued:
        try:
            taf_reader.parse(item.text, item.issued_at)
        except taf_reader.TafParseError as exc:
            yield f"Not scored, {exc}: {item.text[:60]}"


def verify(
    tafs: str,
    metars: str,
    *,
    aerodrome: str,
    month: date,
    start_hour: int | None = None,
    use_groups: bool = True,
) -> TafVerification | None:
    """The scores of two texts; ``None`` when there is no TAF to score."""
    issued = [
        IssuedTaf(at, text)
        for at, text in messages(tafs, kinds=("TAF",), aerodrome=aerodrome, month=month)
    ]
    reports = [
        ReportText(at, text)
        for at, text in messages(
            metars, kinds=("METAR", "SPECI"), aerodrome=aerodrome, month=month
        )
    ]
    if not issued:
        return None
    for problem in unreadable(issued):
        print(problem, file=sys.stderr)
    result = taf_service.score_texts(
        issued,
        reports,
        until=max((r.observed_at for r in reports), default=issued[0].issued_at)
        + timedelta(hours=1),
        start_hour=start_hour,
        use_groups=use_groups,
    )
    # As on the route: the days on which validity began, not those of issue.
    days = [
        taf.valid_from.date()
        for _, taf in taf_score.read_tafs(issued)[0]
        if taf.valid_from is not None
    ] or [item.issued_at.date() for item in issued]
    return taf_service.summarise(
        result,
        aerodrome=aerodrome,
        start=min(days),
        end=max(days),
        start_hour=start_hour,
        use_groups=use_groups,
    )


def _percent(rate: float | None) -> str:
    return "-" if rate is None else f"{rate * 100:.0f}%"


def table(found: TafVerification) -> str:
    """The scores a forecaster looks at first."""
    cover = found.coverage
    lines = [
        f"{found.aerodrome}  {found.start} to {found.end}",
        f"TAFs scored {cover.tafs_scored} (expected {cover.tafs_expected}), "
        f"unreadable {cover.tafs_unreadable}, "
        f"reports left out {cover.reports_unreadable}, "
        f"hours with a report {_percent(cover.observed_rate)}",
        "",
        f"{'hours':>7} {'ceiling':>8} {'vis':>6} {'flight':>7} {'wind':>6} "
        f"{'rain found':>11} {'rain false':>11}",
    ]
    spans = [("all", found.overall)]
    spans += [(f"{p.from_hour}-{p.to_hour}", p.score) for p in found.projections]
    for name, score in spans:
        if score.visibility.hours == 0:
            continue
        rain = next(w for w in score.weather if w.phenomenon.value == "rain")
        rates: list[TafCategoryScores] = [
            score.ceiling,
            score.visibility,
            score.flight_category,
        ]
        ceiling, visibility, flight = (_percent(r.correct_rate) for r in rates)
        lines.append(
            f"{name:>7} {ceiling:>8} {visibility:>6} {flight:>7} "
            f"{_percent(score.wind.hit_rate):>6} {_percent(rain.pod):>11} "
            f"{_percent(rain.far):>11}"
        )
    return "\n".join(lines)


def _month(value: str) -> date:
    try:
        return date.fromisoformat(f"{value}-01")
    except ValueError as exc:
        raise argparse.ArgumentTypeError("write the month as YYYY-MM") from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--tafs", type=Path, required=True)
    parser.add_argument("--metars", type=Path, required=True)
    parser.add_argument("--month", type=_month, required=True, metavar="YYYY-MM")
    parser.add_argument("--aerodrome", default="TGPY", type=str.upper)
    parser.add_argument("--start-hour", type=int, choices=taf_service.START_HOURS)
    parser.add_argument(
        "--without-groups", action="store_true", help="leave out TEMPO and PROB"
    )
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    try:
        tafs, metars = (
            path.read_text(encoding="utf-8", errors="replace")
            for path in (args.tafs, args.metars)
        )
    except OSError as exc:
        print(f"Cannot read {exc.filename}: {exc.strerror}", file=sys.stderr)
        return 2
    found = verify(
        tafs,
        metars,
        aerodrome=args.aerodrome,
        month=args.month,
        start_hour=args.start_hour,
        use_groups=not args.without_groups,
    )
    if found is None:
        print(f"No TAF for {args.aerodrome} in {args.tafs}", file=sys.stderr)
        return 2
    print(found.model_dump_json(indent=2) if args.json else table(found))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
