"""Bookings: reading a provider's external ICS feed into busy periods (pure, no DB).

The reader keeps only when the provider is busy: it skips transparent and
cancelled events, reports recurring series it does not expand, and never keeps
titles or descriptions. Floating and unknown-zone times use the business zone.
"""

import time
from zoneinfo import ZoneInfo

import pytest

from src.bookings import ics_reader
from tests.naive_time import naive_utc

GRENADA = ZoneInfo("America/Grenada")
WINDOW_START = naive_utc(2026, 12, 1, 0, 0)
WINDOW_END = naive_utc(2027, 6, 1, 0, 0)


def _calendar(*events: str) -> bytes:
    body = "\r\n".join(
        [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//test//EN",
            *events,
            "END:VCALENDAR",
        ]
    )
    return (body + "\r\n").encode()


def _event(*lines: str) -> str:
    return "\r\n".join(["BEGIN:VEVENT", "UID:x-1@example.test", *lines, "END:VEVENT"])


def _read(body: bytes):
    return ics_reader.read_busy(
        body, zone=GRENADA, window_start=WINDOW_START, window_end=WINDOW_END
    )


def test_timed_utc_event_is_kept_as_naive_utc() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z", "DTEND:20261205T140000Z", "SUMMARY:Dentist"
            )
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]
    assert reading.recurring_skipped == 0


def test_tzid_event_is_converted_from_its_own_zone() -> None:
    # 09:00 in New York (UTC-5 in December) is 14:00 UTC.
    reading = _read(
        _calendar(
            _event(
                "DTSTART;TZID=America/New_York:20261205T090000",
                "DTEND;TZID=America/New_York:20261205T100000",
            )
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 14), naive_utc(2026, 12, 5, 15))]


def test_unknown_tzid_falls_back_to_the_business_zone() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART;TZID=W. Europe Standard Time:20261205T090000",
                "DTEND;TZID=W. Europe Standard Time:20261205T100000",
            )
        )
    )
    # Business zone Grenada is UTC-4 with no daylight saving.
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_floating_time_uses_the_business_zone() -> None:
    reading = _read(
        _calendar(_event("DTSTART:20261205T090000", "DTEND:20261205T093000"))
    )
    assert reading.busy == [
        (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 13, 30))
    ]


def test_all_day_event_blocks_the_whole_local_day() -> None:
    reading = _read(
        _calendar(_event("DTSTART;VALUE=DATE:20261224", "DTEND;VALUE=DATE:20261226"))
    )
    # Local midnight 24 Dec to local midnight 26 Dec, in UTC.
    assert reading.busy == [(naive_utc(2026, 12, 24, 4), naive_utc(2026, 12, 26, 4))]


def test_all_day_event_without_end_is_one_day() -> None:
    reading = _read(_calendar(_event("DTSTART;VALUE=DATE:20261224")))
    assert reading.busy == [(naive_utc(2026, 12, 24, 4), naive_utc(2026, 12, 25, 4))]


def test_duration_instead_of_end() -> None:
    reading = _read(_calendar(_event("DTSTART:20261205T130000Z", "DURATION:PT1H30M")))
    assert reading.busy == [
        (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14, 30))
    ]


def test_transparent_and_cancelled_events_are_skipped() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "TRANSP:TRANSPARENT",
            ),
            _event(
                "DTSTART:20261205T150000Z", "DTEND:20261205T160000Z", "STATUS:CANCELLED"
            ),
            _event(
                "DTSTART:20261205T170000Z", "DTEND:20261205T180000Z", "TRANSP:OPAQUE"
            ),
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 17), naive_utc(2026, 12, 5, 18))]


def test_folded_lines_are_unfolded_before_reading() -> None:
    body = _calendar(
        "BEGIN:VEVENT\r\n"
        "DTSTART:20261205T1300\r\n"
        " 00Z\r\n"
        "DTEND:20261205T14\r\n"
        "\t0000Z\r\n"
        "END:VEVENT"
    )
    reading = _read(body)
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_lf_only_line_endings_are_accepted() -> None:
    body = (
        b"BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20261205T130000Z\n"
        b"DTEND:20261205T140000Z\nEND:VEVENT\nEND:VCALENDAR\n"
    )
    assert _read(body).busy == [
        (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))
    ]


