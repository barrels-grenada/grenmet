"""The hourly register sheet (CL1) import: mapping, time zone and validation.

Rows are made up for the tests; the real sheets hold observations and stay out of the
repository.
"""

import argparse
import csv
import io
import sys
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from scripts import import_cl1_synop
from src.auth.models import User
from src.eregister import cl1_import, derive, sheet_rows
from src.eregister.schemas import SynopValidationIssue
from tests import test_eregister_send

AMOUNTS = derive.PressureSettings(0.0, 0.3, 1.0, 0.1)  # 78958, owner confirmed

# The API fixture with both databases, shared with the send tests.
send_client = test_eregister_send.send_client

HEADER = [
    "YEAR", "MONTH", "DAY", "HOUR (LST)", "Total cloud Amt.", "Wind indicator",
    "DIRECTION", "SPEED", "VISIBILITY", "Weather Indicator", "PRESENT WEATHER",
    "PAST WEATHER", "SEA LEVEL \nPRESSURE", "Dry Bulb", "Wet Bulb", "Vapour Pressure",
    "Relative humidity", "Dew Point", "Total amt. Nh", "Form of CL", "Form of CM",
    "Form of CH", "Amount", "Form", "Height", "Indicator", "Amount", "Form", "Height",
    "Amount", "Form", "Height", "Amount", "Form", "Height", "REMARKS", "909Spspsp",
]  # fmt: skip


def cells(**changes: object) -> list[str]:
    """A plausible daytime row (made up); ``changes`` replaces cells by column index."""
    row: list[object] = [
        2026, 10, 1, 12, 6, 4, 8, 9, 67, 1, 6, 22, 140.0000000001, 302, 268,
        290.2, 77.3, 256.4, 4, 8, 4, 3, 2, 8, 48.00000048, 8, 4, 6, 120.0000012,
        0, 0, 0, 0, 0, 0, "HZ", 0,
    ]  # fmt: skip
    for key, value in changes.items():
        row[int(key.removeprefix("c"))] = value
    return ["" if value is None else str(value) for value in row]


def check(
    rows: list[list[str]], *, utc_offset_hours: int = cl1_import.UTC_OFFSET_HOURS
) -> list[cl1_import.HourReport]:
    numbered = list(enumerate(rows, start=2))
    return cl1_import.check_sheet(numbered, AMOUNTS, utc_offset_hours=utc_offset_hours)


def errors(report: cl1_import.HourReport) -> dict[str, str]:
    return {issue.field: issue.code for issue in report.errors}


def warnings(report: cl1_import.HourReport) -> dict[str, str]:
    return {i.code: i.message for i in report.issues if i.severity == "warning"}


def as_csv(*rows: list[str]) -> str:
    buffer = io.StringIO()
    csv.writer(buffer).writerows([HEADER, *rows])
    return buffer.getvalue()


def test_a_clean_row_passes_and_is_coded_as_on_the_paper_register() -> None:
    (report,) = check([cells()])
    assert report.status == "ready"
    assert report.errors == []
    body = report.workbook.model_dump(exclude_none=True) if report.workbook else {}
    assert body["station_id"] == "78958"
    assert (body["wind_dir"], body["wind_speed"], body["visibility"]) == (
        "08",
        "09",
        "67",
    )
    assert (body["air_temp"], body["wet_bulb"], body["dew_point"]) == (
        "302",
        "268",
        "256",
    )
    assert body["msl_pressure"] == "0140"
    assert (body["past_wx_1"], body["past_wx_2"]) == ("2", "2")
    assert "row 2" in body["notes"]


def test_local_standard_time_becomes_utc_across_the_end_of_the_month() -> None:
    (report,) = check([cells(c2=31, c3=22)])
    assert report.observed_at == datetime(2026, 11, 1, 2, tzinfo=UTC)
    assert report.workbook is not None
    assert (report.workbook.day, report.workbook.time_utc) == ("01", "02")
    assert report.errors == []  # the keyed day and hour match the UTC time


def test_the_offset_is_a_parameter() -> None:
    (report,) = check([cells(c3=12)], utc_offset_hours=0)
    assert report.observed_at == datetime(2026, 10, 1, 12, tzinfo=UTC)


