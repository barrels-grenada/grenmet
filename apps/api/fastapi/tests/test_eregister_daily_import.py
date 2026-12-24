"""The observers' values import: rainfall, extremes and gust, and where they are stored.

Values are made up for the tests; the real files hold observations and stay out of the
repository.
"""

import argparse
import asyncio
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import import_daily_values
from src.auth.models import User
from src.eregister import cl1_import, daily_import, entries, historical
from src.eregister.dependencies import get_session
from src.eregister.schemas import RegisterObservationCreate
from src.main import app
from tests import test_eregister_cl1_import as hourly
from tests import test_eregister_send
from tests import test_eregister_store_order as orders

send_client = test_eregister_send.send_client

NOON = datetime(2026, 10, 5, 12, tzinfo=UTC)  # 08:00 local on the 5th
DRAFT = {"state": "draft", "notes": cl1_import.IMPORT_NOTE_PREFIX}


def row(local_time: str = "2026-10-05 08:00", **cells: str) -> daily_import.RowReport:
    return daily_import.convert_row(2, {"local_time": local_time, **cells})


def codes(report: daily_import.RowReport) -> dict[str, str]:
    return {issue.field: issue.code for issue in report.issues}


def live(**body: str) -> daily_import.LiveRow:
    return daily_import.LiveRow(
        state=DRAFT["state"],
        notes=DRAFT["notes"],
        review_outcome=None,
        body={"wind_indicator": "4", "air_temp": "302", **body},
    )


def test_the_template_needs_a_time_and_at_least_one_value_column() -> None:
    with pytest.raises(daily_import.DailyFormatError):
        daily_import.read_daily("")
    with pytest.raises(daily_import.DailyFormatError):
        daily_import.read_daily("local_time,notes\n2026-10-01 08:00,hello\n")
    with pytest.raises(daily_import.DailyFormatError):
        daily_import.read_daily("rainfall_24h_mm\n1.0\n")


def test_rows_are_read_by_column_name_and_blank_rows_are_skipped() -> None:
    rows = daily_import.read_daily(
        "﻿Local_Time, Rainfall_24h_mm ,extra\n2026-10-01 08:00, 1.2 \n,,\n"
        "2026-10-02 08:00\n"
    )
    assert rows == [
        (
            2,
            {
                "local_time": "2026-10-01 08:00",
                "rainfall_24h_mm": "1.2",
                "extra": "",
            },
        ),
        (4, {"local_time": "2026-10-02 08:00", "rainfall_24h_mm": "", "extra": ""}),
    ]


def test_rainfall_goes_to_the_12_utc_entry_in_tenths_of_a_millimetre() -> None:
    report = row(rainfall_24h_mm="12.3")
    assert report.status == "ready"
    assert report.fields == {NOON: {"s3_rainfall_24h": "0123"}}
    assert report.issues == []


@pytest.mark.parametrize(
    ("cell", "code"),
    [
        ("0", "0000"),
        ("T", "9999"),
        ("trace", "9999"),
        ("0.1", "0001"),
        ("999.8", "9998"),
    ],
)
def test_dry_days_trace_and_the_largest_value_are_coded(cell: str, code: str) -> None:
    assert row(rainfall_24h_mm=cell).fields[NOON]["s3_rainfall_24h"] == code


@pytest.mark.parametrize(
    ("cell", "code"),
    [
        ("1.25", "too_precise"),
        ("-1", "unreadable_cell"),
        ("abc", "unreadable_cell"),
        ("999.9", "out_of_range"),
    ],
)
def test_unusable_rainfall_blocks_the_row(cell: str, code: str) -> None:
    report = row(rainfall_24h_mm=cell)
    assert report.status == "blocked"
    assert report.fields == {}
    assert codes(report) == {"s3_rainfall_24h": code}


@pytest.mark.parametrize(
    "time", ["2026-10-05 02:00", "2026-10-05 09:00", "2026-10-05 14:00"]
)
def test_rainfall_on_a_row_other_than_8am_is_refused_not_moved(time: str) -> None:
    report = row(time, rainfall_24h_mm="5.0")
    assert report.status == "blocked"
    assert codes(report) == {"s3_rainfall_24h": "reading_time"}
    assert report.fields == {}


