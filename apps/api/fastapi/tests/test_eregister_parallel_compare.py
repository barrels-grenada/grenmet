"""Hour-by-hour comparison of the 78958 parallel run (#4227). Rows are made up."""

import csv
import io
import json
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from scripts import compare_parallel_run
from src.eregister import parallel_compare
from tests.test_eregister_cl1_import import HEADER, cells

HOUR = datetime(2027, 1, 4, 16, tzinfo=UTC)  # 12 local standard time + 4 h


def sheet(*rows: list[str]) -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(HEADER)
    writer.writerows(rows)
    return out.getvalue()


def row(**changes: object) -> list[str]:
    return cells(c0=2027, c1=1, c2=4, c3=12, **changes)


def export_row(fields: dict[str, str], at: str = "2027-01-04T16:00:00Z") -> dict:
    return {
        "station_id": "78958",
        "kind": "SYNOP",
        "observed_at": at,
        "state": "accepted",
        "fields": fields,
    }


def matching_fields() -> dict[str, str]:
    old, _ = parallel_compare.old_hours(sheet(row()))
    return dict(old[HOUR])


def test_identical_hour_has_no_difference() -> None:
    old, unreadable = parallel_compare.old_hours(sheet(row()))
    new = parallel_compare.new_hours([export_row(matching_fields())])
    result = parallel_compare.compare(old, new)
    assert unreadable == []
    assert result.differences == []
    assert (result.hours_compared, result.hours_matching) == (1, 1)


def test_a_different_value_is_listed_with_both_values() -> None:
    old, _ = parallel_compare.old_hours(sheet(row()))
    fields = matching_fields() | {"wind_speed": "12"}
    result = parallel_compare.compare(
        old, parallel_compare.new_hours([export_row(fields)])
    )
    (diff,) = result.differences
    assert (diff.element, diff.old, diff.eregister) == ("wind_speed", "09", "12")
    assert diff.reason == parallel_compare.DIFFERENT
    assert result.hours_matching == 0


def test_leading_zeros_and_the_nested_workbook_do_not_count() -> None:
    old, _ = parallel_compare.old_hours(sheet(row()))
    fields = matching_fields() | {"wind_speed": "9"}
    new = parallel_compare.new_hours([export_row({"workbook": fields})])
    assert parallel_compare.compare(old, new).differences == []


def test_calculated_columns_allow_the_importer_tolerance() -> None:
    old = {HOUR: {"dew_point": "256", "relative_humidity": "77"}}
    close = {HOUR: {"dew_point": "258", "relative_humidity": "79"}}
    far = {HOUR: {"dew_point": "262", "relative_humidity": "83"}}
    assert parallel_compare.compare(old, close).differences == []
    assert [d.element for d in parallel_compare.compare(old, far).differences] == [
        "dew_point",
        "relative_humidity",
    ]


def test_missing_hours_and_blank_values_are_named() -> None:
    old, _ = parallel_compare.old_hours(sheet(row()))
    assert [d.reason for d in parallel_compare.compare(old, {}).differences] == [
        parallel_compare.ONLY_OLD
    ]
    assert [
        d.reason for d in parallel_compare.compare({}, {HOUR: {"x": "1"}}).differences
    ] == [parallel_compare.ONLY_NEW]
    blank = matching_fields() | {"visibility": ""}
    (diff,) = parallel_compare.compare(old, {HOUR: blank}).differences
    assert (diff.element, diff.reason) == ("visibility", parallel_compare.BLANK_NEW)


def test_window_limits_both_sides_and_unobserved_rows_are_skipped() -> None:
    zeros = cells(c0=2027, c1=1, c2=4, c3=13, c12=0, c13=0)
    old, _ = parallel_compare.old_hours(sheet(row(), zeros))
    assert list(old) == [HOUR]
    later = datetime(2027, 1, 5, tzinfo=UTC)
    assert parallel_compare.compare(old, {}, start=later).differences == []
    assert parallel_compare.compare(old, {}, end=HOUR).differences == []


DAY_START = datetime(2027, 1, 4, tzinfo=UTC)
DAY_END = datetime(2027, 1, 5, tzinfo=UTC)


def _records(hours: Iterable[int]) -> dict[datetime, dict[str, str]]:
    return {DAY_START + timedelta(hours=hour): matching_fields() for hour in hours}