def test_events_outside_the_window_and_zero_length_are_dropped() -> None:
    reading = _read(
        _calendar(
            _event("DTSTART:20250101T130000Z", "DTEND:20250101T140000Z"),
            _event("DTSTART:20261205T130000Z", "DTEND:20261205T130000Z"),
            _event("DTSTART:20261205T130000Z"),
            _event("DTSTART:20261205T130000Z", "DTEND:20261205T140000Z"),
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_titles_and_descriptions_are_never_returned() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "SUMMARY:Confidential surgery",
                "DESCRIPTION:Private note about the client",
                "LOCATION:Room 4",
            )
        )
    )
    dumped = repr(reading)
    assert "Confidential" not in dumped
    assert "Private" not in dumped
    assert "Room 4" not in dumped


def test_a_body_that_is_not_a_calendar_is_refused() -> None:
    with pytest.raises(ics_reader.IcsReadError):
        _read(b"<html><body>Not a calendar</body></html>")


def test_garbage_event_values_are_skipped_not_raised() -> None:
    reading = _read(
        _calendar(
            _event("DTSTART:20261399T130000Z", "DTEND:20261205T140000Z"),
            _event("DTSTART:20261205T130000Z", "DURATION:PTXH"),
            _event("DTSTART:20261205T170000Z", "DTEND:20261205T180000Z"),
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 17), naive_utc(2026, 12, 5, 18))]


# --- Hostile dates and sizes (#1977 security review) ----------------------------


@pytest.mark.parametrize(
    "event",
    [
        ("DTSTART:99991231T235959", "DURATION:PT1H"),
        ("DTSTART;VALUE=DATE:99991231", None),
        (
            "DTSTART;TZID=Asia/Tokyo:00010101T000000",
            "DTEND;TZID=Asia/Tokyo:00010101T010000",
        ),
        ("DTSTART:20261205T130000Z", "DURATION:P99999999999D"),
        ("DTSTART:99991231T000000Z", "DURATION:P10D"),
    ],
    ids=[
        "end-past-year-9999",
        "all-day-past-year-9999",
        "tzid-year-1-before-utc",
        "duration-overflows-timedelta",
        "duration-past-year-9999",
    ],
)
def test_an_event_that_cannot_be_represented_is_skipped_and_counted(
    event: tuple[str, str | None],
) -> None:
    start, end = event
    lines = [start] + ([end] if end else [])
    reading = _read(_calendar(_event(*lines)))
    assert reading.busy == []
    assert reading.invalid_events == 1


def test_a_bad_event_does_not_hide_the_good_ones() -> None:
    reading = _read(
        _calendar(
            _event("DTSTART:99991231T000000Z", "DURATION:P10D"),
            _event("DTSTART:20261205T170000Z", "DTEND:20261205T180000Z"),
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 17), naive_utc(2026, 12, 5, 18))]
    assert reading.invalid_events == 1


def test_busy_time_is_clipped_to_the_horizon() -> None:
    reading = _read(
        _calendar(
            _event("DTSTART:20261205T130000Z", "DTEND:20261205T200000Z"),
        )
    )
    # Window ends 2027-06-01; this one fits, so nothing is clipped here.
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 20))]
    short = ics_reader.read_busy(
        _calendar(_event("DTSTART:20261205T130000Z", "DTEND:20261205T200000Z")),
        zone=GRENADA,
        window_start=naive_utc(2026, 12, 5, 14),
        window_end=naive_utc(2026, 12, 5, 15),
    )
    assert short.busy == [(naive_utc(2026, 12, 5, 14), naive_utc(2026, 12, 5, 15))]


def test_a_large_folded_body_is_read_in_linear_time() -> None:
    continuation = "\r\n ".join(["x" * 20] * 50_000)
    body = _calendar(
        _event("DTSTART:20261205T130000Z", "DTEND:20261205T140000Z"),
        "DESCRIPTION:" + continuation,
    )
    started = time.perf_counter()
    reading = _read(body)
    elapsed = time.perf_counter() - started
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]
    assert elapsed < 2.0, f"unfolding took {elapsed:.2f}s"