def test_a_very_wet_day_is_saved_with_a_warning() -> None:
    report = row(rainfall_24h_mm="0310")
    assert report.status == "ready"
    assert [issue.message for issue in report.issues] == [
        "310.0 mm in one day is very high; please confirm it."
    ]
    assert codes(report) == {"s3_rainfall_24h": "very_wet_day"}


@pytest.mark.parametrize(
    ("local", "utc"),
    [
        ("2026-10-04 20:00", datetime(2026, 10, 5, 0, tzinfo=UTC)),
        ("2026-10-05 02:00", datetime(2026, 10, 5, 6, tzinfo=UTC)),
        ("2026-10-05 08:00", NOON),
        ("2026-10-05 14:00", datetime(2026, 10, 5, 18, tzinfo=UTC)),
    ],
)
def test_extremes_go_to_the_entry_of_that_main_hour(local: str, utc: datetime) -> None:
    report = row(local, highest_temp_c="31.2", lowest_temp_c="23.9")
    assert report.fields == {utc: {"s3_max_temp": "0312", "s3_min_temp": "0239"}}
    assert (report.max_c, report.min_c) == (Decimal("31.2"), Decimal("23.9"))


def test_extremes_on_a_row_that_is_not_a_main_hour_are_refused() -> None:
    report = row("2026-10-05 10:00", highest_temp_c="31.2")
    assert report.status == "blocked"
    assert codes(report) == {"s3_max_temp": "reading_time"}


def test_a_row_can_carry_rainfall_and_extremes_together() -> None:
    report = row(rainfall_24h_mm="1.0", highest_temp_c="30.0", lowest_temp_c="24.0")
    assert report.fields == {
        NOON: {
            "s3_rainfall_24h": "0010",
            "s3_max_temp": "0300",
            "s3_min_temp": "0240",
        }
    }


def test_a_negative_temperature_uses_the_sign_digit() -> None:
    report = row(lowest_temp_c="-1.5")
    assert report.fields[NOON]["s3_min_temp"] == "1015"
    assert codes(report) == {"s3_min_temp": "unusual_temperature"}


def test_highest_below_lowest_blocks_the_row() -> None:
    report = row(highest_temp_c="22.0", lowest_temp_c="25.0")
    assert report.status == "blocked"
    assert codes(report) == {"s3_max_temp": "max_below_min"}


def test_temperatures_with_too_many_decimals_text_or_impossible_are_refused() -> None:
    assert codes(row(highest_temp_c="31.25")) == {"s3_max_temp": "too_precise"}
    assert codes(row(lowest_temp_c="warm")) == {"s3_min_temp": "unreadable_cell"}
    assert codes(row(highest_temp_c="75")) == {"s3_max_temp": "out_of_range"}


def test_a_warning_does_not_repeat_a_long_cell_in_full() -> None:
    cells = {
        "rainfall_24h_mm": "0" * 300 + "310.0",
        "highest_temp_c": "0" * 300 + "45.0",
    }
    report = row(**cells)
    assert report.status == "ready"
    assert [len(issue.message) < 150 for issue in report.issues] == [True, True]


def test_every_warning_shows_a_temperature_with_one_decimal() -> None:
    """A cell may hold 300 zeros behind the point; the number is the same."""
    zeros = "0" * 300
    unusual = row(highest_temp_c=f"45.{zeros}")
    crossed = row(highest_temp_c=f"22.{zeros}", lowest_temp_c=f"25.{zeros}")
    outside = row(highest_temp_c=f"30.{zeros}", lowest_temp_c=f"24.{zeros}")
    air = {NOON - timedelta(hours=1): 31.0, NOON: 23.0}
    daily_import.check_against_hourly(outside, air, utc_offset_hours=4)
    messages = [i.message for r in (unusual, crossed, outside) for i in r.issues]
    assert [message.replace("\N{DEGREE SIGN}", "") for message in messages] == [
        "45.0 C is outside the usual 15\N{EN DASH}38 C for Grenada; please check the "
        "thermometer reading.",
        "The highest temperature 22.0 is below the lowest 25.0.",
        "The 05 Oct 07:00 local dry bulb 31.0 is above the highest 30.0.",
        "The 05 Oct 08:00 local dry bulb 23.0 is below the lowest 24.0.",
    ]


