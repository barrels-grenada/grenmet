"""Hour-by-hour comparison of the 78958 parallel run (#4227).

During the two-week run each hour is in three records: the paper register, the Excel sheet
(the monthly hourly sheet, "CL1") and eRegister. Two of them can be read as a file: the
Excel sheet, saved as CSV, and eRegister (``GET /api/v1/eregister/export``, JSON).
This module lines the two up per UTC hour and lists every difference as one line:
hour, element, both values and a reason. An hour of the period that neither record
holds is a difference too, so a missed observation never reads as a match (#3041).
Pure functions: no I/O and no database;
``scripts/compare_parallel_run.py`` reads the files and writes the report.

Only elements both records hold are compared (the sheet has no rainfall, gust,
extremes or tendency). Coded elements must match exactly after leading zeros are
ignored; the sheet's own calculated dew point and humidity may differ from the
register's formula by the same tolerance the importer uses.
"""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

from . import cl1_import, sheet_rows
from .schemas import SynopValidationIssue

#: Coded elements compared exactly.
EXACT_ELEMENTS = (
    "wind_indicator",
    "wind_dir",
    "wind_speed",
    "visibility",
    "total_cloud",
    "air_temp",
    "wet_bulb",
    "msl_pressure",
    "station_wx_indicator",
    "present_wx",
    "past_wx_1",
    "past_wx_2",
    "low_cloud_amount",
    "low_cloud_type",
    "mid_cloud_type",
    "high_cloud_type",
    "s3_layer1_amount",
    "s3_layer1_form",
    "s3_layer1_height",
    "s3_layer2_amount",
    "s3_layer2_form",
    "s3_layer2_height",
    "s3_layer3_amount",
    "s3_layer3_form",
    "s3_layer3_height",
    "s3_layer4_amount",
    "s3_layer4_form",
    "s3_layer4_height",
    "s3_group_909",
)
#: Weather indicators that say the weather group is in the report (Code table 1860).
WEATHER_INCLUDED = (1, 4, 7)
#: The ones that say it is left out.
WEATHER_OMITTED = (2, 3, 5, 6)
#: The highest code of each weather element that is "without significance" (WMO-No. 306
#: Vol. I.1, 12.2.6.2). When nothing is above them the weather group is left out.
PLAIN_WEATHER = {"present_wx": 3, "past_wx_1": 2, "past_wx_2": 2}
#: Calculated elements with the largest gap still counted as the same observation
#: (dew point in tenths of a degree, humidity in percent).
TOLERANCES = {
    "dew_point": round(cl1_import.DEW_POINT_TOLERANCE_C * 10),
    "relative_humidity": cl1_import.HUMIDITY_TOLERANCE_PERCENT,
}
ELEMENTS = (*EXACT_ELEMENTS, *TOLERANCES)

ONLY_OLD = "recorded in the Excel sheet, not accepted in eRegister"
ONLY_NEW = "accepted in eRegister, not recorded in the Excel sheet"
NEITHER = "not recorded in the Excel sheet, not accepted in eRegister"
DIFFERENT = "values differ"
DUPLICATE = "more than one record for this hour (first one used)"
OFF_HOUR = "accepted in eRegister at a time that is not on the hour"
BLANK_OLD = "the Excel sheet has no value"
BLANK_NEW = "eRegister has no value"
#: Why two values that are not the same are no difference. Listed beside the
#: differences, so that a reviewer sees each one and can object.
PASSED_PLAIN_WEATHER = (
    "not counted: weather without significance (WMO-No. 306, 12.2.6.2)"
)
PASSED_NO_INDICATOR = "not counted: the Excel sheet has no weather indicator"
PASSED_TOLERANCE = "not counted: calculated value within the tolerance"
#: Stands for a sheet cell that holds something else than a value, so it never reads
#: as blank.
UNREADABLE = "(cannot be read)"


@dataclass(frozen=True)
class Difference:
    hour: datetime
    element: str
    old: str
    eregister: str
    reason: str

    def as_row(self) -> list[str]:
        return [
            self.hour.strftime("%Y-%m-%dT%H:%MZ"),
            self.element,
            self.old,
            self.eregister,
            self.reason,
        ]


REPORT_HEADER = ["hour_utc", "element", "excel_sheet", "eregister", "reason"]