def _january_from_excel(later: list[str]) -> str:
    """The month's sheet as Excel's "CSV UTF-8" writes it when 4 January UTC is over.

    A byte-order mark, Windows line ends, the values as the cells show them (the October
    2026 sheet's columns), and the rest of the month still to be filled in.
    """
    shown = [str(round(float(c))) if c[:1].isdigit() else c for c in row()[4:]]
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(HEADER)
    first = datetime(2027, 1, 1, tzinfo=timezone(timedelta(hours=-4)))
    for hour in range(31 * 24):
        at = first + timedelta(hours=hour)
        kept = shown if at < DAY_END else later
        writer.writerow([at.year, at.month, at.day, at.hour, *kept])
    return "\ufeff" + out.getvalue()


@pytest.mark.parametrize(
    "later",
    [
        [""] * 33,
        ["0"] * 33,
        [""] * 11 + ["#VALUE!", "#NUM!", "#DIV/0!"] + [""] * 19,
    ],
    ids=["still empty", "zeros", "formulas show an error"],
)
def test_a_month_in_progress_saved_by_excel_is_compared_for_its_utc_day(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], later: list[str]
) -> None:
    """A UTC day is the sheet's 20 to 23 of the evening before and 0 to 19 of the day."""
    old, unreadable = parallel_compare.old_hours(_january_from_excel(later))
    assert unreadable == []
    day = {at: dict(old[at]) for at in old if DAY_START <= at < DAY_END}
    assert len(day) == 24
    day[DAY_START + timedelta(hours=3)]["wind_speed"] = "12"  # 23:00 on 3 January
    hours = [export_row(fields, at.isoformat()) for at, fields in day.items()]
    sheet_file, export = tmp_path / "january.csv", tmp_path / "export.json"
    sheet_file.write_bytes(_january_from_excel(later).encode())
    export.write_text(json.dumps(hours), encoding="utf-8")
    args = ["--sheet", str(sheet_file), "--export", str(export)]
    args += ["--start", DAY_START.isoformat(), "--end", DAY_END.isoformat()]
    assert compare_parallel_run.main(args) == 1
    printed = capsys.readouterr().out.splitlines()
    assert printed[0].startswith(
        "Hours in both records: 24 of 24; identical: 23; differences: 1;"
        " sheet rows unreadable: 0;"
    )
    assert printed[1].startswith(
        "  2027-01-04T03:00Z wind_speed: excel='09' eregister='12'"
    )


def test_an_hour_in_neither_record_is_a_difference() -> None:
    """A missed observation is missed in both, so it must not read as a match."""
    records = _records(hour for hour in range(24) if hour != 6)
    result = parallel_compare.compare(records, records, start=DAY_START, end=DAY_END)
    (diff,) = result.differences
    assert diff.as_row() == [
        "2027-01-04T06:00Z",
        "-",
        "",
        "",
        parallel_compare.NEITHER,
    ]
    assert (result.hours_compared, result.hours_expected) == (23, 24)
    assert result.hours_matching == 23


def test_a_day_in_neither_record_lists_every_hour() -> None:
    result = parallel_compare.compare({}, {}, start=DAY_START, end=DAY_END)
    assert [d.reason for d in result.differences] == [parallel_compare.NEITHER] * 24
    assert (result.hours_compared, result.hours_expected) == (0, 24)


def test_a_full_day_has_no_difference_and_the_end_is_not_included() -> None:
    records = _records(range(24))
    result = parallel_compare.compare(records, records, start=DAY_START, end=DAY_END)
    assert result.differences == []
    assert (result.hours_compared, result.hours_expected) == (24, 24)


def test_without_a_period_a_gap_between_two_records_is_found() -> None:
    records = _records([3, 5])
    result = parallel_compare.compare(records, records)
    assert [(d.hour.hour, d.reason) for d in result.differences] == [
        (4, parallel_compare.NEITHER)
    ]


def test_a_period_in_another_zone_is_the_same_hours() -> None:
    """00 to 24 UTC written with the Grenada offset."""
    local = timezone(timedelta(hours=-4))
    records = _records(range(24))
    result = parallel_compare.compare(
        records,
        records,
        start=DAY_START.astimezone(local),
        end=DAY_END.astimezone(local),
    )
    assert result.differences == []
    assert result.hours_expected == 24


