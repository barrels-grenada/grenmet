"""Whether an observation date is possible. Pure: the caller passes the current time.

``rules.check_observation_time`` compares the keyed day and hour with the date; this
checks the date itself. Used wherever a reading enters the register (``entries.create``
and ``entries.correct``) and in the previews before a save.
"""

from datetime import UTC, datetime, timedelta
from typing import Final

from .schemas import SynopValidationIssue

CODE: Final = "impossible_date"
#: A report is keyed just before its hour. The form dates an hour typed up to 12 hours
#: early (``eregister-time.ts``); the register takes it from one hour before it.
AHEAD: Final = timedelta(hours=1)
LONG_PAST: Final = "long_past"
#: From here on an entry gets a note. A day typed one too low is 23 to 24 hours back;
#: the hours of a shift that are keyed late from paper are less.
LONG_AGO: Final = timedelta(hours=20)
#: An entry or a draft import. The register's own day views start here too
#: (``missing_hours.EARLIEST_DAY``, ``qms.EARLIEST_DAY``).
EARLIEST_ENTRY: Final = datetime(2000, 1, 1, tzinfo=UTC)
#: An archive load (``historical``). The airport where 78958 stands opened in October
#: 1984; the station's first day of record is not confirmed, so the whole year passes.
EARLIEST_ARCHIVE: Final = datetime(1984, 1, 1, tzinfo=UTC)
#: The first hour of the daily register (owner, 30 December 2026). A person enters an
#: older one through the old hours, where a second person approves it.
DAILY_FROM: Final = datetime(2027, 1, 1, tzinfo=UTC)
#: From this age on an hour can be an old hour (``old_hours``). A younger one from before
#: ``DAILY_FROM`` still goes in the daily register, or it could go nowhere.
OLD_AFTER: Final = timedelta(days=7)
#: For the form and for a sheet, where the year is typed.
CHECK_DATE: Final = (
    "Check the year, month, day and hour. The entry form takes the month and year from "
    "this computer's clock."
)
#: "If the register allows it": not an archive record, nor one whose WIS2 file is
#: queued or sent (``transitions``).
ENTER_AGAIN: Final = (
    "A correction cannot change the date. Enter the reading again with the right date, "
    "then reject this one if the register allows it. An accepted reading must be "
    "reopened first."
)


def _utc_text(moment: datetime) -> str:
    try:
        utc = moment.astimezone(UTC)
    except OverflowError:  # the first or last hours a date can hold
        return moment.isoformat()
    # Not strftime for the year: it does not pad years before 1000 on every platform.
    return f"{utc.year:04d}-{utc:%m-%d %H:%M} UTC"


def long_past(observed_at: datetime, *, now: datetime) -> list[SynopValidationIssue]:
    """A note when an entry is for an hour long past, perhaps by a mistyped day.

    The form takes the month from its clock, so a day keyed too early lands a month
    back, where the hour is often empty and nothing else would ask. A note and no
    refusal: missed hours are keyed late from paper.
    """
    if observed_at.tzinfo is None:
        observed_at = observed_at.replace(tzinfo=UTC)
    if (days := _days_late(observed_at, now)) is None:
        return []
    return [
        _late(
            f"This hour is {days} ago: {_utc_text(observed_at)}. If you are not entering "
            "a missed hour, check the day and the hour."
        )
    ]


def before_daily(observed_at: datetime, *, now: datetime) -> list[SynopValidationIssue]:
    """An error for a new hour that only two people may add (``old_hours``)."""
    if observed_at >= DAILY_FROM or observed_at > now - OLD_AFTER:
        return []
    return [
        SynopValidationIssue(
            field="day",
            code="needs_second_person",
            message=(
                f"The daily register starts on {DAILY_FROM:%-d %B %Y}. Enter the hour "
                f"{_utc_text(observed_at)} under Old observations, where a second "
                "person approves it."
            ),
            severity="error",
        )
    ]


def entered_late(
    observed_at: datetime, entered: datetime
) -> list[SynopValidationIssue]:
    """The same note for the reviewer of a saved entry, by the time it was entered."""
    if (days := _days_late(observed_at, entered)) is None:
        return []
    return [
        _late(
            f"Entered {days} after its hour, {_utc_text(observed_at)}. If it is not a "
            "missed hour, the day or the hour can be wrong."
        )
    ]


def _days_late(observed_at: datetime, entered: datetime) -> str | None:
    late = entered - observed_at
    if late < LONG_AGO:
        return None
    days = round(late / timedelta(days=1))
    return f"{days} day{'' if days == 1 else 's'}"


def _late(message: str) -> SynopValidationIssue:
    return SynopValidationIssue(
        field="day", code=LONG_PAST, message=message, severity="warning"
    )


def check(
    observed_at: datetime,
    *,
    now: datetime,
    archive: bool = False,
    advice: str = CHECK_DATE,
) -> list[SynopValidationIssue]:
    """One error when the date is too far ahead, or before the register's records."""
    if observed_at.tzinfo is None:  # the validate route takes a time without a zone
        observed_at = observed_at.replace(tzinfo=UTC)
    earliest = EARLIEST_ARCHIVE if archive else EARLIEST_ENTRY
    if observed_at > now + AHEAD:
        problem = (
            "is in the future. It can be saved from "
            f"{_utc_text(observed_at - AHEAD)}, if it is the right one"
        )
    elif observed_at < earliest:
        problem = f"is before {earliest.year}, when these records start"
    else:
        return []
    return [
        SynopValidationIssue(
            field="day",
            code=CODE,
            message=f"The observation date {_utc_text(observed_at)} {problem}. {advice}",
            severity="error",
        )
    ]
