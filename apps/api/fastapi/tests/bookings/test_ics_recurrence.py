"""Bookings: the recurrence subset used to expand external calendar series (pure).

The reader's end-to-end behaviour is in test_external_calendar_ics.py. These tests
pin the rule parser and the expansion arithmetic directly.
"""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from src.bookings import ics_recurrence
from tests.naive_time import naive_utc

GRENADA = ZoneInfo("America/Grenada")
WINDOW_START = naive_utc(2026, 12, 1)
WINDOW_END = naive_utc(2027, 6, 1)


def _expand(
    start: datetime,
    rule: str | None,
    *,
    window_start: datetime = WINDOW_START,
    window_end: datetime = WINDOW_END,
    budget: int = 100,
    exdate_days: set | None = None,
) -> ics_recurrence.Expansion:
    """A local (Grenada) DTSTART, one hour long, read as naive UTC."""
    first_utc = ics_recurrence.local_to_utc(start.date(), start.time(), GRENADA)
    return ics_recurrence.expand(
        start=start,
        zone=GRENADA,
        first_utc=first_utc,
        rule=rule,
        rdates=[],
        exdates=set(),
        exdate_days=exdate_days or set(),
        length=ics_recurrence.Length(clock=timedelta(hours=1)),
        window_start=window_start,
        window_end=window_end,
        budget=budget,
    )


def test_a_plain_weekday_list_is_parsed() -> None:
    rule = ics_recurrence.parse_rule("FREQ=WEEKLY;BYDAY=MO,WE;WKST=SU", GRENADA)
    assert rule is not None
    assert rule.freq == "WEEKLY"
    assert rule.weekdays == frozenset({0, 2})
    assert rule.week_start == 6


def test_unsupported_or_malformed_rules_are_refused() -> None:
    refused = [
        "FREQ=HOURLY",
        "FREQ=WEEKLY;BYDAY=1MO",
        "FREQ=YEARLY;BYDAY=MO",
        "FREQ=WEEKLY;BYMONTHDAY=5",
        "FREQ=WEEKLY;BYSETPOS=1",
        "FREQ=DAILY;INTERVAL=0",
        "FREQ=DAILY;COUNT=0",
        "FREQ=DAILY;FREQ=WEEKLY",
        "FREQ=DAILY;UNTIL=not-a-date",
        "FREQ=WEEKLY;WKST=XX",
        "DAILY",
    ]
    for value in refused:
        assert ics_recurrence.parse_rule(value, GRENADA) is None, value


def test_until_date_ends_at_the_end_of_that_local_day() -> None:
    rule = ics_recurrence.parse_rule("FREQ=DAILY;UNTIL=20261207", GRENADA)
    assert rule is not None
    # 23:59:59 on 7 Dec in Grenada (UTC-4) is 03:59:59 UTC on 8 Dec.
    assert rule.until == naive_utc(2026, 12, 8, 3, 59, 59)


def test_monthly_by_day_expands_every_matching_weekday() -> None:
    # Mondays from 7 Dec 2026, four in all: the first, then three more.
    result = _expand(
        naive_utc(2026, 12, 7, 13),
        "FREQ=MONTHLY;BYDAY=MO;COUNT=4",
    )
    assert result.complete
    assert result.starts == [
        naive_utc(2026, 12, 7, 17),
        naive_utc(2026, 12, 14, 17),
        naive_utc(2026, 12, 21, 17),
        naive_utc(2026, 12, 28, 17),
    ]


def test_yearly_on_29_february_skips_years_without_it() -> None:
    result = _expand(
        naive_utc(2028, 2, 29, 13),
        "FREQ=YEARLY",
        window_start=naive_utc(2029, 1, 1),
        window_end=naive_utc(2033, 1, 1),
    )
    assert result.complete
    assert result.starts == [naive_utc(2032, 2, 29, 17)]


def test_an_exhausted_budget_leaves_the_series_incomplete() -> None:
    result = _expand(naive_utc(2026, 12, 5, 13), "FREQ=DAILY", budget=0)
    assert not result.complete
    # The first occurrence still blocks, even with no budget left.
    assert result.starts == [naive_utc(2026, 12, 5, 17)]


def test_an_excluded_first_occurrence_is_dropped_when_the_series_is_complete() -> None:
    result = _expand(
        naive_utc(2026, 12, 5, 13),
        "FREQ=WEEKLY;COUNT=2",
        exdate_days={naive_utc(2026, 12, 5).date()},
    )
    assert result.complete
    assert result.starts == [naive_utc(2026, 12, 12, 17)]