@pytest.mark.parametrize(
    ("sheet_value", "code"),
    [(0, "00"), (42.0000004, "14"), (54, "18"), (150, "50"), (840, "78"), (870, "79")],
)
def test_layer_heights_are_turned_back_into_register_codes(
    sheet_value: float, code: str
) -> None:
    assert cl1_import.height_code(sheet_value) == code


def test_cloud_layers_use_the_register_codes_and_empty_layers_are_left_out() -> None:
    (report,) = check([cells()])
    body = report.workbook.model_dump(exclude_none=True) if report.workbook else {}
    assert (
        body["s3_layer1_amount"],
        body["s3_layer1_form"],
        body["s3_layer1_height"],
    ) == ("2", "8", "16")
    assert body["s3_layer2_height"] == "40"
    assert "s3_layer3_amount" not in body


def test_a_row_of_zeros_is_an_hour_that_was_not_observed() -> None:
    zeros = [2026, 10, 31, 6, *([0] * 33)]
    (report,) = check([[str(v) for v in zeros]])
    assert report.status == "not_observed"
    assert report.workbook is None
    assert report.observed_at == datetime(2026, 10, 31, 10, tzinfo=UTC)


@pytest.mark.parametrize(("pressure", "dry_bulb"), [("", ""), ("0", ""), ("0.0", "0")])
def test_only_empty_or_zero_cells_are_an_hour_that_was_not_observed(
    pressure: str, dry_bulb: str
) -> None:
    (report,) = check([cells(c12=pressure, c13=dry_bulb)])
    assert report.status == "not_observed"


UNREAD = [("nan", 0), ("inf", ""), ("1e999", 0), ("x", 0), (0, "nan"), ("", "x")]


@pytest.mark.parametrize(("pressure", "dry_bulb"), UNREAD)
def test_an_unreadable_pressure_or_temperature_is_reported_not_dropped(
    pressure: object, dry_bulb: object
) -> None:
    (report,) = check([cells(c12=pressure, c13=dry_bulb)])
    assert report.status == "blocked"
    assert "unreadable_cell" in errors(report).values()


@pytest.mark.parametrize(("pressure", "dry_bulb"), UNREAD)
def test_an_unreadable_row_counts_beside_another_row_of_the_same_hour(
    pressure: object, dry_bulb: object
) -> None:
    unread, good = cells(c12=pressure, c13=dry_bulb), cells()
    for rows in ([unread, good], [good, unread]):
        reports = check(rows)
        assert [r.status for r in reports] == ["blocked", "blocked"]
        assert [errors(r)["time_utc"] for r in reports] == ["duplicate_hour"] * 2


def test_weather_is_not_coded_when_the_indicator_says_it_is_omitted() -> None:
    (report,) = check([cells(c9=2, c10=0, c11=22)])
    assert report.status == "ready"
    assert report.workbook is not None
    assert report.workbook.present_wx is None
    assert report.workbook.past_wx_1 is None
    assert "W1W2 22" in (report.workbook.notes or "")


def test_four_layers_without_cumulonimbus_is_an_error_and_is_not_saved() -> None:
    row = cells(c29=4, c30=3, c31=270, c32=7, c33=2, c34=810)
    (report,) = check([row])
    assert report.status == "blocked"
    assert errors(report) == {"s3_layer4_amount": "too_many_layers"}


def test_a_slash_in_the_mid_cloud_form_is_kept() -> None:
    (report,) = check([cells(c20="/")])
    assert report.workbook is not None
    assert report.workbook.mid_cloud_type == "/"
    assert report.errors == []


def test_an_unreadable_cell_blocks_the_hour_with_the_field_named() -> None:
    (report,) = check([cells(c13="warm")])
    assert report.status == "blocked"
    assert errors(report)["air_temp"] == "unreadable_cell"