def _files(tmp_path: Path, old: str, rows: list[dict]) -> list[str]:
    old_file = tmp_path / "old.csv"
    old_file.write_text(old, encoding="utf-8")
    export = tmp_path / "export.json"
    export.write_text(json.dumps(rows), encoding="utf-8")
    return ["--sheet", str(old_file), "--export", str(export)]


def _period(start: str, end: str) -> list[str]:
    return ["--start", start, "--end", end]


#: The one hour of ``row()``.
ONE_HOUR = _period("2027-01-04T16:00:00Z", "2027-01-04T17:00:00Z")


@pytest.mark.parametrize(
    ("observed_at", "status", "message"),
    [
        ("2027-01-01", 2, "observed_at must include a UTC offset"),
        ("2027-01-01T00:00:00", 2, "observed_at must include a UTC offset"),
        ("2027-01-01T00:00:00Z", 0, "Hours in both records: 1 of 1; identical: 1"),
        (
            "2026-12-31T20:00:00-04:00",
            0,
            "Hours in both records: 1 of 1; identical: 1",
        ),
    ],
)
def test_trial_opening_hour_requires_an_explicit_instant(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    observed_at: str,
    status: int,
    message: str,
) -> None:
    opening_hour = datetime(2027, 1, 1, tzinfo=UTC)
    workbook = sheet(cells(c0=2026, c1=12, c2=31, c3=20))
    old, unreadable = parallel_compare.old_hours(workbook)
    assert unreadable == []
    exported = export_row(dict(old[opening_hour]), at=observed_at)
    args = _files(tmp_path, workbook, [exported])
    period = _period("2027-01-01T00:00:00Z", "2027-01-01T01:00:00Z")

    assert compare_parallel_run.main([*args, *period]) == status
    assert message in capsys.readouterr().out