def test_an_unusual_temperature_is_a_warning_only() -> None:
    report = row(highest_temp_c="45.0")
    assert report.status == "ready"
    assert codes(report) == {"s3_max_temp": "unusual_temperature"}


def test_a_gust_goes_to_the_observation_at_or_after_it() -> None:
    on_the_hour = row(
        "", strongest_gust_kt="28", gust_time_local="2026-10-05 14:00"
    ).gusts
    assert on_the_hour == {datetime(2026, 10, 5, 18, tzinfo=UTC): 28}
    after = row("", strongest_gust_kt="28", gust_time_local="2026-10-05 14:20").gusts
    assert after == {datetime(2026, 10, 5, 19, tzinfo=UTC): 28}


def test_a_gust_late_in_the_evening_reaches_the_next_utc_day() -> None:
    gusts = row("", strongest_gust_kt="31", gust_time_local="2026-10-05 23:30").gusts
    assert gusts == {datetime(2026, 10, 6, 4, tzinfo=UTC): 31}


def test_a_gust_needs_a_whole_number_and_a_dated_time() -> None:
    assert codes(row("", strongest_gust_kt="28")) == {"gust_time_local": "gust_time"}
    assert codes(row("", strongest_gust_kt="28", gust_time_local="14:20")) == {
        "gust_time_local": "gust_time"
    }
    assert codes(
        row("", strongest_gust_kt="28.5", gust_time_local="2026-10-05 14:00")
    ) == {"wind_gust": "unreadable_cell"}


def test_a_row_with_nothing_to_save_is_empty_and_a_bad_time_is_unreadable() -> None:
    assert row(notes="calm day").status == "empty"
    assert row("5/10/2026 8am").status == "unreadable"


def test_the_same_time_twice_blocks_both_rows() -> None:
    rows = [
        (2, {"local_time": "2026-10-05 08:00", "rainfall_24h_mm": "1.0"}),
        (3, {"local_time": "2026-10-05 08:00", "rainfall_24h_mm": "2.0"}),
        (4, {"local_time": "2026-10-06 08:00", "rainfall_24h_mm": "3.0"}),
    ]
    reports = daily_import.check_rows(rows)
    assert [r.status for r in reports] == ["blocked", "blocked", "ready"]
    assert codes(reports[0]) == {"local_time": "duplicate_time"}


def test_a_time_zone_other_than_grenadas_moves_the_entry() -> None:
    report = daily_import.convert_row(
        2,
        {"local_time": "2026-10-05 07:00", "rainfall_24h_mm": "1.0"},
        utc_offset_hours=5,
    )
    assert list(report.fields) == [NOON]


def test_dry_bulb_readings_outside_the_extremes_are_warned_about() -> None:
    report = row("2026-10-05 14:00", highest_temp_c="30.0", lowest_temp_c="24.0")
    air = {
        datetime(2026, 10, 5, 13, tzinfo=UTC): 28.0,  # inside the six hours
        datetime(2026, 10, 5, 15, tzinfo=UTC): 31.0,  # above the highest
        datetime(2026, 10, 5, 17, tzinfo=UTC): 23.0,  # below the lowest
        datetime(2026, 10, 5, 10, tzinfo=UTC): 40.0,  # before the window: ignored
    }
    daily_import.check_against_hourly(report, air, utc_offset_hours=4)
    assert codes(report) == {
        "s3_max_temp": "air_above_max",
        "s3_min_temp": "air_below_min",
    }
    assert report.errors == []
    clean = row("2026-10-05 14:00", highest_temp_c="32.0", lowest_temp_c="22.0")
    daily_import.check_against_hourly(clean, air, utc_offset_hours=4)
    assert clean.issues == []


def test_hourly_air_reads_the_coded_temperature() -> None:
    found = daily_import.hourly_air(
        {NOON: {"air_temp": "302"}, NOON.replace(hour=13): {"air_temp": "bad"}}
    )
    assert found == {NOON: 30.2}


