"""Hour-by-hour comparison of the 78958 parallel run (#4227). Rows are made up."""

import csv
import io
import json
from datetime import UTC, datetime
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
    return {"kind": "SYNOP", "observed_at": at, "state": "accepted", "fields": fields}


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
    assert parallel_compare.compare(old, {}, start=later).hours_compared == 0
    assert parallel_compare.compare(old, {}, end=HOUR).hours_compared == 0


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
    args = ["--old", str(old), "--export", str(export), "--report", str(report)]
    assert compare_parallel_run.main(args) == 0
    export.write_text(
        json.dumps([export_row(matching_fields() | {"msl_pressure": "0150"})]),
        encoding="utf-8",
    )
    assert compare_parallel_run.main(args) == 1
    assert "msl_pressure" in report.read_text(encoding="utf-8")
    assert "old='0140' eregister='0150'" in capsys.readouterr().out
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


def test_short_sheet_row_exits_with_2(tmp_path: Path) -> None:
    old = tmp_path / "old.csv"
    old.write_text(sheet(row()[:10]), encoding="utf-8")
    export = tmp_path / "export.json"
    export.write_text("[]", encoding="utf-8")
    assert compare_parallel_run.main(["--old", str(old), "--export", str(export)]) == 2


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
    args = ["--old", str(old), "--export", str(export), "--report", str(report)]
    assert compare_parallel_run.main(args) == 1
    assert "'=cmd" in report.read_text(encoding="utf-8")


def test_export_item_that_is_not_an_object_exits_with_2(tmp_path: Path) -> None:
    old = tmp_path / "old.csv"
    old.write_text(sheet(row()), encoding="utf-8")
    export = tmp_path / "export.json"
    export.write_text("[1]", encoding="utf-8")
    assert compare_parallel_run.main(["--old", str(old), "--export", str(export)]) == 2