@pytest.mark.parametrize(
    ("column", "value", "name"),
    [
        (4, "6.5", "total_cloud"),
        (6, "8.2", "wind_dir"),
        (7, "10.4", "wind_speed"),
        (8, "66.6", "visibility"),
        (10, "6.4", "present_wx"),
        (11, "22.4", "past_wx_1"),
        (13, "30.2", "air_temp"),
        (14, "267.6", "wet_bulb"),
        (18, "3.7", "low_cloud_amount"),
        (22, "2.4", "s3_layer1_amount"),
        (23, "8.4", "s3_layer1_form"),
        (36, "30.4", "s3_group_909"),
        # Taken for empty, these would erase the group of an earlier import.
        (36, "nan", "s3_group_909"),
        (36, "inf", "s3_group_909"),
        (36, "1e999", "s3_group_909"),
        (36, "30?", "s3_group_909"),
        (7, "nan", "wind_speed"),
        (7, "inf", "wind_speed"),
        # Python reads this as 10.
        (7, "1_0", "wind_speed"),
        # No cloud has such a base: 9000 is a slip for 900, not the highest code.
        (24, "-30", "s3_layer1_height"),
        (24, "9000", "s3_layer1_height"),
        (28, "2101", "s3_layer2_height"),
    ],
)
def test_a_typed_cell_with_a_fraction_is_never_rounded_away(
    column: int, value: str, name: str
) -> None:
    (report,) = check([cells(**{f"c{column}": value})])
    assert report.status == "blocked"
    assert errors(report)[name] == "unreadable_cell"


@pytest.mark.parametrize(
    "changes",
    [
        {"c22": ""},
        {"c22": 0},
        {"c22": "0.0", "c23": 0},
        {"c22": "", "c23": 0, "c24": 48},
        {"c22": 0, "c23": 8, "c24": 0},
        {"c22": "", "c23": "x", "c24": ""},
    ],
)
def test_a_layer_without_its_amount_is_named_and_blocks_the_hour(
    changes: dict[str, object],
) -> None:
    """Left out without a word, it would remove the layer of an earlier import."""
    (report,) = check([cells(**changes)])
    assert report.status == "blocked"
    assert errors(report)["s3_layer1_amount"] == "incomplete_layer"


@pytest.mark.parametrize("nothing", ["", 0, "0.0"])
def test_a_layer_of_empty_or_zero_cells_is_no_layer(nothing: object) -> None:
    (report,) = check([cells(c26=nothing, c27=nothing, c28=nothing)])
    assert report.status == "ready"
    assert report.workbook is not None
    assert report.workbook.s3_layer2_amount is None


@pytest.mark.parametrize("height", ["2100", "2100.000021"])
def test_the_highest_cloud_base_of_the_code_table_is_accepted(height: str) -> None:
    """The sheet calculates the height, so it can end a hair above the bound."""
    (report,) = check([cells(c28=height)])
    assert report.errors == []
    assert "s3_layer2_height" not in {i.field for i in report.issues}
    assert report.workbook is not None
    assert report.workbook.s3_layer2_height == "88"


def test_a_cloud_base_above_the_code_table_is_still_refused() -> None:
    (report,) = check([cells(c28="2100.01")])
    assert errors(report) == {"s3_layer2_height": "unreadable_cell"}


@pytest.mark.parametrize(
    ("cell", "earlier"),
    [
        ("12.4", datetime(2026, 10, 1, 16, tzinfo=UTC)),
        ("11.6", datetime(2026, 10, 1, 16, tzinfo=UTC)),
        ("1_2", datetime(2026, 10, 1, 16, tzinfo=UTC)),
        ("x", None),
        ("nan", None),
    ],
)
def test_a_fraction_in_the_hour_is_no_time(cell: str, earlier: datetime | None) -> None:
    """Older versions rounded it, so the row says where its values may still be."""
    (report,) = check([cells(c3=cell)])
    assert report.status == "unreadable"
    assert report.observed_at is None
    assert report.earlier_hour == earlier


@pytest.mark.parametrize(
    "changes",
    [
        {"c0": "1e30"},
        {"c2": "1e300"},
        {"c0": 9999, "c1": 12, "c2": 31, "c3": 23},
        {"c0": 9999},
        {"c0": 2101},
        {"c0": 1899},
        {"c0": 1},
    ],
)
def test_a_time_outside_the_calendar_names_its_row(changes: dict[str, object]) -> None:
    (report, good) = check([cells(**changes), cells()])
    assert (report.row, report.status) == (2, "unreadable")
    assert "1900 to 2100" in report.errors[0].message
    assert good.status == "ready"


