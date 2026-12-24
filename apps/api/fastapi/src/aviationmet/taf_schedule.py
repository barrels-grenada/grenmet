"""Routine TAF schedule (#4101): 24 h validity starting at 00, 06, 12 or 18Z.

GMS issues a routine TAF two hours before its validity starts, so the issue
times are 22, 04, 10 and 16Z (owner, 16 Dec). The rule applies to a new TAF;
an AMD keeps the validity end of the TAF it amends.
"""

from datetime import UTC, datetime, timedelta

from src.exceptions import AppValidationError

VALIDITY = timedelta(hours=24)
START_HOURS = (0, 6, 12, 18)
ISSUE_LEAD = timedelta(hours=2)
#: Nor is it issued before that time.
EARLIEST_ISSUE = ISSUE_LEAD
ISSUE_RULE = "issue times of the Met Office"


def require_routine_validity(valid_from: datetime, valid_to: datetime) -> None:
    """Refuse a new TAF whose period is not a routine one."""
    if (
        valid_from.hour not in START_HOURS
        or valid_from.minute
        or valid_from.second
        or valid_from.microsecond
    ):
        raise AppValidationError(
            "A TAF is valid from 00, 06, 12 or 18Z exactly "
            f"(this one starts at {valid_from:%H:%MZ})"
        )
    if valid_to - valid_from != VALIDITY:
        hours = (valid_to - valid_from).total_seconds() / 3600
        raise AppValidationError(
            f"A TAF is valid for 24 hours (this one covers {hours:g})"
        )


def issue_from(valid_from: datetime) -> datetime:
    """The first minute at which a routine TAF may be issued."""
    return valid_from - EARLIEST_ISSUE


def require_issue_time(valid_from: datetime, now: datetime) -> None:
    """Refuse a routine TAF that would be issued too early. A late one still goes out."""
    opens = issue_from(valid_from)
    if now < opens:
        raise AppValidationError(
            f"This TAF can be issued from {opens:%H:%MZ} on {opens:%d}, not earlier: "
            f"its validity begins at {valid_from:%H:%MZ} ({ISSUE_RULE})."
        )


def require_amendment_validity(
    valid_from: datetime,
    valid_to: datetime,
    *,
    original_from: datetime,
    original_to: datetime,
) -> None:
    """An AMD keeps the end of the original validity and never starts before it."""
    if valid_to != original_to:
        raise AppValidationError(
            "An amendment keeps the validity end of the TAF it amends "
            f"({original_to:%d %H:%MZ})"
        )
    if valid_from < original_from:
        raise AppValidationError("An amendment cannot start before the TAF it amends")


def next_window(now: datetime) -> dict[str, datetime]:
    """The next routine TAF still to be issued: its validity and issue time.

    It is the first window whose issue time (two hours before the start) is not
    before ``now``. A time without a zone is UTC, wherever the computer stands.
    """
    now = now.astimezone(UTC) if now.tzinfo else now.replace(tzinfo=UTC)
    day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in range(3):
        for hour in START_HOURS:
            start = day + timedelta(days=offset, hours=hour)
            if start - ISSUE_LEAD >= now:
                return {
                    "issue_at": start - ISSUE_LEAD,
                    "valid_from": start,
                    "valid_to": start + VALIDITY,
                }
    raise AssertionError("unreachable")  # pragma: no cover