def test_a_utf8_byte_order_mark_before_begin_is_accepted() -> None:
    body = b"\xef\xbb\xbf" + _calendar(
        _event("DTSTART:20261205T130000Z", "DTEND:20261205T140000Z")
    )
    reading = _read(body)
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


# --- Structure and dates (#1977 review) -----------------------------------------


@pytest.mark.parametrize(
    "bad_event",
    [
        ("DTSTART:20260230T090000", "DTEND:20260230T100000"),
        ("DTSTART:20261205T130000Z",),
        ("DTSTART:20261205T170000Z", "DTEND:20261205T160000Z"),
    ],
    ids=["impossible-date", "missing-end", "reversed-end"],
)
def test_an_unusable_event_is_counted_and_a_valid_one_is_kept(
    bad_event: tuple[str, ...],
) -> None:
    reading = _read(
        _calendar(
            _event(*bad_event),
            _event("DTSTART:20261205T170000Z", "DTEND:20261205T180000Z"),
        )
    )
    assert reading.invalid_events == 1
    assert reading.busy == [(naive_utc(2026, 12, 5, 17), naive_utc(2026, 12, 5, 18))]


def test_properties_of_nested_components_do_not_leak_into_the_event() -> None:
    body = _calendar(
        "BEGIN:VEVENT\r\n"
        "DTSTART:20261205T130000Z\r\n"
        "DTEND:20261205T140000Z\r\n"
        "BEGIN:VALARM\r\n"
        "DTSTART:20261206T090000Z\r\n"
        "DURATION:PT5H\r\n"
        "TRANSP:TRANSPARENT\r\n"
        "END:VALARM\r\n"
        "END:VEVENT"
    )
    reading = _read(body)
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


@pytest.mark.parametrize(
    "body",
    [
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261205T130000Z\r\nDTEND:20261205T140000Z\r\nEND:VEVENT\r\n",
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261205T130000Z\r\nDTEND:20261205T140000Z\r\nEND:VCALENDAR\r\n",
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261205T130000Z\r\nDTEND:20261205T140000Z\r\n",
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nBEGIN:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261205T1",
    ],
    ids=[
        "no-end-of-calendar",
        "vevent-never-ended",
        "truncated-mid-line",
        "mismatched-end",
        "cut-off-mid-property",
    ],
)
def test_an_incomplete_calendar_is_refused(body: str) -> None:
    with pytest.raises(ics_reader.IcsReadError):
        _read(body.encode())


def test_a_day_across_a_daylight_saving_change_is_still_one_wall_clock_day() -> None:
    # New York moved clocks on 8 March 2026: 09:00 on the 7th to 09:00 on the 8th is
    # 23 elapsed hours, not 24.
    reading = ics_reader.read_busy(
        _calendar(
            _event("DTSTART:20260307T090000", "DURATION:P1D"),
        ),
        zone=ZoneInfo("America/New_York"),
        window_start=naive_utc(2026, 3, 1),
        window_end=naive_utc(2026, 4, 1),
    )
    assert reading.busy == [(naive_utc(2026, 3, 7, 14), naive_utc(2026, 3, 8, 13))]


def test_a_huge_duration_is_skipped_and_counted() -> None:
    reading = _read(
        _calendar(
            _event("DTSTART:20261205T130000Z", "DURATION:P1000000000D"),
            _event("DTSTART:20261205T170000Z", "DTEND:20261205T180000Z"),
        )
    )
    assert reading.invalid_events == 1
    assert reading.busy == [(naive_utc(2026, 12, 5, 17), naive_utc(2026, 12, 5, 18))]


def test_a_quoted_parameter_value_may_contain_a_colon() -> None:
    reading = _read(
        _calendar(
            _event(
                'DTSTART;X-SOURCE="urn:example:feed":20261205T130000Z',
                "DTEND:20261205T140000Z",
            )
        )
    )
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_a_quoted_parameter_value_may_contain_a_semicolon() -> None:
    reading = _read(
        _calendar(
            _event(
                'DTSTART;X-NOTE="a;b":20261205T090000',
                'DTEND;TZID="America/New_York":20261205T100000',
            )
        )
    )
    # Floating 09:00 is the business zone (Grenada, UTC-4): 13:00 UTC. 10:00 in New
    # York in December (UTC-5) is 15:00 UTC.
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 15))]