@dataclass(frozen=True)
class Comparison:
    differences: list[Difference]
    #: Hours both records hold.
    hours_compared: int
    hours_matching: int
    #: Every hour of the period, recorded or not.
    hours_expected: int
    #: What a rule let pass: both values, and the rule as the reason.
    passed: list[Difference]


def _clean(value: object) -> str:
    return "" if value is None else str(value).strip()


def _normal(value: str) -> str:
    """Leading zeros and a trailing ``.0`` do not make a different value."""
    text = value.removesuffix(".0")
    stripped = text.lstrip("0")
    return stripped or ("0" if text else "")


def _number(value: str) -> float | None:
    try:
        return float(value)
    except ValueError:
        return None


def _fields(row: Mapping[str, Any]) -> Mapping[str, Any]:
    fields = row.get("fields")
    if not isinstance(fields, Mapping):
        return {}
    nested = fields.get("workbook")
    return nested if isinstance(nested, Mapping) else fields


def _moment(value: object) -> datetime:
    """The UTC time of an export row; an unreadable one raises ``ValueError``."""
    if isinstance(value, datetime):
        moment = value
    else:
        try:
            moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            raise ValueError("An export row has no readable observed_at.") from None
    if moment.utcoffset() is None:
        raise ValueError("An export row's observed_at must include a UTC offset.")
    return moment.astimezone(UTC)


def _floor(moment: datetime) -> datetime:
    return moment.replace(minute=0, second=0, microsecond=0)


def _left_out(cells: Sequence[str], coded: Mapping[str, str]) -> dict[str, str]:
    """What the sheet holds but the importer does not code, so that it is compared.

    That is the weather beside an indicator other than 1, and the form and height of a
    cloud layer without an amount. A zero there means nothing was recorded, except for
    weather that the indicator says is included, and for a layer's form 0 (cirrus)
    beside a height. A cell that holds no code is left to ``_unreadable``, never rounded.
    """
    found: dict[str, str] = {}
    indicator = cl1_import.whole_number(cells[cl1_import.WEATHER_INDICATOR])
    included = indicator in WEATHER_INCLUDED
    present = cl1_import.whole_number(cells[cl1_import.PRESENT_WEATHER])
    if present or (included and present is not None):
        found["present_wx"] = f"{present:02d}"
    past = cl1_import.whole_number(cells[cl1_import.PAST_WEATHER])
    if past or (included and past is not None):
        digits = f"{past:02d}"
        found |= {"past_wx_1": digits[0], "past_wx_2": digits[1]}
    for n, (_, form_column, height_column) in enumerate(
        cl1_import.LAYER_COLUMNS, start=1
    ):
        form = cl1_import.whole_number(cells[form_column])
        height = cl1_import.finite_number(cells[height_column])
        if form or (form is not None and height):
            found[f"s3_layer{n}_form"] = str(form)
        if height:
            found[f"s3_layer{n}_height"] = cl1_import.height_code(height)
    return {name: value for name, value in found.items() if not coded.get(name)}


def _rightly_omitted(old: Mapping[str, str], new: Mapping[str, str]) -> bool:
    """The sheet notes weather that a report leaves out, so eRegister has none.

    That is so when eRegister's indicator says the group is omitted, the sheet's does
    not say it is included, and no code is of significance (12.2.6.1 to 12.2.6.3). A
    sheet can still note such codes (W1W2 22 beside ix 2), and eRegister refuses them
    there.
    """
    if _number(old.get("station_wx_indicator", "")) in WEATHER_INCLUDED:
        return False
    if _number(new.get("station_wx_indicator", "")) not in WEATHER_OMITTED:
        return False
    codes = {name: _number(old.get(name) or "0") for name in PLAIN_WEATHER}
    return all(
        code is not None and code <= PLAIN_WEATHER[name] for name, code in codes.items()
    )