@pytest.mark.parametrize("body", [["302"], "302", 302])
def test_a_stored_entry_that_is_not_an_object_is_left_alone_and_listed(
    body: object,
) -> None:
    assert daily_import.hourly_air({NOON: body, NOON.replace(hour=13): {}}) == {}
    odd = daily_import.LiveRow(**DRAFT, review_outcome=None, body=body)
    (plan,) = daily_import.plan_merge([row(rainfall_24h_mm="12.3")], {NOON: odd})
    assert (plan.action, plan.body) == ("skip", None)
    assert plan.reason == "its stored entry cannot be read"


@pytest.mark.parametrize(
    "cell", ["1e5000", "-1e5000", "1e6", "1e999999999999", "sNaN", "9" * 5000]
)
def test_a_number_too_long_to_handle_is_listed_as_unreadable(cell: str) -> None:
    gust = row("", strongest_gust_kt=cell, gust_time_local="2026-10-05 14:00")
    assert codes(gust) == {"wind_gust": "unreadable_cell"}
    assert codes(row(highest_temp_c=cell)) == {"s3_max_temp": "unreadable_cell"}
    rain = row(rainfall_24h_mm=cell)
    assert codes(rain)["s3_rainfall_24h"] == "unreadable_cell"
    assert len(rain.issues[0].message) < 100


@pytest.mark.parametrize("time", ["9999-12-31 23:00", "0001-01-01 00:00"])
def test_a_time_at_the_end_of_the_calendar_is_listed_as_unreadable(time: str) -> None:
    whole_row = row(time, rainfall_24h_mm="12.3")
    assert (whole_row.status, codes(whole_row)) == (
        "unreadable",
        {"local_time": "unreadable_time"},
    )
    gust = row("", strongest_gust_kt="28", gust_time_local=time)
    assert codes(gust) == {"gust_time_local": "gust_time"}


def test_a_cell_too_long_for_a_csv_file_is_named_not_raised() -> None:
    text = "local_time,rainfall_24h_mm\n," + "9" * 200_000
    with pytest.raises(daily_import.DailyFormatError, match="Not a CSV file"):
        daily_import.read_daily(text)


def test_a_file_that_was_cut_off_inside_a_cell_is_refused() -> None:
    text = 'local_time,rainfall_24h_mm\n2026-10-05 08:00,"1'
    with pytest.raises(daily_import.DailyFormatError, match="Not a CSV file"):
        daily_import.read_daily(text)


def test_a_long_cell_is_cut_short_in_the_sentence() -> None:
    long = "1." + "2" * 500
    for report in (row(rainfall_24h_mm=long), row(highest_temp_c=long)):
        (issue,) = report.issues
        assert issue.code == "too_precise"
        assert len(issue.message) < 160


def test_the_gust_is_coded_in_the_entrys_wind_unit() -> None:
    assert daily_import.gust_code(28, "4") == "28"
    assert daily_import.gust_code(28, "3") == "28"
    assert daily_import.gust_code(28, "1") == "14"  # m/s
    assert daily_import.gust_code(101, "4") == "101"
    assert daily_import.gust_code(5, "4") == "05"
    assert daily_import.gust_code(28, "") is None


def test_values_are_added_to_an_unreviewed_imported_draft() -> None:
    report = row(rainfall_24h_mm="12.3", highest_temp_c="31.2")
    (plan,) = daily_import.plan_merge([report], {NOON: live()})
    assert plan.action == "update"
    assert plan.added == {"s3_rainfall_24h": "0123", "s3_max_temp": "0312"}
    assert plan.body is not None
    assert plan.body["air_temp"] == "302"  # everything else kept
    assert plan.body["s3_max_temp"] == "0312"


def test_a_gust_is_coded_with_the_entrys_unit_when_merged() -> None:
    report = row("", strongest_gust_kt="28", gust_time_local="2026-10-05 14:00")
    at = next(iter(report.gusts))
    (plan,) = daily_import.plan_merge([report], {at: live()})
    assert plan.added == {"wind_gust": "28"}
    (metric,) = daily_import.plan_merge([report], {at: live(wind_indicator="1")})
    assert metric.added == {"wind_gust": "14"}
    (unknown,) = daily_import.plan_merge([report], {at: live(wind_indicator="")})
    assert unknown.action == "skip"
    assert "wind indicator" in unknown.reason