def test_weekly_series_is_expanded_to_the_window() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=WEEKLY;BYDAY=SA",
            ),
            _event("DTSTART:20261206T130000Z", "DTEND:20261206T140000Z"),
        )
    )
    # Every Saturday from 5 Dec 2026 to 29 May 2027 (the window ends 1 June): 26.
    assert reading.recurring_skipped == 0
    assert len(reading.busy) == 27
    # The series' occurrences come first, in order; the plain event is last.
    assert reading.busy[0] == (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))
    assert reading.busy[1] == (naive_utc(2026, 12, 12, 13), naive_utc(2026, 12, 12, 14))
    assert reading.busy[25] == (naive_utc(2027, 5, 29, 13), naive_utc(2027, 5, 29, 14))
    assert reading.busy[-1] == (naive_utc(2026, 12, 6, 13), naive_utc(2026, 12, 6, 14))


def test_until_is_inclusive_and_count_includes_dtstart() -> None:
    until = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=DAILY;UNTIL=20261207T130000Z",
            )
        )
    )
    assert [start for start, _ in until.busy] == [
        naive_utc(2026, 12, 5, 13),
        naive_utc(2026, 12, 6, 13),
        naive_utc(2026, 12, 7, 13),
    ]
    counted = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=WEEKLY;COUNT=3",
            )
        )
    )
    assert [start for start, _ in counted.busy] == [
        naive_utc(2026, 12, 5, 13),
        naive_utc(2026, 12, 12, 13),
        naive_utc(2026, 12, 19, 13),
    ]


def test_interval_steps_whole_periods() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3",
            )
        )
    )
    assert [start for start, _ in reading.busy] == [
        naive_utc(2026, 12, 5, 13),
        naive_utc(2026, 12, 19, 13),
        naive_utc(2027, 1, 2, 13),
    ]


def test_exdate_removes_one_occurrence_and_still_counts_toward_count() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=WEEKLY;COUNT=3",
                "EXDATE:20261212T130000Z",
            )
        )
    )
    assert reading.recurring_skipped == 0
    assert [start for start, _ in reading.busy] == [
        naive_utc(2026, 12, 5, 13),
        naive_utc(2026, 12, 19, 13),
    ]


def test_all_day_series_with_a_date_exdate() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART;VALUE=DATE:20261205",
                "DTEND;VALUE=DATE:20261206",
                "RRULE:FREQ=DAILY;COUNT=3",
                "EXDATE;VALUE=DATE:20261206",
            )
        )
    )
    # Local midnight in Grenada (UTC-4) is 04:00 UTC; each day is one occurrence.
    assert reading.busy == [
        (naive_utc(2026, 12, 5, 4), naive_utc(2026, 12, 6, 4)),
        (naive_utc(2026, 12, 7, 4), naive_utc(2026, 12, 8, 4)),
    ]


def test_series_that_starts_after_the_window_blocks_nothing() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20270901T130000Z",
                "DTEND:20270901T140000Z",
                "RRULE:FREQ=WEEKLY",
            )
        )
    )
    assert reading.busy == []
    assert reading.recurring_skipped == 0


def test_a_daily_series_begun_long_ago_is_walked_from_the_window() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20100101T130000Z",
                "DTEND:20100101T140000Z",
                "RRULE:FREQ=DAILY",
            )
        )
    )
    assert reading.recurring_skipped == 0
    # 1 Dec 2026 to 31 May 2027 inclusive: 182 days.
    assert len(reading.busy) == 182
    assert reading.busy[0] == (naive_utc(2026, 12, 1, 13), naive_utc(2026, 12, 1, 14))


def test_monthly_occurrences_before_the_window_are_counted_not_kept() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261115T130000Z",
                "DTEND:20261115T140000Z",
                "RRULE:FREQ=MONTHLY;COUNT=3",
            )
        )
    )
    assert reading.busy == [
        (naive_utc(2026, 12, 15, 13), naive_utc(2026, 12, 15, 14)),
        (naive_utc(2027, 1, 15, 13), naive_utc(2027, 1, 15, 14)),
    ]


