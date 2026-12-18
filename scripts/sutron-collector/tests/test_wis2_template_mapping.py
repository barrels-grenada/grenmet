"""Pin the automatic-station CSV against the wis2box csv2bufr template (#1313).

The Sutron CSV is SURFACE's native format (symbols, SI-ish station units).
SURFACE's publisher turns it into the wis2box CSV read by the vendored
``Surface-RA-IV-100`` template. This table lists, per Sutron tag, the wis2box
column it ends up in and the unit change SURFACE must make. The conversion code
lives in SURFACE (not in this repository), so the test pins what we can check
here: every mapped tag exists, every target column is a real column of the
vendored template, and the unmapped tags are the documented gaps.

Note: the official "AWS template" of WMO-RAF ``adl`` was not readable when this
was written; see ``docs/internal/wis2-automatic-station-csv-check.md``.
"""

import json
from pathlib import Path

from sutron_collector.surface_export import SUTRON_TO_SURFACE

REPO = Path(__file__).resolve().parents[3]
TEMPLATE = REPO / "scripts" / "wis2-setup" / "Surface-RA-IV-100.json"

# Sutron tag -> (wis2box column, SURFACE unit, wis2box unit)
EXPECTED: dict[str, tuple[str, str, str]] = {
    "AT": ("air_temperature", "degC", "K"),
    "ATMIN": ("minimum_air_temperature", "degC", "K"),
    "ATMAX": ("maximum_air_temperature", "degC", "K"),
    "DP": ("dewpoint_temperature", "degC", "K"),
    "RH": ("relative_humidity", "%", "%"),
    "RAIN": ("total_precipitation_1_hour", "mm", "kg m-2"),
    "WSA": ("wind_speed", "m/s", "m/s"),
    "WDA": ("wind_direction", "deg", "deg"),
    "GUST": ("maximum_wind_gust_speed_10_minutes", "m/s", "m/s"),
    "BARO": ("station_pressure", "hPa", "Pa"),
    "QNH": ("msl_pressure", "hPa", "Pa"),
}

# Tags with no column in the template: kept in SURFACE only, by design.
NOT_PUBLISHED = {"WSI", "WDI", "GUSTDIR", "QFE", "QFF", "BATTERY"}


def template_columns() -> set[str]:
    template = json.loads(TEMPLATE.read_text())
    return {
        item["value"].removeprefix("data:")
        for item in template["data"]
        if item["value"].startswith("data:")
    }


def test_every_sutron_tag_is_published_or_documented_as_not() -> None:
    assert set(EXPECTED) | NOT_PUBLISHED == set(SUTRON_TO_SURFACE)
    assert not set(EXPECTED) & NOT_PUBLISHED


def test_target_columns_exist_in_the_vendored_template() -> None:
    columns = template_columns()
    missing = {tag: col for tag, (col, _, _) in EXPECTED.items() if col not in columns}
    assert missing == {}


def test_unpublished_tags_have_no_template_column() -> None:
    columns = template_columns()
    assert not columns & {"battery", "qfe_pressure", "wind_gust_direction"}


def test_pressure_and_temperature_units_change_for_wis2() -> None:
    changed = {tag for tag, (_, ours, theirs) in EXPECTED.items() if ours != theirs}
    assert {"AT", "ATMIN", "ATMAX", "DP", "BARO", "QNH", "RAIN"} == changed
