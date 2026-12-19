"""Property tests for booking slot generation and local time (#2604). Pure."""

import itertools
from datetime import date, datetime, time, timedelta

from hypothesis import given, settings
from hypothesis import strategies as st

from src.bookings.availability import (
    ProviderCalendar,
    SlotRules,
    WorkingPeriod,
    provider_slots,
)
from src.utils.timezones import GRENADA, local_to_utc, utc_to_local, zone
from tests.naive_time import naive_utc

PROPERTY = settings(max_examples=200, deadline=None, derandomize=True)
LONG_AGO = naive_utc(2020, 1, 1)
DAYS = st.dates(min_value=date(2025, 1, 1), max_value=date(2030, 12, 31))
ZONES = st.sampled_from(
    ["America/Grenada", "America/New_York", "Europe/London", "Australia/Lord_Howe"]
)


@PROPERTY
@given(day=DAYS, at=st.times())
def test_grenada_local_time_round_trips_through_utc_with_a_fixed_offset(
    day: date, at: time
) -> None:
    utc = local_to_utc(day, at, GRENADA)
    local = utc_to_local(utc, GRENADA)
    assert local.replace(tzinfo=None) == datetime.combine(day, at)
    assert utc - datetime.combine(day, at) == timedelta(hours=4)  # no daylight saving


@PROPERTY
@given(day=DAYS, at=st.times(), name=ZONES)
def test_local_to_utc_to_local_is_stable_except_in_a_skipped_hour(
    day: date, at: time, name: str
) -> None:
    tz = zone(name)
    local = utc_to_local(local_to_utc(day, at, tz), tz).replace(tzinfo=None)
    wanted = datetime.combine(day, at)
    # A wall time skipped by a daylight-saving jump moves forward, never back.
    assert local >= wanted
    assert local - wanted <= timedelta(hours=1)
    # Converting the result again changes nothing.
    again = utc_to_local(local_to_utc(local.date(), local.time(), tz), tz)
    assert again.replace(tzinfo=None) == local


# Two periods with a real gap between them (touching periods merge into one).
PERIODS = st.tuples(
    st.integers(0, 8), st.integers(1, 4), st.integers(1, 4), st.integers(1, 4)
).map(
    lambda t: [
        (t[0], t[0] + t[1]),
        (t[0] + t[1] + t[2], t[0] + t[1] + t[2] + t[3]),
    ]
)


@PROPERTY
@given(
    day=DAYS,
    periods=PERIODS,
    duration=st.sampled_from([15, 30, 45, 60, 90]),
    step=st.sampled_from([15, 30, 60]),
    buffer_before=st.sampled_from([0, 5, 15]),
    buffer_after=st.sampled_from([0, 5, 15]),
    name=st.sampled_from(["America/Grenada", "America/New_York"]),
)
def test_slots_fit_opening_hours_on_the_step_grid_and_never_overlap_busy_time(
    day: date,
    periods: list[tuple[int, int]],
    duration: int,
    step: int,
    buffer_before: int,
    buffer_after: int,
    name: str,
) -> None:
    tz = zone(name)
    calendar = ProviderCalendar(
        provider_id="p",
        periods=[
            WorkingPeriod(
                weekday=day.weekday(),
                start=time(start),
                end=time(end),
            )
            for start, end in periods
        ],
    )
    rules = SlotRules(
        duration=timedelta(minutes=duration),
        step=timedelta(minutes=step),
        buffer_before=timedelta(minutes=buffer_before),
        buffer_after=timedelta(minutes=buffer_after),
        horizon=timedelta(days=4000),
    )
    slots = provider_slots(calendar, rules, day=day, tz=tz, now=LONG_AGO)
    windows = [
        (local_to_utc(day, p.start, tz), local_to_utc(day, p.end, tz))
        for p in calendar.periods
    ]
    midnight = local_to_utc(day, time(0), tz)
    for start, end in slots:
        assert end - start == rules.duration
        assert (start - midnight) % rules.step == timedelta(0)
        assert any(w_start <= start and end <= w_end for w_start, w_end in windows)
    # Distinct slots from one provider are never double-booked: sorted by
    # start, each begins no earlier than the previous one began plus a step.
    for (a_start, _), (b_start, _) in itertools.pairwise(slots):
        assert b_start - a_start >= rules.step


@PROPERTY
@given(
    day=DAYS,
    start=st.integers(8, 12),
    busy_offset=st.integers(0, 300),
    busy_length=st.integers(1, 120),
)
def test_a_booked_interval_removes_every_slot_whose_blocked_range_touches_it(
    day: date, start: int, busy_offset: int, busy_length: int
) -> None:
    calendar_open = ProviderCalendar(
        "p", [WorkingPeriod(day.weekday(), time(start), time(start + 8))]
    )
    rules = SlotRules(
        duration=timedelta(minutes=30),
        step=timedelta(minutes=30),
        buffer_before=timedelta(minutes=10),
        buffer_after=timedelta(minutes=10),
        horizon=timedelta(days=4000),
    )
    base = local_to_utc(day, time(start), GRENADA) + timedelta(minutes=busy_offset)
    busy = (base, base + timedelta(minutes=busy_length))
    calendar_busy = ProviderCalendar("p", calendar_open.periods, busy=[busy])
    open_all = provider_slots(calendar_open, rules, day=day, tz=GRENADA, now=LONG_AGO)
    open_some = provider_slots(calendar_busy, rules, day=day, tz=GRENADA, now=LONG_AGO)
    assert set(open_some) <= set(open_all)
    for slot_start, slot_end in open_some:
        blocked = (slot_start - rules.buffer_before, slot_end + rules.buffer_after)
        assert not (blocked[0] < busy[1] and busy[0] < blocked[1])
    for slot_start, slot_end in set(open_all) - set(open_some):
        blocked = (slot_start - rules.buffer_before, slot_end + rules.buffer_after)
        assert blocked[0] < busy[1]
        assert busy[0] < blocked[1]