def test_weekly_wall_clock_time_survives_a_daylight_saving_change() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART;TZID=America/New_York:20270301T100000",
                "DTEND;TZID=America/New_York:20270301T110000",
                "RRULE:FREQ=WEEKLY;COUNT=3",
            )
        )
    )
    # 10:00 New York is 15:00 UTC before the 14 March change and 14:00 UTC after it.
    assert [start for start, _ in reading.busy] == [
        naive_utc(2027, 3, 1, 15),
        naive_utc(2027, 3, 8, 15),
        naive_utc(2027, 3, 15, 14),
    ]


def test_an_unsupported_rule_blocks_only_its_first_occurrence() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=WEEKLY;BYMONTHDAY=5",
            )
        )
    )
    assert reading.recurring_skipped == 1
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_the_feed_occurrence_budget_stops_one_series_and_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ics_reader, "MAX_RECURRING_OCCURRENCES", 5)
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261201T130000Z",
                "DTEND:20261201T140000Z",
                "RRULE:FREQ=DAILY",
            ),
            _event("DTSTART:20261203T150000Z", "DTEND:20261203T160000Z"),
        )
    )
    # Five occurrences fit the budget; the series is reported as not fully expanded.
    assert reading.recurring_skipped == 1
    assert len(reading.busy) == 6
    assert reading.busy[0] == (naive_utc(2026, 12, 1, 13), naive_utc(2026, 12, 1, 14))
    assert (naive_utc(2026, 12, 3, 15), naive_utc(2026, 12, 3, 16)) in reading.busy


def test_rdate_adds_occurrences_to_the_series() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE:20261210T130000Z,20261215T130000Z",
            ),
        )
    )
    assert reading.recurring_skipped == 0
    assert [start for start, _ in reading.busy] == [
        naive_utc(2026, 12, 5, 13),
        naive_utc(2026, 12, 10, 13),
        naive_utc(2026, 12, 15, 13),
    ]


def test_a_huge_interval_does_not_abort_the_read() -> None:
    # Such a feed used to raise OverflowError and fail the whole read. The series is
    # now unsupported (counted), and the other events in the feed still block.
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=DAILY;INTERVAL=99999999",
            ),
            _event("DTSTART:20261206T130000Z", "DTEND:20261206T140000Z"),
        )
    )
    assert reading.recurring_skipped == 1
    assert reading.busy == [
        (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14)),
        (naive_utc(2026, 12, 6, 13), naive_utc(2026, 12, 6, 14)),
    ]


def test_a_multi_day_occurrence_begun_before_the_window_still_blocks_it() -> None:
    # A 5-day daily block that began 4 days before the window overlaps it, and must
    # not be skipped by the fast-forward.
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261127T130000Z",
                "DTEND:20261201T130000Z",
                "RRULE:FREQ=DAILY;COUNT=10",
            )
        )
    )
    assert reading.busy[0] == (naive_utc(2026, 12, 1, 0), naive_utc(2026, 12, 1, 13))


def test_the_feed_period_budget_stops_further_walks_and_is_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ics_reader, "MAX_FEED_PERIODS", 3)
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20001201T130000Z",
                "DTEND:20001201T140000Z",
                "RRULE:FREQ=DAILY;COUNT=999999",
            )
        )
    )
    assert reading.recurring_skipped == 1


def test_an_rdate_outside_the_representable_range_does_not_abort_the_read() -> None:
    # Local midnight on year 1 in Tokyo is before year 1 in UTC: it used to raise
    # OverflowError out of the whole read.
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RRULE:FREQ=DAILY;COUNT=3",
                "RDATE;TZID=Asia/Tokyo:00010101T000000",
            ),
            _event("DTSTART:20261206T130000Z", "DTEND:20261206T140000Z"),
        )
    )
    assert reading.recurring_skipped == 1
    assert reading.busy[0] == (naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))
    assert reading.busy[-1] == (naive_utc(2026, 12, 6, 13), naive_utc(2026, 12, 6, 14))


NEW_YORK = ZoneInfo("America/New_York")
DST_WINDOW = (naive_utc(2026, 3, 1), naive_utc(2026, 4, 1))


def _read_new_york(*events: str):
    """A feed read in New York time, over the March 2026 daylight-saving change."""
    return ics_reader.read_busy(
        _calendar(*events),
        zone=NEW_YORK,
        window_start=DST_WINDOW[0],
        window_end=DST_WINDOW[1],
    )