def test_a_gust_below_the_mean_wind_is_listed_as_a_warning() -> None:
    report = row("", strongest_gust_kt="10", gust_time_local="2026-10-05 14:00")
    at = next(iter(report.gusts))
    (plan,) = daily_import.plan_merge([report], {at: live(wind_speed="15")})
    assert plan.action == "update"
    assert len(plan.warnings) == 1
    assert "below the mean wind" in plan.warnings[0]


@pytest.mark.parametrize("stored", ["²", "\N{ARABIC-INDIC DIGIT ONE}5", "9" * 5000])
def test_a_stored_wind_that_is_not_a_coded_group_does_not_stop_the_import(
    stored: str,
) -> None:
    report = row("", strongest_gust_kt="28", gust_time_local="2026-10-05 14:00")
    at = next(iter(report.gusts))
    (plan,) = daily_import.plan_merge([report], {at: live(wind_speed=stored)})
    assert (plan.action, plan.warnings) == ("update", [])


def test_a_gust_already_in_the_910_group_is_not_sent_twice() -> None:
    report = row("", strongest_gust_kt="28", gust_time_local="2026-10-05 14:00")
    at = next(iter(report.gusts))
    (plan,) = daily_import.plan_merge(
        [report], {at: live(s3_special_phenomena="91028")}
    )
    assert plan.action == "skip"
    assert "910 group" in plan.reason


def test_values_already_there_are_kept_and_never_replaced() -> None:
    report = row(rainfall_24h_mm="12.3")
    (same,) = daily_import.plan_merge([report], {NOON: live(s3_rainfall_24h="0123")})
    assert same.action == "unchanged"
    assert same.body is None
    (different,) = daily_import.plan_merge(
        [report], {NOON: live(s3_rainfall_24h="0050")}
    )
    assert different.action == "skip"
    assert "already has a different value" in different.reason


@pytest.mark.parametrize(
    "existing",
    [
        daily_import.LiveRow("draft", "typed by an observer", None, {}),
        daily_import.LiveRow("accepted", cl1_import.IMPORT_NOTE_PREFIX, None, {}),
        daily_import.LiveRow("draft", cl1_import.IMPORT_NOTE_PREFIX, "accept", {}),
    ],
)
def test_only_an_unreviewed_imported_draft_is_ever_changed(
    existing: daily_import.LiveRow,
) -> None:
    (plan,) = daily_import.plan_merge([row(rainfall_24h_mm="1.0")], {NOON: existing})
    assert plan.action == "skip"
    assert plan.body is None


def test_an_hour_with_no_entry_is_listed_not_created() -> None:
    (plan,) = daily_import.plan_merge([row(rainfall_24h_mm="1.0")], {})
    assert plan.action == "skip"
    assert plan.reason == "no hourly entry for that hour in the register"


def test_a_blocked_row_contributes_nothing() -> None:
    report = row(rainfall_24h_mm="1.25")
    assert daily_import.plan_merge([report], {NOON: live()}) == []


def test_two_gusts_for_one_observation_are_not_guessed_between() -> None:
    first = daily_import.convert_row(
        2, {"strongest_gust_kt": "20", "gust_time_local": "2026-10-04 23:30"}
    )
    second = daily_import.convert_row(
        3, {"strongest_gust_kt": "25", "gust_time_local": "2026-10-05 00:00"}
    )
    at = datetime(2026, 10, 5, 4, tzinfo=UTC)
    (plan,) = daily_import.plan_merge([first, second], {at: live()})
    assert plan.action == "skip"
    assert "different values" in plan.reason


def test_a_fresh_plan_for_the_same_hour_agrees_with_the_first() -> None:
    # The script plans again just before saving; the result must not depend on history.
    report = row(rainfall_24h_mm="12.3")
    (plan,) = daily_import.plan_merge([report], {NOON: live()})
    again = daily_import.plan_hour(
        daily_import.Planned(NOON, [2], "skip"), plan.wanted, live()
    )
    assert again.action == "update"
    assert again.body == plan.body
    reviewed = daily_import.LiveRow("draft", DRAFT["notes"], "accept", {})
    stale = daily_import.plan_hour(
        daily_import.Planned(NOON, [2], "skip"), plan.wanted, reviewed
    )
    assert stale.action == "skip"