def test_a_whole_sheet_of_the_year_9999_is_reported_not_a_crash(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """The month's last hours in UTC are in the year 10000, which no date can hold."""
    reports = check([cells(c0=9999, c1=12), cells(c0=9999, c1=12, c3=13)])
    import_cl1_synop.summary(reports)
    assert "Not saved: sheet row 2, unknown time" in capsys.readouterr().out
    assert import_cl1_synop.unsaved_hours(reports) == {}


def test_what_a_formula_leaves_behind_the_point_is_no_fraction() -> None:
    plain, formula = check(
        [
            cells(c7=9, c12=140, c16=77, c17=256),
            cells(c3=13, c7="9.0000000001", c12=140.2, c16=77.3, c17=256.4),
        ]
    )
    assert formula.errors == []
    for name in ("wind_speed", "msl_pressure", "relative_humidity", "dew_point"):
        assert getattr(formula.workbook, name) == getattr(plain.workbook, name)


@pytest.mark.parametrize("whole", [7, 8, 9])
def test_the_slack_of_a_whole_number_is_the_same_for_every_value(whole: int) -> None:
    assert cl1_import.whole_number(f"{whole}.001") == whole
    assert cl1_import.whole_number(f"{whole}.0011") is None


@pytest.mark.parametrize("cell", ["0", "0.0", "0.00000001"])
def test_a_pressure_of_zero_in_an_observed_hour_warns(cell: str) -> None:
    """The coded pressure 0000 is 1000.0 hPa, which an empty reading must not become."""
    (report, good) = check([cells(c12=cell), cells(c3=13)])
    assert report.status == "ready"
    assert "1000.0 hPa" in warnings(report)["pressure_of_zero"]
    assert "pressure_of_zero" not in warnings(good)


@pytest.mark.parametrize("cell", ["0", "0.0", "0.00000001"])
def test_a_dry_bulb_of_zero_beside_a_pressure_warns(cell: str) -> None:
    """A reading that was left at 0 looks like a real 0.0 C."""
    (report, good) = check([cells(c13=cell), cells(c3=13)])
    assert "0.0 °C" in warnings(report)["dry_bulb_of_zero"]
    assert "dry_bulb_of_zero" not in warnings(good)
    (empty,) = check([cells(c13="")])
    assert "dry_bulb_of_zero" not in warnings(empty)


def test_a_layer_height_between_two_codes_warns() -> None:
    (report, good) = check([cells(c24=46), cells(c3=13, c24="45.0000004")])
    assert report.workbook is not None
    assert report.workbook.s3_layer1_height == "15"
    message = warnings(report)["height_between_codes"]
    assert "46" in message
    assert "450 m" in message
    assert "height_between_codes" not in warnings(good)


def test_an_hour_not_observed_names_its_other_values(
    capsys: pytest.CaptureFixture[str],
) -> None:
    zeros = [*cells()[:4], *["0"] * 33]
    zeros[7], zeros[36] = "9", "30"
    (report, empty) = check([zeros, [*cells(c3=13)[:4], *["0"] * 33]])
    assert (report.status, empty.status) == ("not_observed", "not_observed")
    assert "H, AK" in warnings(report)["values_not_saved"]
    assert empty.issues == []
    import_cl1_synop.summary([report])
    assert "Not observed: sheet row 2, 2026-10-01 12:00 local. " in (
        shown := capsys.readouterr().out
    )
    assert "H, AK" in shown.split("Not observed: ")[1]


@pytest.mark.parametrize("changes", [{"c1": 11}, {"c0": 2025}, {"c1": 9, "c2": 30}])
def test_a_row_outside_the_month_of_the_sheet_is_refused(
    changes: dict[str, object],
) -> None:
    rows = [cells(c3=8), cells(c3=9, **changes), cells(c3=10)]
    reports = check(rows)
    assert [r.status for r in reports] == ["ready", "blocked", "ready"]
    assert errors(reports[1])["time_utc"] == "other_month"
    assert "2026-10" in reports[1].errors[0].message
    # Its hour can be a good one, saved from the sheet of that other month.
    held = import_cl1_synop.unsaved_hours(reports)
    assert reports[1].observed_at is not None
    assert held[reports[1].observed_at] == "sheet row 3, dated in another month"


@pytest.mark.parametrize("later_first", [False, True])
async def test_two_months_with_as_many_rows_are_refused_before_anything_is_saved(
    later_first: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first month in the file won, so half of a wrong sheet was saved."""
    rows = [cells(c3=8), cells(c3=9), cells(c1=11, c3=8), cells(c1=11, c3=9)]
    if later_first:
        rows.reverse()
    monkeypatch.setattr(import_cl1_synop.database, "create_session", lambda: None)
    monkeypatch.setattr(
        import_cl1_synop, "save", lambda *_: pytest.fail("the import went on")
    )
    args = argparse.Namespace(
        csv="sheet.csv", utc_offset_hours=4, historical=False, report=None, apply=True
    )
    with pytest.raises(SystemExit) as refused:
        await import_cl1_synop.run(args, list(enumerate(rows, start=2)))
    assert "2026-10 and 2026-11 have the same number of rows (2 each)" in str(
        refused.value
    )


def test_the_month_that_was_taken_is_always_shown(
    capsys: pytest.CaptureFixture[str],
) -> None:
    import_cl1_synop.summary(check([cells(c3=8), cells(c3=9), cells(c1=11)]))
    assert "Month of the sheet: 2026-10 (2 rows)" in capsys.readouterr().out


def test_an_hour_not_observed_outside_the_month_is_refused_too() -> None:
    zeros = [2026, 11, 1, 6, *([0] * 33)]
    reports = check([cells(c3=8), cells(c3=9), [str(v) for v in zeros]])
    assert reports[2].status == "blocked"
    assert errors(reports[2]) == {"time_utc": "other_month"}


def test_the_hours_of_the_month_without_a_row_are_listed(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """A mistyped day goes to another day, so the hour it belongs to has no row."""
    rows = [
        cells(c2=day, c3=hour)
        for day in range(1, 32)
        for hour in range(24)
        if (day, hour) not in {(3, 5), (12, 7), (12, 8), (31, 23)}
    ]
    reports = check([*rows, cells(c1=11, c2=12, c3=7)])
    gaps = [
        (f"{first:%d %H}", f"{last:%d %H}")
        for first, last in cl1_import.hours_without_a_row(reports)
    ]
    assert gaps == [("03 05", "03 05"), ("12 07", "12 08"), ("31 23", "31 23")]
    import_cl1_synop.summary(reports)
    shown = capsys.readouterr().out
    assert "Hours of 2026-10 without a row: 4" in shown
    assert "2026-10-12 07:00 to 2026-10-12 08:00 local (2 hours)" in shown
    assert "2026-10-03 05:00 local" in shown


def test_a_sheet_without_a_readable_date_has_no_month() -> None:
    assert cl1_import.hours_without_a_row(check([cells(c2="x")])) == []


def test_an_unreadable_date_is_reported_without_a_time() -> None:
    (report,) = check([cells(c2="x")])
    assert report.status == "unreadable"
    assert report.observed_at is None


def test_a_dew_point_far_from_the_register_formula_warns_but_does_not_block() -> None:
    (report,) = check([cells(c17=200)])
    codes = {(i.field, i.code, i.severity) for i in report.issues}
    assert ("dew_point", "sheet_differs_from_formula", "warning") in codes
    assert report.status == "ready"


def test_a_consistent_sheet_has_no_formula_warnings() -> None:
    (report,) = check([cells()])
    assert "sheet_differs_from_formula" not in {i.code for i in report.issues}


def test_the_hour_checks_see_the_previous_hour_that_passed() -> None:
    previous = cells(c3=9, c13=250, c14=240, c17=235, c16=90)
    current = cells(c3=10)  # 5 degrees warmer in one hour
    both = check([current, previous])  # out of order on purpose
    alone = check([current])
    assert "temperature_jump" in {i.code for i in both[0].issues}
    assert "temperature_jump" not in {i.code for i in alone[0].issues}


def test_a_blocked_hour_is_not_used_as_history() -> None:
    blocked = cells(c3=9, c13=250, c29=4, c30=3, c31=270, c32=7, c33=2, c34=810)
    current = cells(c3=10)
    reports = check([blocked, current])
    assert reports[0].status == "blocked"
    assert "temperature_jump" not in {i.code for i in reports[1].issues}


def test_no_row_is_saved_when_two_or_more_are_for_the_same_hour() -> None:
    """The first one was saved, and with a mistyped day that can be the wrong one."""
    reports = check([cells(), cells(c3=13), cells(c13=303), cells(c13=304)])
    assert [r.status for r in reports] == ["blocked", "ready", "blocked", "blocked"]
    assert [r.saveable() is None for r in reports] == [True, False, True, True]
    same = [reports[0], *reports[2:]]
    assert [errors(r) for r in same] == [{"time_utc": "duplicate_hour"}] * 3
    for report in same:
        assert "Sheet rows 2, 4 and 5" in report.errors[0].message
    # An earlier import may still hold the hour, so it is looked up.
    hour = datetime(2026, 10, 1, 16, tzinfo=UTC)
    assert import_cl1_synop.unsaved_hours(reports)[hour] == "sheet row 2, blocked"


def test_a_row_of_zeros_does_not_refuse_the_observed_row_of_its_hour() -> None:
    zeros = [*cells()[:4], *["0"] * 33]
    for rows in ([zeros, cells()], [cells(), zeros]):
        assert {r.status for r in check(rows)} == {"not_observed", "ready"}


def test_a_row_with_any_value_counts_beside_another_row_of_its_hour() -> None:
    """Nothing is saved from it without a pressure and a dry bulb, but it was typed: the
    day or the hour of the full row beside it can be the slip."""
    wind = [*cells()[:4], *[""] * 33]
    wind[6], wind[7] = "9", "12"
    for rows in ([wind, cells()], [cells(), wind]):
        reports = check(rows)
        assert [r.status for r in reports] == ["blocked", "blocked"]
        assert [r.saveable() for r in reports] == [None, None]
        assert [errors(r)["time_utc"] for r in reports] == ["duplicate_hour"] * 2


def test_a_value_too_long_for_the_register_blocks_the_hour_without_crashing() -> None:
    reports = check([cells(c8=100), cells(c3=13, c7=1000)])
    assert [r.status for r in reports] == ["blocked", "blocked"]
    assert errors(reports[0])
    assert errors(reports[1])


@pytest.mark.parametrize("column", [4, 8, 18, 19, 21])
def test_a_slash_means_not_observed_for_cloud_and_visibility_cells(column: int) -> None:
    (report,) = check([cells(**{f"c{column}": "/"})])
    assert "unreadable_cell" not in {i.code for i in report.issues}


@pytest.mark.parametrize(("column", "value"), [(10, "x"), (11, "100"), (11, "-1")])
def test_a_weather_cell_that_is_not_0_to_99_is_flagged(column: int, value: str) -> None:
    (report,) = check([cells(**{f"c{column}": value})])
    assert "unreadable_cell" in {i.code for i in report.issues}
    assert report.status == "blocked"


def test_weather_is_kept_in_the_notes_for_every_indicator_but_one() -> None:
    (report,) = check([cells(c9=4, c10=61, c11=62)])
    assert report.workbook is not None
    assert report.workbook.present_wx is None
    assert "ww 61" in (report.workbook.notes or "")


def test_group_909_and_remarks_are_carried_over() -> None:
    (report,) = check([cells(c36=24, c35="CB-NE, VCSH-SE")])
    assert report.workbook is not None
    assert report.workbook.s3_group_909 == "90924"
    assert report.workbook.s3_remarks == "CB-NE, VCSH-SE"
    (zero,) = check([cells(c36=0, c35="0")])
    assert zero.workbook is not None
    assert zero.workbook.s3_group_909 is None
    assert zero.workbook.s3_remarks is None
    (wide,) = check([cells(c36=90912)])
    assert "s3_group_909" in errors(wide)


def test_a_remark_that_is_cut_is_named() -> None:
    limit = cl1_import.MAX_REMARK_LENGTH
    (fits, cut) = check([cells(c35="x" * limit), cells(c3=13, c35="x" * (limit + 1))])
    assert "remark_cut" not in warnings(fits)
    assert cut.status == "ready"
    assert cut.workbook is not None
    assert cut.workbook.s3_remarks == "x" * limit
    assert "4001 characters" in warnings(cut)["remark_cut"]


def test_a_long_text_in_a_cell_for_a_number_is_not_repeated_in_full() -> None:
    (report,) = check([cells(c7="x" * 5000)])
    (message,) = [i.message for i in report.errors if i.field == "wind_speed"]
    assert message.startswith("Cannot read 'xxx")
    assert len(message) < 100


def test_the_importer_only_refreshes_its_own_unreviewed_drafts() -> None:
    note = f"{cl1_import.IMPORT_NOTE_PREFIX}, row 5, 2026-10-01 12:00 local time."
    assert cl1_import.may_update("draft", note, None, supersedes_id=None)
    assert not cl1_import.may_update(
        "draft", "typed by an observer", None, supersedes_id=None
    )
    assert not cl1_import.may_update("draft", None, None, supersedes_id=None)
    assert not cl1_import.may_update("draft", note, "reviewed", supersedes_id=None)
    assert not cl1_import.may_update("qc_pending", note, None, supersedes_id=None)
    assert not cl1_import.may_update("accepted", note, None, supersedes_id=None)


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://u:p@127.0.0.1:5432/eregister",
        "postgresql://u:p@localhost/eregister",
        "postgresql://u:p@grenmet-postgres:5432/eregister",
        "postgresql://u:p@host.docker.internal:5432/eregister",
    ],
)
def test_saving_is_allowed_only_into_the_local_register(url: str) -> None:
    assert cl1_import.local_register_problem(url, "local", "eregister") is None


@pytest.mark.parametrize(
    ("url", "environment"),
    [
        ("postgresql://u:p@db.example.com:5432/eregister", "local"),  # remote host
        ("postgresql://u:p@10.0.0.5/eregister", "local"),  # a tunnel or private host
        ("postgresql://u:p@127.0.0.1/app", "local"),  # wrong database
        ("postgresql://u:p@127.0.0.1/eregister", "production"),
        ("postgresql://u:p@127.0.0.1/eregister", "staging"),
        ("mysql://u:p@127.0.0.1/eregister", "local"),
        ("", "local"),
        (None, "local"),
    ],
)
def test_saving_is_refused_for_anything_else(url: str | None, environment: str) -> None:
    assert cl1_import.local_register_problem(url, environment, "eregister")


def test_read_sheet_checks_the_header_and_skips_blank_lines() -> None:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(HEADER)
    writer.writerow(cells())
    writer.writerow([""] * 37)
    rows = sheet_rows.read_sheet("﻿" + buffer.getvalue())
    assert [number for number, _ in rows] == [2]
    with pytest.raises(sheet_rows.Cl1FormatError):
        sheet_rows.read_sheet("name,1,2,3\nA,L,L,L\n")
    with pytest.raises(sheet_rows.Cl1FormatError):
        sheet_rows.read_sheet("")


@pytest.mark.parametrize("width", [2, 14, 36])
def test_a_row_with_too_few_columns_is_named(width: int) -> None:
    short = as_csv(cells(), cells(c12="x", c13="")[:width])
    with pytest.raises(sheet_rows.Cl1FormatError, match=f"row 3 has {width}"):
        sheet_rows.read_sheet(short)


def test_values_beyond_the_last_column_are_named() -> None:
    """One comma too many moves every value after it to the next column."""
    blank = [*cells(), "", " "]
    assert len(sheet_rows.read_sheet(as_csv(blank, cells(c3=13)))) == 2
    wide = as_csv(cells(), [*cells(c3=13), "", "SMITH"], blank, [*cells(), *"abc"])
    with pytest.raises(sheet_rows.Cl1FormatError) as refused:
        sheet_rows.read_sheet(wide)
    why = str(refused.value)
    assert "row 3 in column AM, row 5 in column AL" in why
    assert "SMITH" not in why
    with pytest.raises(sheet_rows.Cl1FormatError, match="column BA and 2 more rows"):
        sheet_rows.read_sheet(as_csv(*[[*cells(), *[""] * 15, "1"]] * 7))


def test_a_heading_beyond_the_last_column_refuses_the_file() -> None:
    """A column put in before the last one moves what stands under it, and a row whose
    own last cell is empty is no wider than before."""

    def headed(header: list[str]) -> str:
        buffer = io.StringIO()
        csv.writer(buffer).writerows([header, cells()])
        return buffer.getvalue()

    with pytest.raises(sheet_rows.Cl1FormatError, match="row 1 in column AL"):
        sheet_rows.read_sheet(headed([*HEADER[:36], "NEW", *HEADER[36:]]))
    # Empty cells after the last heading are left as they are.
    assert len(sheet_rows.read_sheet(headed([*HEADER, "", " "]))) == 1


# The last cell of the file starts with a quotation mark, and the rest is missing.
CUT_OFF = as_csv(cells(), cells(c3=13, c36=30)).rstrip()[:-2] + '"3'


@pytest.mark.parametrize(
    ("sheet", "why"),
    [
        (CUT_OFF.encode(), "Sheet row 3"),
        (as_csv([*cells(), "1"]).encode(), "row 2 in column AL"),
        (as_csv(cells(), cells()[:14]).encode(), "row 3 has 14"),
        (as_csv(cells(c35="10 °C")).encode("cp1252"), "CSV UTF-8"),
        (as_csv(cells(), cells(c35="x" * 200_000)).encode(), "Sheet row 3"),
    ],
)
def test_a_file_that_cannot_be_read_says_why_and_saves_nothing(
    sheet: bytes, why: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "sheet.csv"
    path.write_bytes(sheet)
    monkeypatch.setattr(sys, "argv", ["import", "--csv", str(path), "--apply"])
    monkeypatch.setattr(
        import_cl1_synop, "run", lambda *_: pytest.fail("the import went on")
    )
    with pytest.raises(SystemExit) as refused:
        import_cl1_synop.main()
    assert why in str(refused.value)


async def test_converted_hours_save_through_the_api_as_drafts_and_repeat_safely(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    register_client, _user = send_client
    reports = check([cells(c3=8), cells(c3=9)])
    assert [r.status for r in reports] == ["ready", "ready"]
    for report in reports:
        assert report.workbook is not None
        assert report.observed_at is not None
        record = {
            "station_id": cl1_import.STATION_ID,
            "kind": "SYNOP",
            "observed_at": report.observed_at.isoformat(),
            "body": report.workbook.model_dump(exclude_none=True),
        }
        saved = await register_client.post(
            "/api/v1/eregister/observations", json=record
        )
        assert saved.status_code == 201, saved.text
        assert saved.json()["state"] == "draft"
        assert saved.json()["body"]["dew_point"] == "256"
        # The same hour again by the same person updates the draft in place.
        again = await register_client.post(
            "/api/v1/eregister/observations", json=record
        )
        assert again.status_code == 200, again.text
    listed = await register_client.get(
        "/api/v1/eregister/observations", params={"station_id": cl1_import.STATION_ID}
    )
    assert len(listed.json()["observations"]) == 2


def _issue(code: str, field: str) -> SynopValidationIssue:
    return SynopValidationIssue(
        field=field, code=code, message=f"old {code}", severity="warning"
    )


def test_sheet_gaps_become_one_note_listing_what_the_sheet_lacks() -> None:
    keep = _issue("group_909_without_rainfall", "s3_group_909")
    merged = cl1_import.merge_sheet_gaps(
        [
            _issue("missing_station_pressure", "station_pressure"),
            keep,
            _issue("missing_pressure_change_24h", "s3_baro_change_24h"),
            _issue("rainfall_omitted_at_main_hour", "precip_indicator"),
            _issue("missing_txtn", "s3_max_temp"),
        ]
    )
    assert merged[0] == keep
    assert [issue.code for issue in merged] == [
        "group_909_without_rainfall",
        "not_in_source",
    ]
    assert merged[1].message == (
        "Not in the hourly sheet this hour was imported from, so left blank: "
        "station pressure, 24-hour pressure change, rainfall and maximum and minimum "
        "temperatures."
    )


def test_rows_without_sheet_gaps_are_untouched() -> None:
    issues = [_issue("group_909_without_rainfall", "s3_group_909")]
    assert cl1_import.merge_sheet_gaps(issues) == issues


def test_only_the_importers_own_notes_count_as_imported() -> None:
    assert cl1_import.is_imported(f"{cl1_import.IMPORT_NOTE_PREFIX}, row 4")
    assert not cl1_import.is_imported("Keyed by the observer")
    assert not cl1_import.is_imported(None)