def test_rdate_period_keeps_its_own_end() -> None:
    # The extra occurrence runs 13:00 to 17:00 UTC, not for the series' one hour.
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE;VALUE=PERIOD:20261210T130000Z/20261210T170000Z",
            ),
        )
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 12, 10, 13), naive_utc(2026, 12, 10, 17)) in reading.busy


def test_rdate_period_with_a_duration_keeps_that_length() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE;VALUE=PERIOD:20261210T130000Z/PT2H30M",
            ),
        )
    )
    assert reading.recurring_skipped == 0
    assert (
        naive_utc(2026, 12, 10, 13),
        naive_utc(2026, 12, 10, 15, 30),
    ) in reading.busy


def test_rdate_period_with_a_nominal_day_ends_at_the_same_local_time() -> None:
    # 7 March 09:00 to 8 March 09:00 New York is 23 hours; the period is one day.
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260301T090000",
            "DTEND;TZID=America/New_York:20260301T100000",
            "RDATE;TZID=America/New_York;VALUE=PERIOD:20260307T090000/P1D",
        ),
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 3, 7, 14), naive_utc(2026, 3, 8, 13)) in reading.busy


def test_rdate_period_that_ends_before_it_starts_marks_the_series_incomplete() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE;VALUE=PERIOD:20261210T130000Z/20261210T120000Z",
            ),
        )
    )
    assert reading.recurring_skipped == 1
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_rdate_period_with_an_unreadable_end_marks_the_series_incomplete() -> None:
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE;VALUE=PERIOD:20261210T130000Z/PTXH",
            ),
        )
    )
    assert reading.recurring_skipped == 1
    assert reading.busy == [(naive_utc(2026, 12, 5, 13), naive_utc(2026, 12, 5, 14))]


def test_a_nominal_day_duration_ends_each_occurrence_at_the_same_local_time() -> None:
    # Issue example: the 8 March occurrence ends 9 March at 09:00 New York time, not
    # at 08:00, which a reused 23-hour span would give.
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260307T090000",
            "DURATION:P1D",
            "RRULE:FREQ=DAILY;COUNT=3",
        ),
    )
    assert reading.recurring_skipped == 0
    assert reading.busy == [
        (naive_utc(2026, 3, 7, 14), naive_utc(2026, 3, 8, 13)),
        (naive_utc(2026, 3, 8, 13), naive_utc(2026, 3, 9, 13)),
        (naive_utc(2026, 3, 9, 13), naive_utc(2026, 3, 10, 13)),
    ]


def test_a_nominal_week_duration_ends_each_occurrence_at_the_same_local_time() -> None:
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260301T090000",
            "DURATION:P1W",
            "RRULE:FREQ=WEEKLY;COUNT=2",
        ),
    )
    assert reading.busy == [
        (naive_utc(2026, 3, 1, 14), naive_utc(2026, 3, 8, 13)),
        (naive_utc(2026, 3, 8, 13), naive_utc(2026, 3, 15, 13)),
    ]


def test_exact_hours_stay_exact_across_a_daylight_saving_change() -> None:
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260307T090000",
            "DURATION:PT24H",
            "RRULE:FREQ=DAILY;COUNT=2",
        ),
    )
    assert reading.busy == [
        (naive_utc(2026, 3, 7, 14), naive_utc(2026, 3, 8, 14)),
        (naive_utc(2026, 3, 8, 13), naive_utc(2026, 3, 9, 13)),
    ]


def test_a_dtend_difference_stays_exact_across_a_daylight_saving_change() -> None:
    # DTEND minus DTSTART is 23 elapsed hours, and every occurrence keeps that length.
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260307T090000",
            "DTEND;TZID=America/New_York:20260308T090000",
            "RRULE:FREQ=DAILY;COUNT=2",
        ),
    )
    assert reading.busy == [
        (naive_utc(2026, 3, 7, 14), naive_utc(2026, 3, 8, 13)),
        (naive_utc(2026, 3, 8, 13), naive_utc(2026, 3, 9, 12)),
    ]