def _unreadable(
    cells: Sequence[str], issues: Sequence[SynopValidationIssue]
) -> dict[str, str]:
    """``UNREADABLE`` for each field whose sheet cell holds something else than a value.

    The importer does not read the form and height of a layer without an amount, so
    those cells are read here. It names that layer, and one with an empty height: both
    are incomplete records, not unreadable ones, and are compared as they are. Past
    weather is one cell for two fields, W1 and W2, and the importer names the first.
    A warning is about a value that was read.
    """
    fields = {
        i.field
        for i in issues
        if i.severity == "error" and i.code != cl1_import.INCOMPLETE_LAYER
    }
    if "past_wx_1" in fields:
        fields.add("past_wx_2")
    columns: dict[str, int] = {}
    for n, (_, form, height) in enumerate(cl1_import.LAYER_COLUMNS, start=1):
        columns |= {f"s3_layer{n}_form": form, f"s3_layer{n}_height": height}
    for name, column in columns.items():
        cell = _clean(cells[column])
        if not cell:
            fields.discard(name)
            continue
        if name.endswith("_height"):
            value = cl1_import.finite_number(cell)
            if value is None or not cl1_import.is_sheet_height(value):
                fields.add(name)
        elif cl1_import.whole_number(cell) is None:
            fields.add(name)
    return dict.fromkeys(fields, UNREADABLE)


def old_hours(
    sheet: str,
    utc_offset_hours: int = cl1_import.UTC_OFFSET_HOURS,
    duplicates: list[datetime] | None = None,
) -> tuple[dict[datetime, dict[str, str]], list[str]]:
    """The Excel sheet by UTC hour, and a line for every sheet row that cannot be read.

    A short row raises ``Cl1FormatError``. An hour with two rows keeps the first and is
    appended to ``duplicates``.

    A row of zeros (hour not observed) is neither: it is absent from the hours. A cell
    that cannot be read is kept as ``UNREADABLE``, so it is always a difference.
    """
    zone = timezone(timedelta(hours=-utc_offset_hours))
    hours: dict[datetime, dict[str, str]] = {}
    unreadable: list[str] = []
    for number, cells in sheet_rows.read_sheet(sheet):
        report = cl1_import.convert_row(number, cells, zone)
        if report.observed_at in hours and duplicates is not None:
            duplicates.append(report.observed_at)
        elif report.workbook is not None and report.observed_at is not None:
            coded = {k: _clean(v) for k, v in report.workbook.model_dump().items()}
            hours[report.observed_at] = (
                coded | _left_out(cells, coded) | _unreadable(cells, report.issues)
            )
        elif report.status in ("unreadable", "blocked"):
            unreadable.append(f"sheet row {number}")
    return hours, unreadable


def new_hours(
    rows: Sequence[Mapping[str, Any]],
    duplicates: list[datetime] | None = None,
    station: str = cl1_import.STATION_ID,
    off_hour: list[datetime] | None = None,
) -> dict[datetime, dict[str, str]]:
    """eRegister's accepted SYNOP rows (the export) by UTC hour.

    The export must name the station, kind and state for every row. A missing
    field or a row of another station raises ``ValueError``. An hour with two rows
    keeps the first and is appended to ``duplicates``. Only accepted SYNOP rows count,
    and their observation times must include a UTC offset.
    An accepted row that is not on the hour is no hour's record either; its time is
    appended to ``off_hour`` so that it is still listed.
    """
    hours: dict[datetime, dict[str, str]] = {}
    for number, row in enumerate(rows, start=1):
        missing = [
            field
            for field in ("station_id", "kind", "state")
            if not _clean(row.get(field))
        ]
        if missing:
            raise ValueError(f"Export row {number} is missing {', '.join(missing)}.")
        if _clean(row["station_id"]) != station:
            raise ValueError(
                f"The export holds station {row['station_id']!r}; "
                f"export station_id={station} only."
            )
        if row["kind"] != "SYNOP" or row["state"] != "accepted":
            continue
        moment = _moment(row.get("observed_at"))
        if moment != _floor(moment):
            if off_hour is not None:
                off_hour.append(moment)
        elif moment in hours:
            if duplicates is not None:
                duplicates.append(moment)
        else:
            hours[moment] = {k: _clean(v) for k, v in _fields(row).items()}
    return hours