def test_a_refresh_of_the_hourly_import_keeps_the_daily_values() -> None:
    fresh = {"air_temp": "302", "wind_indicator": "4"}
    live_body = {
        "air_temp": "299",
        "wind_indicator": "4",
        "s3_rainfall_24h": "0123",
        "s3_max_temp": "0312",
        "wind_gust": "28",
    }
    assert cl1_import.carry_over(fresh, live_body) == {
        **fresh,
        "s3_rainfall_24h": "0123",
        "s3_max_temp": "0312",
        "wind_gust": "28",
    }
    # A value the sheet itself provides wins.
    assert cl1_import.carry_over({"wind_gust": "30"}, {"wind_gust": "28"}) == {
        "wind_gust": "30"
    }


def test_a_gust_is_dropped_when_the_refresh_changes_the_wind_unit() -> None:
    kept = cl1_import.carry_over(
        {"wind_indicator": "1"},
        {"wind_indicator": "4", "wind_gust": "28", "s3_max_temp": "0312"},
    )
    assert kept == {"wind_indicator": "1", "s3_max_temp": "0312"}


@pytest.mark.parametrize("first", ["hourly", "daily"])
async def test_two_import_scripts_in_one_hour_lose_no_value(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    """Each works out the new entry from the one it read, so it must hold the hour."""
    _client, user = send_client

    async def sheet_run(dry_bulb: int) -> None:
        (hour,) = hourly.check([hourly.cells(c2=5, c3=8, c13=dry_bulb)])
        ready = hour.saveable()
        assert ready is not None
        async with orders._register() as register:
            outcome = await historical.save_hours(
                register=register,
                app_session=db_async,
                actor=user,
                ready=[ready],
                state="draft",
            )
        assert outcome.created + outcome.updated == 1, outcome

    await sheet_run(302)
    saved = await test_eregister_send.register_rows(
        "SELECT body FROM register_observations"
    )
    values = row(rainfall_24h_mm="12.3")
    plans = daily_import.plan_merge([values], {NOON: live(**saved[0]["body"])})
    assert [plan.action for plan in plans] == ["update"]

    @asynccontextmanager
    async def app_sessions():
        yield db_async

    monkeypatch.setattr(import_daily_values, "async_session_factory", app_sessions)
    args = argparse.Namespace(allow_non_local=True, actor=user.username)
    runs = {
        "hourly": lambda: sheet_run(303),
        "daily": lambda: import_daily_values.save(args, plans),
    }
    # Stop the first run between its reading of the hour and its save.
    reached, proceed = asyncio.Event(), asyncio.Event()
    create = entries.create

    async def paused(**call: Any) -> Any:
        if not reached.is_set():
            reached.set()
            await proceed.wait()
        return await create(**call)

    monkeypatch.setattr(entries, "create", paused)
    slow = asyncio.create_task(runs.pop(first)())
    await asyncio.wait_for(reached.wait(), 10)
    (start_other,) = runs.values()
    other = asyncio.create_task(start_other())
    await orders._other_is_waiting_or_done(other)
    proceed.set()
    await asyncio.wait_for(asyncio.gather(slow, other), 20)

    (kept,) = await test_eregister_send.register_rows(
        "SELECT body->>'air_temp' AS air, body->>'s3_rainfall_24h' AS rain"
        " FROM register_observations"
    )
    assert (kept["air"], kept["rain"]) == ("303", "0123")


async def _imported_draft(db: AsyncSession, user: User) -> None:
    (hour,) = hourly.check([hourly.cells(c2=5, c3=8)])  # 08:00 local on the 5th
    ready = hour.saveable()
    assert ready is not None
    async with orders._register() as register:
        outcome = await historical.save_hours(
            register=register,
            app_session=db,
            actor=user,
            ready=[ready],
            state="draft",
        )
    assert outcome.created == 1, outcome


async def _daily_preview() -> list[daily_import.Planned]:
    async with orders._register() as register:
        live_rows, _bodies = await import_daily_values.read_live(
            register, NOON, NOON + timedelta(hours=1)
        )
    return daily_import.plan_merge([row(rainfall_24h_mm="12.3")], live_rows)


async def _correct_by_hand(client: httpx.AsyncClient) -> None:
    """A person's correction whose notes still hold the import's mark.

    The screens rewrite that mark; a correction saved without that still has it.
    """
    [original] = await test_eregister_send.register_rows(
        "SELECT id, body FROM register_observations"
    )
    corrected = await client.post(
        test_eregister_send.qc_url(str(original["id"]), "correct"),
        json={"body": {**original["body"], "air_temp": "290"}, "reason": "typo"},
    )
    assert corrected.status_code == 201, corrected.text
    await test_eregister_send.register_exec(
        "UPDATE register_observations SET body = jsonb_set(body, '{notes}', :notes)"
        " WHERE supersedes_id IS NOT NULL",
        notes=json.dumps(original["body"]["notes"]),
    )


async def test_the_preview_leaves_a_persons_correction_alone(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, user = send_client
    await _imported_draft(db_async, user)
    await _correct_by_hand(client)

    (plan,) = await _daily_preview()

    assert (plan.action, plan.body) == ("skip", None)
    assert "a correction" in plan.reason


async def test_a_correction_made_after_the_preview_is_not_written_over(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    client, user = send_client
    await _imported_draft(db_async, user)
    plans = await _daily_preview()
    assert [plan.action for plan in plans] == ["update"]
    await _correct_by_hand(client)

    @asynccontextmanager
    async def app_sessions():
        yield db_async

    monkeypatch.setattr(import_daily_values, "async_session_factory", app_sessions)
    args = argparse.Namespace(allow_non_local=True, actor=user.username)
    with pytest.raises(SystemExit):
        await import_daily_values.save(args, plans)

    assert "a correction" in capsys.readouterr().out
    [kept] = await test_eregister_send.register_rows(
        "SELECT body->>'air_temp' AS air, body->>'s3_rainfall_24h' AS rain"
        " FROM register_observations WHERE state <> 'superseded'"
    )
    assert (kept["air"], kept["rain"]) == ("290", None)


async def test_values_are_saved_into_the_draft_as_the_import_scripts_do(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    # Through ``entries.create``, as the import scripts do: the routes a person uses
    # turn the import mark into "Edited, ..." (#3041), so they are not the importer.
    _client, user = send_client
    register = await anext(app.dependency_overrides[get_session]())
    (hour,) = hourly.check([hourly.cells(c2=5, c3=8)])  # 08:00 local on the 5th
    assert hour.status == "ready"
    assert hour.observed_at == NOON
    assert hour.workbook
    record = {
        "station_id": cl1_import.STATION_ID,
        "kind": "SYNOP",
        "observed_at": NOON.isoformat(),
        "body": hour.workbook.model_dump(exclude_none=True),
    }
    first, created = await entries.create(
        register=register,
        app_session=db_async,
        data=RegisterObservationCreate.model_validate(record),
        user=user,
    )
    assert created

    report = row(rainfall_24h_mm="12.3", highest_temp_c="31.2", lowest_temp_c="23.9")
    saved_body = first["body"]
    (plan,) = daily_import.plan_merge(
        [report],
        {
            NOON: daily_import.LiveRow(
                state=first["state"],
                notes=saved_body.get("notes"),
                review_outcome=first.get("review_outcome"),
                body=saved_body,
            )
        },
    )
    assert plan.action == "update"
    assert plan.body is not None
    stored, created = await entries.create(
        register=register,
        app_session=db_async,
        data=RegisterObservationCreate.model_validate({**record, "body": plan.body}),
        user=user,
    )
    assert not created
    assert stored["state"] == "draft"
    assert stored["body"]["s3_rainfall_24h"] == "0123"
    assert stored["body"]["s3_max_temp"] == "0312"
    assert stored["body"]["s3_min_temp"] == "0239"
    assert stored["body"]["air_temp"] == saved_body["air_temp"]