def test_an_all_day_series_ends_each_day_at_local_midnight() -> None:
    # 8 March 2026 is a 23-hour local day in New York (the clocks change at 02:00).
    reading = _read_new_york(
        _event("DTSTART;VALUE=DATE:20260307", "RRULE:FREQ=DAILY;COUNT=2"),
    )
    assert reading.busy == [
        (naive_utc(2026, 3, 7, 5), naive_utc(2026, 3, 8, 5)),
        (naive_utc(2026, 3, 8, 5), naive_utc(2026, 3, 9, 4)),
    ]


def test_an_all_day_dtend_counts_nominal_days_across_a_daylight_saving_change() -> None:
    reading = _read_new_york(
        _event(
            "DTSTART;VALUE=DATE:20260307",
            "DTEND;VALUE=DATE:20260309",
            "RRULE:FREQ=DAILY;COUNT=2",
        ),
    )
    assert reading.busy[1] == (naive_utc(2026, 3, 8, 5), naive_utc(2026, 3, 10, 4))


def _read_new_york_autumn(*events: str):
    """A feed read in New York time, over the November 2026 clock change."""
    return ics_reader.read_busy(
        _calendar(*events),
        zone=NEW_YORK,
        window_start=naive_utc(2026, 10, 1),
        window_end=naive_utc(2026, 12, 1),
    )


def test_rdate_at_another_time_of_day_keeps_its_own_time_for_a_dtend_event() -> None:
    # The extra session is 15:00 to 16:00 UTC; DTSTART's 13:00 must not move it.
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DTEND:20261205T140000Z",
                "RDATE:20261210T150000Z",
            ),
        )
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 12, 10, 15), naive_utc(2026, 12, 10, 16)) in reading.busy


def test_rdate_at_another_time_of_day_keeps_its_own_time_for_a_nominal_day() -> None:
    # One day from 15:00 UTC on 10 December ends at 15:00 UTC on 11 December (24 hours).
    reading = _read(
        _calendar(
            _event(
                "DTSTART:20261205T130000Z",
                "DURATION:P1D",
                "RDATE:20261210T150000Z",
            ),
        )
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 12, 10, 15), naive_utc(2026, 12, 11, 15)) in reading.busy


def test_rdate_across_spring_forward_keeps_its_local_end_time() -> None:
    # 7 March 15:00 New York time (EST) to 8 March 15:00 (EDT) is 23 hours.
    reading = _read_new_york(
        _event(
            "DTSTART;TZID=America/New_York:20260301T090000",
            "DURATION:P1D",
            "RDATE;TZID=America/New_York:20260307T150000",
        ),
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 3, 7, 20), naive_utc(2026, 3, 8, 19)) in reading.busy


def test_rdate_across_fall_back_keeps_its_local_end_time() -> None:
    # 31 October 15:00 New York time (EDT) to 1 November 15:00 (EST) is 25 hours.
    reading = _read_new_york_autumn(
        _event(
            "DTSTART;TZID=America/New_York:20261001T090000",
            "DURATION:P1D",
            "RDATE;TZID=America/New_York:20261031T150000",
        ),
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 10, 31, 19), naive_utc(2026, 11, 1, 20)) in reading.busy


def test_a_daily_occurrence_across_fall_back_is_twenty_five_hours() -> None:
    # 31 October 09:00 EDT to 1 November 09:00 EST: a nominal day is 25 elapsed hours.
    reading = _read_new_york_autumn(
        _event(
            "DTSTART;TZID=America/New_York:20261031T090000",
            "DURATION:P1D",
            "RRULE:FREQ=DAILY;COUNT=2",
        ),
    )
    assert reading.busy == [
        (naive_utc(2026, 10, 31, 13), naive_utc(2026, 11, 1, 14)),
        (naive_utc(2026, 11, 1, 14), naive_utc(2026, 11, 2, 14)),
    ]


def test_an_rdate_period_across_fall_back_is_twenty_five_hours() -> None:
    reading = _read_new_york_autumn(
        _event(
            "DTSTART;TZID=America/New_York:20261001T090000",
            "DTEND;TZID=America/New_York:20261001T100000",
            "RDATE;TZID=America/New_York;VALUE=PERIOD:20261031T090000/P1D",
        ),
    )
    assert reading.recurring_skipped == 0
    assert (naive_utc(2026, 10, 31, 13), naive_utc(2026, 11, 1, 14)) in reading.busy