def _passed_by(
    old: Mapping[str, str], new: Mapping[str, str], element: str, found: Difference
) -> str | None:
    """The rule that makes this no difference, or none."""
    if found.reason == PASSED_TOLERANCE:
        return PASSED_TOLERANCE
    # A sheet without an indicator says nothing about it; its weather, if any, is
    # compared.
    if element == "station_wx_indicator" and old.get(element, "") in ("", "0"):
        return PASSED_NO_INDICATOR
    if element in PLAIN_WEATHER and not found.eregister and _rightly_omitted(old, new):
        return PASSED_PLAIN_WEATHER
    return None


def _element_difference(
    hour: datetime, element: str, old: str, new: str
) -> Difference | None:
    if not old and not new:
        return None
    if not old:
        return Difference(hour, element, old, new, BLANK_OLD)
    if not new:
        return Difference(hour, element, old, new, BLANK_NEW)
    if _normal(old) == _normal(new):
        return None
    tolerance = TOLERANCES.get(element)
    if tolerance is not None:
        a, b = _number(old), _number(new)
        if a is not None and b is not None and abs(a - b) <= tolerance:
            return Difference(hour, element, old, new, PASSED_TOLERANCE)
    return Difference(hour, element, old, new, DIFFERENT)


def _period(
    recorded: Collection[datetime], start: datetime | None, end: datetime | None
) -> list[datetime]:
    """Every UTC hour from ``start`` up to ``end``, whether or not it is recorded.

    78958 reports every hour. Without ``start`` or ``end`` that side stops at the first
    or last recorded hour, so a gap between two records is still found.
    """
    if start is None:
        start = min(recorded, default=None)
    if end is None and recorded:
        end = max(recorded) + timedelta(hours=1)
    if start is None or end is None:
        return []
    hour = start.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    if hour < start:
        hour += timedelta(hours=1)
    hours: list[datetime] = []
    while hour < end:
        hours.append(hour)
        hour += timedelta(hours=1)
    return hours


def compare(
    old: Mapping[datetime, Mapping[str, str]],
    new: Mapping[datetime, Mapping[str, str]],
    *,
    start: datetime | None = None,
    end: datetime | None = None,
    old_duplicates: Sequence[datetime] = (),
    new_duplicates: Sequence[datetime] = (),
    off_hour: Sequence[datetime] = (),
) -> Comparison:
    """Differences for every hour of the period, oldest first.

    ``start`` and ``end`` (UTC, end exclusive) limit both sides, so a sheet that holds
    the whole month can be compared with one day's export. An hour of the period in
    neither record is listed as ``NEITHER``. What a rule let pass is in ``passed``.
    """

    def inside(hour: datetime) -> bool:
        return (start is None or hour >= start) and (end is None or hour < end)

    differences: list[Difference] = [
        Difference(
            hour,
            "-",
            "duplicate" if side == "old" else "",
            "duplicate" if side == "new" else "",
            DUPLICATE,
        )
        for side, found in (("old", old_duplicates), ("new", new_duplicates))
        for hour in sorted(set(found))
        if inside(hour)
    ]
    differences += [
        Difference(_floor(moment), "-", "", f"{moment:%H:%M:%SZ}", OFF_HOUR)
        for moment in sorted(off_hour)
        if inside(_floor(moment))
    ]
    hours = _period(set(old) | set(new), start, end)
    passed: list[Difference] = []
    compared = matching = 0
    flagged = {d.hour for d in differences}
    for hour in hours:
        before = len(differences)
        if hour not in old and hour not in new:
            differences.append(Difference(hour, "-", "", "", NEITHER))
            continue
        if hour not in new:
            differences.append(Difference(hour, "-", "recorded", "", ONLY_OLD))
        elif hour not in old:
            differences.append(Difference(hour, "-", "", "accepted", ONLY_NEW))
        else:
            compared += 1
            # Also a field that is not compared: what it hides may be one that is.
            unreadable = {k for k, v in old[hour].items() if v == UNREADABLE}
            for element in (*ELEMENTS, *sorted(unreadable.difference(ELEMENTS))):
                found = _element_difference(
                    hour,
                    element,
                    old[hour].get(element, ""),
                    new[hour].get(element, ""),
                )
                if found is None:
                    continue
                if rule := _passed_by(old[hour], new[hour], element, found):
                    passed.append(replace(found, reason=rule))
                else:
                    differences.append(found)
        if len(differences) == before and hour not in flagged:
            matching += 1
    return Comparison(differences, compared, matching, len(hours), passed)