def test_first_utc_day_compares_both_monthly_workbooks(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    start = datetime(2027, 1, 1, tzinfo=UTC)
    rollover = start + timedelta(hours=4)  # Midnight in Grenada.
    end = start + timedelta(days=1)
    fields = matching_fields()
    observed_at = [(start + timedelta(hours=h)).isoformat() for h in range(24)]
    export = [export_row(fields, at) for at in observed_at]
    december = sheet(*(cells(c0=2026, c1=12, c2=31, c3=h) for h in range(20, 24)))
    january = sheet(*(cells(c0=2027, c1=1, c2=1, c3=h) for h in range(20)))

    args = _files(tmp_path, december, export)
    assert (
        compare_parallel_run.main(
            [*args, *_period(start.isoformat(), rollover.isoformat())]
        )
        == 0
    )
    assert (
        "Hours in both records: 4 of 4; identical: 4; differences: 0"
        in capsys.readouterr().out
    )

    args = _files(tmp_path, january, export)
    assert (
        compare_parallel_run.main(
            [*args, *_period(rollover.isoformat(), end.isoformat())]
        )
        == 0
    )
    assert (
        "Hours in both records: 20 of 20; identical: 20; differences: 0"
        in capsys.readouterr().out
    )

    assert (
        compare_parallel_run.main([*args, *_period(start.isoformat(), end.isoformat())])
        == 1
    )
    summary, *differences = capsys.readouterr().out.splitlines()
    assert "Hours in both records: 20 of 24; identical: 20; differences: 4" in summary
    missing = [
        line.split()[0] for line in differences if parallel_compare.ONLY_NEW in line
    ]
    assert missing == [f"2027-01-01T{hour:02d}:00Z" for hour in range(4)]


def test_script_fails_a_period_with_an_hour_in_neither_record(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    period = _period("2027-01-04T16:00:00Z", "2027-01-04T18:00:00Z")
    assert compare_parallel_run.main([*args, *period]) == 1
    printed = capsys.readouterr().out
    assert "Hours in both records: 1 of 2; identical: 1; differences: 1" in printed
    assert "2027-01-04T17:00Z -: excel='' eregister=''" in printed
    assert parallel_compare.NEITHER in printed
    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 0


@pytest.mark.parametrize(
    ("observed", "reason"),
    [(False, parallel_compare.NEITHER), (True, parallel_compare.ONLY_OLD)],
)
def test_script_does_not_count_an_hour_that_one_record_lacks(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], observed: bool, reason: str
) -> None:
    args = _files(tmp_path, sheet(row()) if observed else sheet(), [])
    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 1
    printed = capsys.readouterr().out
    assert "Hours in both records: 0 of 1; identical: 0; differences: 1" in printed
    assert reason in printed


@pytest.mark.parametrize(
    "period",
    [
        [],
        ["--start", "2027-01-04T16:00:00Z"],
        ["--end", "2027-01-04T17:00:00Z"],
        _period("2027-01-04T16:30:00Z", "2027-01-04T18:00:00Z"),
        _period("2027-01-04T16:00:00Z", "2027-01-04T17:00:01Z"),
        # On the hour where it was written, half past in UTC.
        _period("2027-01-04T21:00:00+05:30", "2027-01-04T17:00:00Z"),
        _period("2027-01-05T00:00:00Z", "2027-01-04T00:00:00Z"),
        _period("2027-01-04T16:00:00Z", "2027-01-04T16:00:00Z"),
        _period("2027-01-04T16:00:00Z", "2028-01-05T17:00:00Z"),
    ],
)
def test_script_refuses_a_period_that_cannot_be_checked(
    tmp_path: Path, period: list[str]
) -> None:
    args = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    with pytest.raises(SystemExit) as refused:
        compare_parallel_run.main([*args, *period])
    assert refused.value.code == 2


@pytest.mark.parametrize(
    ("changes", "element"),
    [
        ({"c8": "x"}, "visibility"),
        # Not compared itself, but without it the sheet's weather is not coded.
        ({"c9": "x"}, "station_wx_indicator"),
        ({"c22": 0, "c23": "nan"}, "s3_layer1_form"),
        ({"c22": 0, "c23": 0, "c24": "inf"}, "s3_layer1_height"),
        ({"c24": -30}, "s3_layer1_height"),
        ({"c24": 99999}, "s3_layer1_height"),
        ({"c10": 120}, "present_wx"),
        ({"c36": "x"}, "s3_group_909"),
        ({"c36": 120}, "s3_group_909"),
        # Never rounded to the code that eRegister holds.
        ({"c7": 9.4}, "wind_speed"),
        ({"c13": 302.4}, "air_temp"),
        ({"c36": 0.4}, "s3_group_909"),
        ({"c22": 0, "c23": 7.6}, "s3_layer1_form"),
        # A layer without an amount is no layer for the importer.
        ({"c22": "", "c23": "x"}, "s3_layer1_form"),
        ({"c22": 0, "c24": "x"}, "s3_layer1_height"),
    ],
)
def test_an_old_cell_that_cannot_be_read_is_never_a_match(
    changes: dict[str, object], element: str
) -> None:
    """eRegister holds what the sheet seems to say, so the two would look equal."""
    old, unreadable = parallel_compare.old_hours(sheet(row(**changes)))
    assert unreadable == []
    fields = {
        k: "" if v == parallel_compare.UNREADABLE else v for k, v in old[HOUR].items()
    }
    result = parallel_compare.compare(
        old, parallel_compare.new_hours([export_row(fields)])
    )
    (diff,) = result.differences
    assert (diff.element, diff.old) == (element, parallel_compare.UNREADABLE)
    assert (result.hours_compared, result.hours_matching) == (1, 0)


@pytest.mark.parametrize("indicator", [1, 2, 4, 0, ""])
@pytest.mark.parametrize("past", ["22.6", "nan", "x", 120])
def test_past_weather_that_is_no_code_makes_both_digits_unreadable(
    indicator: object, past: object
) -> None:
    """One cell holds W1 and W2, and 22.6 is never the 23 that eRegister may hold."""
    old, _ = parallel_compare.old_hours(sheet(row(c9=indicator, c11=past)))
    fields = dict(old[HOUR]) | {"past_wx_1": "2", "past_wx_2": "3"}
    found = parallel_compare.compare(
        old, parallel_compare.new_hours([export_row(fields)])
    ).differences
    assert [(d.element, d.old, d.eregister) for d in found] == [
        ("past_wx_1", parallel_compare.UNREADABLE, "2"),
        ("past_wx_2", parallel_compare.UNREADABLE, "3"),
    ]


@pytest.mark.parametrize(("pressure", "dry_bulb"), [("nan", 0), (0, "inf"), ("x", "")])
def test_an_unreadable_row_is_in_the_comparison_in_both_row_orders(
    pressure: object, dry_bulb: object
) -> None:
    unread = row(c12=pressure, c13=dry_bulb)
    for rows in ([unread, row()], [row(), unread]):
        twice: list[datetime] = []
        old, _ = parallel_compare.old_hours(sheet(*rows), duplicates=twice)
        assert twice == [HOUR]
        assert (parallel_compare.UNREADABLE in old[HOUR].values()) is (
            rows[0] is unread
        )


def test_a_height_a_hair_above_the_highest_code_is_that_code() -> None:
    old, _ = parallel_compare.old_hours(sheet(row(c24="2100.000021")))
    assert old[HOUR]["s3_layer1_height"] == "88"


def test_an_unreadable_cell_is_shown_beside_the_value_in_eregister() -> None:
    old, _ = parallel_compare.old_hours(sheet(row(c8="x")))
    new = parallel_compare.new_hours([export_row(matching_fields())])
    (diff,) = parallel_compare.compare(old, new).differences
    assert (diff.old, diff.eregister) == (parallel_compare.UNREADABLE, "67")


@pytest.mark.parametrize("changes", [{"c24": ""}, {"c9": "", "c10": 0, "c11": 0}])
def test_an_empty_cell_that_hides_nothing_is_a_match(
    changes: dict[str, object],
) -> None:
    """A layer without a height, and no indicator when there is no weather."""
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    new = parallel_compare.new_hours([export_row(dict(old[HOUR]))])
    assert parallel_compare.compare(old, new).differences == []


@pytest.mark.parametrize(
    ("changes", "elements"),
    [
        ({"c9": 4, "c10": 61, "c11": 0}, ["present_wx"]),
        ({"c9": 3, "c10": 61, "c11": 62}, ["present_wx", "past_wx_1", "past_wx_2"]),
        ({"c9": "", "c10": 61, "c11": 0}, ["present_wx"]),
        ({"c36": 30}, ["s3_group_909"]),
        ({"c22": 0, "c23": 8, "c24": 48}, ["s3_layer1_form", "s3_layer1_height"]),
        ({"c22": "", "c23": 0, "c24": 48}, ["s3_layer1_form", "s3_layer1_height"]),
        # Weather of significance beside an indicator that says "omitted" (12.2.6.2).
        ({"c9": 2, "c10": 4, "c11": 0}, ["present_wx"]),
        ({"c9": 2, "c10": 0, "c11": 32}, ["past_wx_1", "past_wx_2"]),
        ({"c9": 2, "c10": 0, "c11": 23}, ["past_wx_1", "past_wx_2"]),
        # The indicator says "included", so also codes without significance count.
        ({"c9": 4, "c10": 2, "c11": 22}, ["present_wx", "past_wx_1", "past_wx_2"]),
    ],
)
def test_what_only_the_sheet_holds_is_a_difference(
    changes: dict[str, object], elements: list[str]
) -> None:
    """The importer leaves these uncoded, so eRegister without them looked equal."""
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    fields = {k: "" if k in elements else v for k, v in old[HOUR].items()}
    new = parallel_compare.new_hours([export_row(fields)])
    found = parallel_compare.compare(old, new).differences
    assert [d.element for d in found] == elements
    assert {d.reason for d in found} == {parallel_compare.BLANK_NEW}
    # The same values in both records are a match.
    same = parallel_compare.new_hours([export_row(dict(old[HOUR]))])
    assert parallel_compare.compare(old, same).differences == []


def test_an_indicator_with_a_formula_remainder_still_says_included() -> None:
    """Past weather 00 beside indicator 4 is a report, so eRegister must hold it."""
    changes: dict[str, object] = {"c9": "4.0000000001", "c10": 0, "c11": 0}
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    assert old[HOUR]["station_wx_indicator"] == "4"
    fields = dict(old[HOUR]) | dict.fromkeys(parallel_compare.PLAIN_WEATHER, "")
    new = parallel_compare.new_hours([export_row(fields)])
    found = parallel_compare.compare(old, new).differences
    assert {d.element for d in found} == set(parallel_compare.PLAIN_WEATHER)


@pytest.mark.parametrize(
    ("element", "sheet_value", "register_value"),
    [("station_wx_indicator", 2, "3"), ("s3_group_909", 30, "90931")],
)
def test_the_weather_indicator_and_the_909_group_are_compared(
    element: str, sheet_value: int, register_value: str
) -> None:
    column = {"station_wx_indicator": "c9", "s3_group_909": "c36"}[element]
    changes: dict[str, object] = {"c10": 0, "c11": 0, column: sheet_value}
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    fields = dict(old[HOUR]) | {element: register_value}
    new = parallel_compare.new_hours([export_row(fields)])
    (diff,) = parallel_compare.compare(old, new).differences
    assert (diff.element, diff.reason) == (element, parallel_compare.DIFFERENT)


@pytest.mark.parametrize("indicator", [2, 3, 5, 6, "", 0])
@pytest.mark.parametrize(("present", "past"), [(0, 22), (3, 0), (2, 11), (0, 2)])
def test_weather_without_significance_that_the_sheet_notes_is_no_false_alarm(
    indicator: object, present: int, past: int
) -> None:
    """FM-12 leaves it out (12.2.6.2), and eRegister refuses it there."""
    changes: dict[str, object] = {"c9": indicator, "c10": present, "c11": past}
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    fields = dict(old[HOUR]) | dict.fromkeys(parallel_compare.PLAIN_WEATHER, "")
    fields["station_wx_indicator"] = str(indicator or 2)
    new = parallel_compare.new_hours([export_row(fields)])
    result = parallel_compare.compare(old, new)
    assert result.differences == []
    assert result.hours_matching == 1
    noted = [d for d in result.passed if d.element in parallel_compare.PLAIN_WEATHER]
    assert noted
    assert {d.reason for d in noted} == {parallel_compare.PASSED_PLAIN_WEATHER}
    # What eRegister does hold is still compared.
    other = parallel_compare.new_hours([export_row(fields | {"present_wx": "61"})])
    (diff,) = parallel_compare.compare(old, other).differences
    assert diff.element == "present_wx"


@pytest.mark.parametrize("indicator", ["", 0])
def test_a_sheet_without_a_weather_indicator_is_no_false_alarm(
    indicator: object,
) -> None:
    changes: dict[str, object] = {"c9": indicator, "c10": 0, "c11": 0}
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    fields = dict(old[HOUR]) | {"station_wx_indicator": "2"}
    new = parallel_compare.new_hours([export_row(fields)])
    assert parallel_compare.compare(old, new).differences == []


def test_a_row_that_is_not_accepted_does_not_count() -> None:
    old, _ = parallel_compare.old_hours(sheet(row()))
    draft = export_row(matching_fields()) | {"state": "draft"}
    new = parallel_compare.new_hours([draft])
    (diff,) = parallel_compare.compare(old, new).differences
    assert diff.reason == parallel_compare.ONLY_OLD


@pytest.mark.parametrize("sheet_indicator", ["", 0, 2])
@pytest.mark.parametrize("register_indicator", ["1", "4", "7", ""])
def test_weather_may_not_be_missing_unless_eregister_says_it_is_omitted(
    sheet_indicator: object, register_indicator: str
) -> None:
    changes: dict[str, object] = {"c9": sheet_indicator, "c10": 2, "c11": 22}
    old, _ = parallel_compare.old_hours(sheet(row(**changes)))
    fields = dict(old[HOUR]) | dict.fromkeys(parallel_compare.PLAIN_WEATHER, "")
    fields["station_wx_indicator"] = register_indicator
    new = parallel_compare.new_hours([export_row(fields)])
    found = {d.element for d in parallel_compare.compare(old, new).differences}
    assert found >= set(parallel_compare.PLAIN_WEATHER)


def test_what_a_rule_let_pass_is_shown_and_reported(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A pass by a rule is never silent: a reviewer can see it and object."""
    plain = sheet(row(c9=2, c10=0, c11=22))
    old, _ = parallel_compare.old_hours(plain)
    dew = str(int(old[HOUR]["dew_point"]) + 2)
    fields = dict(old[HOUR]) | {"past_wx_1": "", "past_wx_2": "", "dew_point": dew}
    files = _files(tmp_path, plain, [export_row(fields)])
    report = tmp_path / "report.csv"
    assert compare_parallel_run.main([*files, *ONE_HOUR, "--report", str(report)]) == 0
    printed = capsys.readouterr().out
    assert "identical: 1; differences: 0" in printed
    assert (
        "past_wx_1: excel='2' eregister='' "
        f"({parallel_compare.PASSED_PLAIN_WEATHER}); hours: 1" in printed
    )
    assert f"dew_point ({parallel_compare.PASSED_TOLERANCE}); hours: 1" in printed
    written = report.read_text(encoding="utf-8")
    assert written.count(parallel_compare.PASSED_PLAIN_WEATHER) == 2
    assert written.count(parallel_compare.PASSED_TOLERANCE) == 1
    # A sheet without an indicator is named too.
    bare = sheet(row(c9="", c10=0, c11=0))
    old, _ = parallel_compare.old_hours(bare)
    fields = dict(old[HOUR]) | {"station_wx_indicator": "2"}
    files = _files(tmp_path, bare, [export_row(fields)])
    assert compare_parallel_run.main([*files, *ONE_HOUR]) == 0
    assert parallel_compare.PASSED_NO_INDICATOR in capsys.readouterr().out


@pytest.mark.parametrize("beside_the_hour", [True, False])
def test_an_accepted_row_that_is_not_on_the_hour_is_listed(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], beside_the_hour: bool
) -> None:
    off = export_row(matching_fields() | {"air_temp": "0999"}, "2027-01-04T16:59:00Z")
    rows = [export_row(matching_fields())] if beside_the_hour else []
    files = _files(tmp_path, sheet(row()), [*rows, off])
    period = _period("2027-01-04T16:00:00Z", "2027-01-04T17:00:00Z")
    assert compare_parallel_run.main([*files, *period]) == 1
    printed = capsys.readouterr().out
    assert parallel_compare.OFF_HOUR in printed
    assert "16:59:00Z" in printed
    assert "identical: 0" in printed
    assert (parallel_compare.ONLY_OLD in printed) is not beside_the_hour
    # Outside the period it is another day's business.
    later = _period("2027-01-04T17:00:00Z", "2027-01-04T18:00:00Z")
    compare_parallel_run.main([*files, *later])
    assert parallel_compare.OFF_HOUR not in capsys.readouterr().out


def test_an_export_row_without_a_readable_time_exits_with_2(tmp_path: Path) -> None:
    files = _files(tmp_path, sheet(row()), [export_row(matching_fields(), "soon")])
    period = _period("2027-01-04T16:00:00Z", "2027-01-04T17:00:00Z")
    assert compare_parallel_run.main([*files, *period]) == 2


def test_the_report_never_overwrites_a_record(tmp_path: Path) -> None:
    files = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    period = _period("2027-01-04T16:00:00Z", "2027-01-04T17:00:00Z")
    link = tmp_path / "another-name.csv"
    link.hardlink_to(files[1])
    for name in (files[1], files[3], str(link)):
        before = Path(name).read_bytes()
        with pytest.raises(SystemExit) as stop:
            compare_parallel_run.main([*files, *period, "--report", name])
        assert stop.value.code == 2
        assert Path(name).read_bytes() == before


def test_a_time_outside_the_calendar_exits_with_2(tmp_path: Path) -> None:
    files = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    period = _period("0001-01-01T00:00:00+14:00", "2027-01-04T17:00:00Z")
    with pytest.raises(SystemExit) as stop:
        compare_parallel_run.main([*files, *period])
    assert stop.value.code == 2


def test_unreadable_old_row_is_reported() -> None:
    bad = cells(c0="x")
    _, unreadable = parallel_compare.old_hours(sheet(bad))
    assert unreadable == ["sheet row 2"]


def test_script_exit_status_and_report(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    old = tmp_path / "old.csv"
    old.write_text(sheet(row()), encoding="utf-8")
    export = tmp_path / "export.json"
    report = tmp_path / "report.csv"
    export.write_text(json.dumps([export_row(matching_fields())]), encoding="utf-8")
    args = ["--sheet", str(old), "--export", str(export), "--report", str(report)]
    args += ONE_HOUR
    assert compare_parallel_run.main(args) == 0
    export.write_text(
        json.dumps([export_row(matching_fields() | {"msl_pressure": "0150"})]),
        encoding="utf-8",
    )
    assert compare_parallel_run.main(args) == 1
    assert "msl_pressure" in report.read_text(encoding="utf-8")
    assert "excel='0140' eregister='0150'" in capsys.readouterr().out
    export.write_text("{}", encoding="utf-8")
    assert compare_parallel_run.main(args) == 2


def test_duplicate_hours_are_their_own_difference() -> None:
    old_dup: list[datetime] = []
    new_dup: list[datetime] = []
    old, _ = parallel_compare.old_hours(sheet(row(), row()), duplicates=old_dup)
    new = parallel_compare.new_hours(
        [export_row(matching_fields()), export_row(matching_fields())], new_dup
    )
    result = parallel_compare.compare(
        old, new, old_duplicates=old_dup, new_duplicates=new_dup
    )
    assert [d.reason for d in result.differences] == [parallel_compare.DUPLICATE] * 2
    assert result.hours_matching == 0


def test_an_export_of_another_station_is_refused() -> None:
    other = export_row(matching_fields()) | {"station_id": "78954"}
    with pytest.raises(ValueError, match="78954"):
        parallel_compare.new_hours([other])


@pytest.mark.parametrize("field", ["station_id", "kind", "state"])
@pytest.mark.parametrize("blank", [False, True], ids=["omitted", "blank"])
def test_script_refuses_export_missing_record_fields(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], field: str, blank: bool
) -> None:
    incomplete = export_row(matching_fields())
    if blank:
        incomplete[field] = " "
    else:
        del incomplete[field]
    args = _files(tmp_path, sheet(row()), [incomplete])

    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 2
    assert f"Export row 1 is missing {field}" in capsys.readouterr().out


def test_short_sheet_row_exits_with_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = _files(tmp_path, sheet(row()[:10]), [])
    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 2
    assert "row 2 has 10" in capsys.readouterr().out


def test_a_cell_that_the_import_only_warns_about_can_be_read() -> None:
    """A pressure of 0 and a height between two codes are values, not unreadable."""
    [hour] = parallel_compare.old_hours(sheet(row(c12=0, c24=46)))[0].values()
    assert hour["msl_pressure"] == "0000"
    assert hour["s3_layer1_height"] == "15"


@pytest.mark.parametrize("cell", ["inf", "nan", "1e999"])
def test_a_cell_that_is_no_number_is_listed_and_does_not_stop_the_day(
    tmp_path: Path, cell: str
) -> None:
    args = _files(tmp_path, sheet(row(c12=cell)), [export_row(matching_fields())])
    report = tmp_path / "report.csv"
    assert compare_parallel_run.main([*args, *ONE_HOUR, "--report", str(report)]) == 1
    [_header, line] = report.read_text(encoding="utf-8").splitlines()
    assert parallel_compare.UNREADABLE in line


def test_a_file_problem_exits_with_2_and_shows_no_folder(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The output is pasted in a public issue, and a folder can hold a user name."""
    args = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    missing = ["--report", str(tmp_path / "missing" / "r.csv")]
    assert compare_parallel_run.main([*args, *ONE_HOUR, *missing]) == 2
    (tmp_path / "old.csv").unlink()
    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 2
    out = capsys.readouterr().out
    assert "Cannot write r.csv" in out
    assert "Cannot read old.csv" in out
    assert str(tmp_path) not in out


def test_the_summary_names_the_period(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = _files(tmp_path, sheet(row()), [export_row(matching_fields())])
    assert compare_parallel_run.main([*args, *ONE_HOUR]) == 0
    first = capsys.readouterr().out.splitlines()[0]
    assert first.endswith("period: 2027-01-04T16:00Z to 2027-01-04T17:00Z")


def test_report_cells_that_look_like_formulas_are_quoted(tmp_path: Path) -> None:
    assert compare_parallel_run._safe("=1+1") == "'=1+1"
    assert compare_parallel_run._safe("-5") == "-5"
    assert compare_parallel_run._safe("+1.5") == "+1.5"
    assert compare_parallel_run._safe("-") == "-"
    assert compare_parallel_run._safe("-1+2") == "'-1+2"
    assert compare_parallel_run._safe("@x") == "'@x"
    assert compare_parallel_run._safe("0140") == "0140"
    old = tmp_path / "old.csv"
    old.write_text(sheet(row()), encoding="utf-8")
    export = tmp_path / "export.json"
    fields = matching_fields() | {"present_wx": "=cmd"}
    export.write_text(json.dumps([export_row(fields)]), encoding="utf-8")
    report = tmp_path / "r.csv"
    args = ["--sheet", str(old), "--export", str(export), "--report", str(report)]
    args += ONE_HOUR
    assert compare_parallel_run.main(args) == 1
    assert "'=cmd" in report.read_text(encoding="utf-8")


def test_export_item_that_is_not_an_object_exits_with_2(tmp_path: Path) -> None:
    old = tmp_path / "old.csv"
    old.write_text(sheet(row()), encoding="utf-8")
    export = tmp_path / "export.json"
    export.write_text("[1]", encoding="utf-8")
    args = ["--sheet", str(old), "--export", str(export), *ONE_HOUR]
    assert compare_parallel_run.main(args) == 2
