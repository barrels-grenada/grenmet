"""Routine TAF schedule (#4101): 24 h validity starting at 00, 06, 12 or 18Z.

How long before that it goes out is a setting of the organisation (``TafIssueTime``):
two hours (22, 04, 10 and 16Z), one hour, or anything between the two. The rules
apply to a new TAF; an AMD keeps the validity end of the TAF it amends.
"""

import enum
from datetime import UTC, datetime, timedelta

from src.exceptions import AppValidationError

VALIDITY = timedelta(hours=24)
START_HOURS = (0, 6, 12, 18)


class TafIssueTime(enum.StrEnum):
    """When a routine TAF goes out, by the procedures of the organisation.

    ``UNDECIDED`` is the default: nothing was chosen, so both times are accepted.
    """

    UNDECIDED = "undecided"
    TWO_HOURS = "two_hours"
    ONE_HOUR = "one_hour"


_HOUR = timedelta(hours=1)
#: How long before the validity a TAF may first go out, and by when it should have.
_LEADS = {
    TafIssueTime.UNDECIDED: (2 * _HOUR, _HOUR),
    TafIssueTime.TWO_HOURS: (2 * _HOUR, 2 * _HOUR),
    TafIssueTime.ONE_HOUR: (_HOUR, _HOUR),
}
_RULES = {
    TafIssueTime.UNDECIDED: "issue times of the Met Office",
    TafIssueTime.TWO_HOURS: "issue times of the Met Office",
    TafIssueTime.ONE_HOUR: "issue times of the Met Office",
}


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


def issue_from(valid_from: datetime, issue_time: TafIssueTime) -> datetime:
    """The first minute at which a routine TAF may be issued."""
    return valid_from - _LEADS[issue_time][0]


def require_issue_time(
    valid_from: datetime, now: datetime, issue_time: TafIssueTime
) -> None:
    """Refuse a routine TAF that would be issued too early. A late one still goes out."""
    opens = issue_from(valid_from, issue_time)
    if now < opens:
        raise AppValidationError(
            f"This TAF can be issued from {opens:%H:%MZ} on {opens:%d}, not earlier: "
            f"its validity begins at {valid_from:%H:%MZ} ({_RULES[issue_time]})."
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


def next_window(now: datetime, issue_time: TafIssueTime) -> dict[str, datetime]:
    """The next routine TAF still to be issued: its validity and issue times.

    It is the first window whose last issue time is not before ``now``. A time without a zone is UTC, wherever the computer stands.
    """
    now = now.astimezone(UTC) if now.tzinfo else now.replace(tzinfo=UTC)
    due = _LEADS[issue_time][1]
    day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in range(3):
        for hour in START_HOURS:
            start = day + timedelta(days=offset, hours=hour)
            if start - due >= now:
                return {
                    "issue_from": issue_from(start, issue_time),
                    "issue_at": start - due,
                    "valid_from": start,
                    "valid_to": start + VALIDITY,
                }
    raise AssertionError("unreachable")  # pragma: no cover
