"""Score TAF and METAR text files, without a database (TAF verification, #4102).

For reports kept outside the platform, such as a month saved from the message
switch. The two files are plain text; a message may run over several lines and
starts with ``TAF``, ``METAR`` or ``SPECI``. A message does not state its month, so
name the month of the first one; the files must be in time order.

    uv run --frozen --package fast-back python scripts/verify_tafs.py \
        --tafs /home/<you>/private/taf-2026-11.txt \
        --metars /home/<you>/private/metar-2026-11.txt --month 2026-11

Prints the scores, what the coding rules say about the TAFs, and each TAF that could
not be read with the reason;
``--json`` prints everything the API route returns. Keep real files outside the
repository. Method: ``docs/operations/taf-verification.md``.
"""

import argparse
import re
import sys
from collections import Counter
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.forecast_verification import taf_service
from src.forecast_verification.schemas_taf import TafCategoryScores, TafVerification
from src.forecast_verification.taf import score as taf_score
from src.iwxxm import taf as taf_reader
from src.iwxxm.aviation_rules import validate_aviation
from src.verification_sources import IssuedTaf, ReportText, correction_number

_START = re.compile(r"(?=\b(?:TAF|METAR|SPECI)\b)", re.IGNORECASE)
#: What stands between the last group and the next message.
_ENDS = re.compile(r"[\s=]*")
#: ``TAF AMD TGPY 051600Z``: the kind, the aerodrome, and day, hour and minute.
_HEAD = re.compile(
    r"^(TAF|METAR|SPECI)\s+(?:(?:AMD|COR|CNL|CC[A-Z])\s+){0,2}([A-Z]{4})\s+"
    r"(?:(?:AMD|COR|CC[A-Z])\s+)?(\d{2})(\d{2})(\d{2})Z?\b"
)
#: The day of the month falling by more than this means a new month began.
_NEW_MONTH_DROP = 15


def _tell(problem: str) -> None:
    """Print to stderr. Part of it comes from a file, which could hold characters that
    steer a terminal."""
    shown = "".join(c if c.isprintable() else "?" for c in problem)
    print(shown, file=sys.stderr)


class Message(NamedTuple):
    at: datetime
    #: For the scores: in capitals and without the end sign.
    text: str
    #: For the coding check: the letters and the end sign of the file.
    written: str


def messages(
    text: str, *, kinds: tuple[str, ...], aerodrome: str, month: date
) -> Iterator[Message]:
    """Each message of ``aerodrome`` with its full time, in the order of the file."""
    year, number, last_day = month.year, month.month, 0
    for chunk in _START.split(text):
        body = chunk.split("=")[0]
        ends = _ENDS.match(chunk, len(body))
        written = " ".join(body.split())
        message = written.upper()
        head = _HEAD.match(message)
        if head is None:
            # A damaged header would otherwise vanish without a word.
            if message.split(" ")[0] in kinds and aerodrome in message.split()[:4]:
                _tell(f"Skipped, header not readable: {message[:60]}")
            continue
        if head.group(1) not in kinds or head.group(2) != aerodrome:
            continue
        day, hour, minute = (int(v) for v in head.groups()[2:])
        if day < last_day - _NEW_MONTH_DROP:
            year, number = (year + 1, 1) if number == 12 else (year, number + 1)
        try:
            moment = datetime(year, number, day, hour, minute, tzinfo=UTC)
        except ValueError:
            _tell(f"Skipped, not a time in the month: {message[:60]}")
            continue
        last_day = day
        signs = ends.group().count("=") if ends else 0
        yield Message(moment, message, written + "=" * signs)


def unreadable(issued: list[IssuedTaf]) -> Iterator[str]:
    """Each TAF the reader refuses, with what is wrong with it."""
    for item in issued:
        try:
            taf_reader.parse(item.text, item.issued_at, any_weather=True)
        except taf_reader.TafParseError as exc:
            yield f"Not scored, {exc}: {item.text[:60]}"


def coding(tafs: list[Message], aerodrome: str) -> Counter[tuple[str, str]]:
    """How many TAFs each coding finding is in, by severity and code."""
    found: Counter[tuple[str, str]] = Counter()
    for item in tafs:
        issues = validate_aviation("TAF", aerodrome, item.written, issued_at=item.at)
        found.update({(issue.severity, issue.code) for issue in issues})
    return found


def taf_messages(text: str, *, aerodrome: str, month: date) -> list[Message]:
    return list(messages(text, kinds=("TAF",), aerodrome=aerodrome, month=month))


def verify(
    tafs: list[Message],
    metars: str,
    *,
    aerodrome: str,
    month: date,
    start_hour: int | None = None,
    use_groups: bool = True,
) -> TafVerification | None:
    """The scores of TAFs against a text of reports; ``None`` without a TAF."""
    reports = [
        # A file does not say when a correction was sent; a first report is sent at
        # its own time.
        ReportText(at, text, None if correction_number(text) else at)
        for at, text, _ in messages(
            metars, kinds=("METAR", "SPECI"), aerodrome=aerodrome, month=month
        )
    ]
    # Whatever the order of the file: a correction counts after what it corrects.
    reports.sort(key=lambda r: (r.observed_at, correction_number(r.text)))
    if not tafs:
        return None
    issued = [IssuedTaf(item.at, item.text) for item in tafs]
    for problem in unreadable(issued):
        _tell(problem)
    result = taf_service.score_texts(
        issued,
        reports,
        # Not the last report: hours of a TAF after it are hours without a report.
        until=datetime.now(UTC),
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


def _tenths(rate: float | None) -> str:
    return "-" if rate is None else f"{rate * 100:.1f}%"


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
        f"{'rain found':>11} {'rain false':>11} {'mod. found':>11} {'mod. false':>11}",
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
            f"{_percent(rain.far):>11} {_percent(score.moderate_rain.pod):>11} "
            f"{_percent(score.moderate_rain.far):>11}"
        )
    lines += ["", f"{'ICAO accuracy':<16} {'hours':>7} {'in range':>9} {'asked':>6}"]
    lines += [
        f"{row.element.value.replace('_', ' '):<16} {row.hours:>7.0f} "
        f"{_tenths(row.within_rate):>9} {_percent(row.minimum_rate):>6}"
        for row in found.icao_accuracy
    ]
    lines += ["", f"{'Right category':<16} {'TAF':>7} {'last report':>12}"]
    lines += [
        f"{row.element.replace('_', ' '):<16} {_tenths(row.taf_rate):>7} "
        f"{_tenths(row.persistence_rate):>12}"
        for row in found.skill
    ]
    return "\n".join(lines)


def coding_table(found: Counter[tuple[str, str]], tafs: int) -> str:
    lines = [f"Coding findings in {tafs} TAFs, by the number of TAFs"]
    lines += [
        f"{count:>7} {severity}: {code.replace('_', ' ')}"
        for (severity, code), count in found.most_common()
    ]
    return "\n".join(lines if found else [f"No coding findings in {tafs} TAFs"])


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
    issued = taf_messages(tafs, aerodrome=args.aerodrome, month=args.month)
    found = verify(
        issued,
        metars,
        aerodrome=args.aerodrome,
        month=args.month,
        start_hour=args.start_hour,
        use_groups=not args.without_groups,
    )
    if found is None:
        print(f"No TAF for {args.aerodrome} in {args.tafs}", file=sys.stderr)
        return 2
    if args.json:
        print(found.model_dump_json(indent=2))
        return 0
    print(
        table(found),
        coding_table(coding(issued, args.aerodrome), len(issued)),
        sep="\n\n",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
