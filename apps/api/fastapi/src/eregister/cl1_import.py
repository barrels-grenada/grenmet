"""Hourly register sheet (the monthly "CL1" workbook, saved as CSV) to SYNOP workbooks.

GMS keeps each month's manual observations of 78958 in one sheet, one row per hour,
37 columns in the order of the paper register. This module reads that sheet and turns
every row into the coded ``SynopWorkbook`` the register stores, then checks it with the
register's own rules (``rules.validate_synop`` plus the hour-to-hour history) before
anything is saved. Pure functions: no I/O; ``scripts/import_cl1_synop.py`` saves.

What the sheet holds, and how it maps (verified against the October 2026 sheet):

* Times are local standard time (Grenada is UTC-4 all year). The register stores UTC,
  so 00 LST on the 1st is 04 UTC on the 1st and 20 LST on the 31st is 00 UTC on the
  1st of the next month. ``utc_offset_hours`` is the only place this lives.
* Wind direction is already in tens of degrees (dd), speed in the unit of the wind
  indicator, visibility is the coded VV, temperatures are tenths of a degree, and the
  sea level pressure keeps the last four digits in tenths of hPa (thousands omitted).
* Cloud layer heights are metres divided by ten (the sheet decodes the register's hh
  code); the register stores the hh code, so the nearest code is used.
* Sea level pressure, dew point and relative humidity are the sheet's own calculated
  columns (a cell holds 140.0000000001, which nobody types), so they are rounded. Dew
  point and humidity are kept as the record, then compared with the register's formula
  (``derive``) as a check.
* Present and past weather are coded only when the weather indicator ix is 1; the
  sheet's values for other hours are kept in the notes, never coded.
* The sheet has no rainfall, no maximum or minimum temperature, no gust, no pressure
  tendency and no barometer reading. Those stay empty (the rules advise about them);
  nothing is invented to make a row pass.
* A row of zeros (no pressure, no dry bulb) is an hour that was not observed.
* One sheet holds one month, so a row of another month has a mistyped date.
"""

import calendar
import csv
import io
import math
from collections import Counter, defaultdict
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import ValidationError

from . import derive, observation_date, rules
from .code_tables import layer_height_metres
from .schemas import SynopValidationIssue, SynopWorkbook

STATION_ID = "78958"
IMPORT_NOTE_PREFIX = "Imported from the hourly sheet"
# What a person's save or correction turns the mark into: one character shorter, so
# no length limit breaks, and neither the importer nor the public rule takes it for
# an imported row.
EDITED_NOTE_PREFIX = "Edited, from the hourly sheet"
# Hosts that are this machine or the local compose Postgres; anything else is remote.
LOCAL_HOSTS = frozenset(
    {"localhost", "127.0.0.1", "::1", "host.docker.internal", "grenmet-postgres"}
)
MAX_WEATHER_CODE = 99
UTC_OFFSET_HOURS = 4  # local standard time + 4 h = UTC (Grenada)
REPORT_TYPE = "AAXX"
PRECIP_NOT_REPORTED = (
    "4"  # iR 4: precipitation group omitted (the sheet has no rainfall)
)
MIN_COLUMNS = 37
# Main-hour advice about groups the sheet has no column for, and what each is.
SHEET_GAPS = {
    "missing_station_pressure": "station pressure",
    "missing_pressure_change_24h": "24-hour pressure change",
    "missing_txtn": "maximum and minimum temperatures",
    "missing_rainfall": "rainfall",
    "rainfall_omitted_at_main_hour": "rainfall",
    "missing_24h_rainfall": "24-hour rainfall",
}
#: What stands for the cell of a formula whose result the file does not hold.
NO_RESULT = "#NO RESULT"
HEADER_START = ("YEAR", "MONTH", "DAY", "HOUR")
# Largest gap between the sheet's calculated column and the register formula that is
# still the same observation: the sheet rounds differently, so a few tenths is normal.
DEW_POINT_TOLERANCE_C = 0.3
HUMIDITY_TOLERANCE_PERCENT = 3
LAYER_COLUMNS = ((22, 23, 24), (26, 27, 28), (29, 30, 31), (32, 33, 34))
HEIGHT_UNIT_M = 10  # the sheet's layer height is metres / 10
# The highest layer height code is 21 000 m.
MAX_SHEET_HEIGHT = 2100
INCOMPLETE_LAYER = "incomplete_layer"
LAYER_HEIGHT_CODES = (*range(0, 51), *range(56, 90))
MAX_REMARK_LENGTH = 4000
# How far a cell may be from a whole number and still hold one: a formula leaves
# 140.0000000001. A cell with 10.4 holds no code.
WHOLE_NUMBER_SLACK = Decimal("0.001")
NAMED_ROWS = 5  # how many rows a refused file names
SHOWN_CELL = 40  # how much of a cell a message repeats
# Dates outside these years are typing errors. The end of the calendar is one of them:
# its last hours have no time in UTC.
FIRST_YEAR, LAST_YEAR = 1900, 2100

(
    YEAR,
    MONTH,
    DAY,
    HOUR,
    TOTAL_CLOUD,
    WIND_INDICATOR,
    WIND_DIR,
    WIND_SPEED,
    VISIBILITY,
    WEATHER_INDICATOR,
    PRESENT_WEATHER,
    PAST_WEATHER,
    SEA_LEVEL_PRESSURE,
    DRY_BULB,
    WET_BULB,
    _VAPOUR_PRESSURE,
    RELATIVE_HUMIDITY,
    DEW_POINT,
    LOW_CLOUD_AMOUNT,
    LOW_CLOUD_TYPE,
    MID_CLOUD_TYPE,
    HIGH_CLOUD_TYPE,
) = range(22)
# Filled by formulas in the sheet, so a fraction there is no typing error.
CALCULATED_COLUMNS = (SEA_LEVEL_PRESSURE, RELATIVE_HUMIDITY, DEW_POINT)
REMARKS = 35
GROUP_909 = 36

HourStatus = Literal["ready", "blocked", "not_observed", "unreadable"]
"""ready: would be saved; blocked: a rule found an error (or a cell is unreadable);
not_observed: a row of zeros; unreadable: the row's date cannot be read."""


class Cl1FormatError(ValueError):
    """The file is not the hourly sheet (wrong header or too few columns)."""


@dataclass
class HourReport:
    """One sheet row: what it is, the coded workbook, and every issue found."""

    row: int
    status: HourStatus
    local: datetime | None = None
    observed_at: datetime | None = None
    workbook: SynopWorkbook | None = None
    issues: list[SynopValidationIssue] = field(default_factory=list)
    #: Only for a row without a readable time: the hour that an older version of this
    #: importer, which rounded, took it for. It says where values may still be stored.
    earlier_hour: datetime | None = None

    @property
    def errors(self) -> list[SynopValidationIssue]:
        return [issue for issue in self.issues if issue.severity == "error"]

    def saveable(self) -> tuple[datetime, SynopWorkbook, int] | None:
        """(observed_at, workbook, sheet row) when this hour passes every rule."""
        if self.status != "ready" or self.workbook is None or self.observed_at is None:
            return None
        return self.observed_at, self.workbook, self.row


def shown(cell: str) -> str:
    """A cell for a message, cut short when it is far too long for one."""
    return repr(cell if len(cell) <= SHOWN_CELL else f"{cell[:SHOWN_CELL]}…")


def column_letters(column: int) -> str:
    """The name of a column in Excel: A to Z, then AA, AB and so on."""
    letters, left = "", column + 1
    while left:
        left, last = divmod(left - 1, 26)
        letters = chr(ord("A") + last) + letters
    return letters


def _first_beyond(cells: Sequence[str]) -> int | None:
    """The first column after the last one of the sheet that holds anything."""
    beyond = (c for c in range(MIN_COLUMNS, len(cells)) if cells[c].strip())
    return next(beyond, None)


def _refuse_rows(problem: str, rows: Sequence[str]) -> None:
    """Refuse the file and name the first of ``rows``, when there are any."""
    if not rows:
        return
    more = len(rows) - NAMED_ROWS
    raise Cl1FormatError(
        f"{problem}: {', '.join(rows[:NAMED_ROWS])}"
        f"{f' and {more} more rows' if more > 0 else ''}."
    )


def csv_lines(text: str) -> Iterator[tuple[int, list[str]]]:
    """Every row of a CSV as (row number, cells). A file that was cut off is refused."""
    # Strict: a file that ends inside a quoted cell is an error, not an empty value.
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    number = 0
    try:
        for number, cells in enumerate(reader, start=1):
            yield number, cells
    except csv.Error as exc:
        raise Cl1FormatError(f"Sheet row {number + 1} cannot be read: {exc}.") from exc


def read_sheet(text: str) -> list[tuple[int, list[str]]]:
    """Data rows as (sheet row number, cells). Row 1 is the header and is checked."""
    return data_rows(list(csv_lines(text)))


def data_rows(rows: Sequence[tuple[int, list[str]]]) -> list[tuple[int, list[str]]]:
    """The rows that hold anything, after the header, which is checked.

    A short row and a value beyond the last column refuse the whole file: either can
    put a value in the wrong place.
    """
    if not rows:
        raise Cl1FormatError("The file is empty.")
    top, first = rows[0]
    header = tuple(
        cell.strip().upper().split()[0] if cell.strip() else "" for cell in first[:4]
    )
    if header != HEADER_START or len(first) < MIN_COLUMNS:
        raise Cl1FormatError(
            "Not the hourly sheet: expected YEAR, MONTH, DAY, HOUR (LST) and "
            f"{MIN_COLUMNS} columns in the first row."
        )
    held = [
        (number, cells)
        for number, cells in rows[1:]
        if any(cell.strip() for cell in cells)
    ]
    _refuse_rows(
        f"Too few columns, {MIN_COLUMNS} expected",
        [
            f"row {number} has {len(cells)}"
            for number, cells in held
            if len(cells) < MIN_COLUMNS
        ],
    )
    # The column only: what stands there may be a name. The first row counts too: a
    # column put into the sheet shows there when no row is wider for it.
    _refuse_rows(
        f"Values beyond the last column ({column_letters(MIN_COLUMNS - 1)})",
        [
            f"row {number} in column {column_letters(column)}"
            for number, cells in [(top, first), *held]
            if (column := _first_beyond(cells)) is not None
        ],
    )
    return held


def finite_number(cell: str) -> float | None:
    """The number in a cell, or none. ``1_0`` is a slip, though Python reads it as 10."""
    if "_" in cell:
        return None
    try:
        value = float(cell.strip())
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _rounded(cell: str) -> int | None:
    """The nearest whole number, for a column that the sheet calculates."""
    value = finite_number(cell)
    return None if value is None else round(value)


def _read_by_older_versions(cell: str) -> int | None:
    """A date cell as older versions took it: 11.6 for 12, and ``1_2`` too.

    Only to find the hour that an earlier import may have stored, never to save one.
    """
    try:
        return round(float(cell))
    except ValueError, OverflowError:
        return None


def _is_whole(value: float, whole: int) -> bool:
    """Within the slack, compared in decimals so that 7.001 and 8.001 read alike."""
    return abs(Decimal(str(value)) - whole) <= WHOLE_NUMBER_SLACK


def is_sheet_height(value: float) -> bool:
    """Between 0 and the highest code; what a formula adds to that one is no fault."""
    return 0 <= value <= MAX_SHEET_HEIGHT or _is_whole(value, MAX_SHEET_HEIGHT)


def whole_number(cell: str) -> int | None:
    """The whole number a person typed, or none. A fraction is never rounded away."""
    value = finite_number(cell)
    if value is None or not _is_whole(value, round(value)):
        return None
    return round(value)


def _warning(name: str, code: str, message: str) -> SynopValidationIssue:
    return SynopValidationIssue(
        field=name, code=code, message=message, severity="warning"
    )


def _problem(issues: list[SynopValidationIssue], name: str, cell: str) -> None:
    issues.append(
        SynopValidationIssue(
            field=name,
            code="unreadable_cell",
            message=f"Cannot read {shown(cell.strip())} in the sheet.",
            severity="error",
        )
    )


def _without_result(cells: Sequence[str]) -> list[SynopValidationIssue]:
    """An error when formulas of a row have no stored result: they are not empty."""
    columns = [
        column_letters(column)
        for column, cell in enumerate(cells)
        if cell.strip() == NO_RESULT
    ]
    if not columns:
        return []
    return [
        SynopValidationIssue(
            field="workbook",
            code="formula_without_result",
            message=(
                f"The formula in column {', '.join(columns)} has no result in the file. "
                "Open the file in Excel, save it and choose it again."
            ),
            severity="error",
        )
    ]


def _digits(
    cells: Sequence[str],
    column: int,
    name: str,
    issues: list[SynopValidationIssue],
    *,
    width: int = 1,
    slash: bool = False,
) -> str | None:
    """A coded value zero-padded to ``width`` (a "/" passes when ``slash``).

    A fraction is unreadable, except in a column that the sheet calculates.
    """
    cell = cells[column].strip()
    if not cell:
        return None
    if slash and cell == "/":
        return "/"
    value = _rounded(cell) if column in CALCULATED_COLUMNS else whole_number(cell)
    if value is None or value < 0:
        _problem(issues, name, cell)
        return None
    return f"{value:0{width}d}"


def height_code(sheet_value: float) -> str:
    """The register's hh code for a sheet height (metres / 10), nearest code."""
    metres = round(sheet_value) * HEIGHT_UNIT_M
    best = min(
        LAYER_HEIGHT_CODES,
        key=lambda code: abs((layer_height_metres(code) or 0) - metres),
    )
    return f"{best:02d}"


def _empty_or_zero(cell: str) -> bool:
    return not cell.strip() or finite_number(cell) == 0


def _is_unobserved(cells: Sequence[str]) -> bool:
    """Pressure and dry bulb are both empty or zero. Anything else was typed, and a cell
    that cannot be read is reported, never taken for an hour without an observation."""
    return all(_empty_or_zero(cells[c]) for c in (SEA_LEVEL_PRESSURE, DRY_BULB))


def _values_not_saved(cells: Sequence[str]) -> list[SynopValidationIssue]:
    """A warning when an hour that counts as not observed holds other values."""
    held = [
        column_letters(column)
        for column in range(TOTAL_CLOUD, MIN_COLUMNS)
        if not _empty_or_zero(cells[column])
    ]
    if not held:
        return []
    return [
        _warning(
            "air_temp",
            "values_not_saved",
            "Without a pressure and a dry bulb nothing of this row is saved, but it "
            f"holds values in column {', '.join(held)}.",
        )
    ]


def _local_time(
    cells: Sequence[str],
    zone: timezone,
    read: Callable[[str], int | None] = whole_number,
) -> datetime | None:
    year, month, day, hour = (read(cells[i]) for i in (YEAR, MONTH, DAY, HOUR))
    if None in (year, month, day, hour):
        return None
    if not FIRST_YEAR <= (year or 0) <= LAST_YEAR:
        return None
    try:
        local = datetime(year or 0, month or 0, day or 0, hour or 0, tzinfo=zone)
        local.astimezone(UTC)
    except ValueError, OverflowError:
        return None
    return local


def _layers(cells: Sequence[str], issues: list[SynopValidationIssue]) -> dict[str, str]:
    found: dict[str, str] = {}
    for n, (amount_col, form_col, height_col) in enumerate(LAYER_COLUMNS, start=1):
        name = f"s3_layer{n}"
        if _empty_or_zero(cells[amount_col]):
            # Nothing recorded, or a layer that lost its amount. Left out without a
            # word, that one would remove the layer of an earlier import.
            if not all(_empty_or_zero(cells[c]) for c in (form_col, height_col)):
                issues.append(
                    SynopValidationIssue(
                        field=f"{name}_amount",
                        code=INCOMPLETE_LAYER,
                        message=(
                            f"Layer {n} has a form or a height in the sheet, but no "
                            "amount."
                        ),
                        severity="error",
                    )
                )
            continue
        amount = _digits(cells, amount_col, f"{name}_amount", issues, slash=True)
        if amount is not None:
            found[f"{name}_amount"] = amount
        form = _digits(cells, form_col, f"{name}_form", issues)
        height = finite_number(cells[height_col])
        if form is not None:
            found[f"{name}_form"] = form
        if height is None or not is_sheet_height(height):
            _problem(issues, f"{name}_height", cells[height_col])
        else:
            code = height_code(height)
            found[f"{name}_height"] = code
            metres = round(layer_height_metres(int(code)) or 0)
            if not _is_whole(height, metres // HEIGHT_UNIT_M):
                issues.append(
                    _warning(
                        f"{name}_height",
                        "height_between_codes",
                        f"No code has the height {cells[height_col].strip()} of layer "
                        f"{n}; it is stored as {metres} m.",
                    )
                )
    return found


def _weather_code(
    cells: Sequence[str], column: int, name: str, issues: list[SynopValidationIssue]
) -> int | None:
    """ww, W1W2 or the 909 group as a number; a cell that is not 0 to 99 is flagged."""
    cell = cells[column].strip()
    if not cell:
        return None
    value = whole_number(cell)
    if value is None or not 0 <= value <= MAX_WEATHER_CODE:
        _problem(issues, name, cell)
        return None
    return value


def _weather(
    cells: Sequence[str], issues: list[SynopValidationIssue]
) -> tuple[dict[str, str], str | None]:
    """Coded present and past weather, or a note when ix says they are not reported."""
    indicator = _digits(cells, WEATHER_INDICATOR, "station_wx_indicator", issues)
    coded: dict[str, str] = {}
    if indicator is not None:
        coded["station_wx_indicator"] = indicator
    present = _weather_code(cells, PRESENT_WEATHER, "present_wx", issues)
    past = _weather_code(cells, PAST_WEATHER, "past_wx_1", issues)
    # Only ix 1 codes the weather groups. ix 4 and 7 also mean "included", but the
    # sheet is a manual station's record: its values are kept in the notes instead.
    if indicator == "1":
        if present is not None:
            coded["present_wx"] = f"{present:02d}"
        if past is not None:
            coded["past_wx_1"] = f"{past:02d}"[0]
            coded["past_wx_2"] = f"{past:02d}"[1]
        return coded, None
    shown: list[str] = []
    if present:
        shown.append(f"ww {present:02d}")
    if past:
        shown.append(f"W1W2 {past:02d}")
    if not shown:
        return coded, None
    return (
        coded,
        f"The sheet shows {' and '.join(shown)}; not coded because ix is {indicator}.",
    )


def _workbook(
    number: int, cells: Sequence[str], local: datetime, observed_at: datetime
) -> tuple[SynopWorkbook | None, list[SynopValidationIssue]]:
    issues: list[SynopValidationIssue] = []

    def digits(
        column: int, name: str, width: int = 1, *, slash: bool = False
    ) -> str | None:
        return _digits(cells, column, name, issues, width=width, slash=slash)

    body: dict[str, str | None] = {
        "report_type": REPORT_TYPE,
        "day": f"{observed_at.day:02d}",
        "time_utc": f"{observed_at.hour:02d}",
        "station_id": STATION_ID,
        "wind_indicator": digits(WIND_INDICATOR, "wind_indicator"),
        "precip_indicator": PRECIP_NOT_REPORTED,
        "visibility": digits(VISIBILITY, "visibility", 2, slash=True),
        "total_cloud": digits(TOTAL_CLOUD, "total_cloud", slash=True),
        "wind_dir": digits(WIND_DIR, "wind_dir", 2),
        "wind_speed": digits(WIND_SPEED, "wind_speed", 2),
        "air_temp": digits(DRY_BULB, "air_temp", 3),
        "wet_bulb": digits(WET_BULB, "wet_bulb", 3),
        "dew_point": digits(DEW_POINT, "dew_point", 3),
        "relative_humidity": digits(RELATIVE_HUMIDITY, "relative_humidity"),
        "msl_pressure": digits(SEA_LEVEL_PRESSURE, "msl_pressure", 4),
        "low_cloud_amount": digits(LOW_CLOUD_AMOUNT, "low_cloud_amount", slash=True),
        "low_cloud_type": digits(LOW_CLOUD_TYPE, "low_cloud_type", slash=True),
        "mid_cloud_type": digits(MID_CLOUD_TYPE, "mid_cloud_type", slash=True),
        "high_cloud_type": digits(HIGH_CLOUD_TYPE, "high_cloud_type", slash=True),
    }
    if body["msl_pressure"] == "0000":
        issues.append(
            _warning(
                "msl_pressure",
                "pressure_of_zero",
                "The sea level pressure is 0 in the sheet, which is stored as "
                "1000.0 hPa. Check that it was read.",
            )
        )
    if body["air_temp"] == "000":
        issues.append(
            _warning(
                "air_temp",
                "dry_bulb_of_zero",
                "The dry bulb is 0 in the sheet, which is stored as 0.0 °C. Check that "
                "it was read.",
            )
        )
    weather, weather_note = _weather(cells, issues)
    body.update(weather)
    body.update(_layers(cells, issues))
    # Whatever is no code is reported: taken for empty, it would erase the group that
    # an earlier import stored.
    if group_909 := _weather_code(cells, GROUP_909, "s3_group_909", issues):
        body["s3_group_909"] = f"909{group_909:02d}"
    remark = cells[REMARKS].strip()
    if remark and remark != "0":
        body["s3_remarks"] = remark[:MAX_REMARK_LENGTH]
        if len(remark) > MAX_REMARK_LENGTH:
            issues.append(
                _warning(
                    "s3_remarks",
                    "remark_cut",
                    f"The remark has {len(remark)} characters; only the first "
                    f"{MAX_REMARK_LENGTH} are stored.",
                )
            )
    body["notes"] = " ".join(
        part
        for part in (
            f"{IMPORT_NOTE_PREFIX}, row {number}, {local:%Y-%m-%d %H:%M} local time.",
            weather_note,
        )
        if part
    )
    try:
        workbook = SynopWorkbook.model_validate(
            {k: v for k, v in body.items() if v not in (None, "")}
        )
    except ValidationError as exc:
        issues.extend(
            SynopValidationIssue(
                field=str(error["loc"][0]) if error["loc"] else "body",
                code="invalid_value",
                message=str(error["msg"]),
                severity="error",
            )
            for error in exc.errors()
        )
        return None, issues
    return workbook, issues


def convert_row(number: int, cells: Sequence[str], zone: timezone) -> HourReport:
    """One sheet row as a coded workbook (not yet validated by the register's rules)."""
    local = _local_time(cells, zone)
    without_result = _without_result(cells)
    if local is None:
        earlier = _local_time(cells, zone, _read_by_older_versions)
        return HourReport(
            number,
            "unreadable",
            earlier_hour=None if earlier is None else earlier.astimezone(UTC),
            issues=[
                SynopValidationIssue(
                    field="time_utc",
                    code="unreadable_cell",
                    message=(
                        "The year, month, day and hour of this row cannot be read as a "
                        f"date from {FIRST_YEAR} to {LAST_YEAR}."
                    ),
                    severity="error",
                ),
                *without_result,
            ],
        )
    observed_at = local.astimezone(UTC)
    if without_result:
        return HourReport(number, "blocked", local, observed_at, issues=without_result)
    if _is_unobserved(cells):
        return HourReport(
            number,
            "not_observed",
            local,
            observed_at,
            issues=_values_not_saved(cells),
        )
    workbook, issues = _workbook(number, cells, local, observed_at)
    status: HourStatus = "ready" if workbook is not None else "blocked"
    return HourReport(number, status, local, observed_at, workbook, issues)


def _cross_check(
    cells: Sequence[str],
    workbook: SynopWorkbook,
    amounts: derive.PressureSettings | None,
) -> list[SynopValidationIssue]:
    """The sheet's dew point and humidity against the register's own formula."""
    if (
        amounts is None
        or amounts.sea_level_offset_hpa is None
        or not workbook.msl_pressure
    ):
        return []
    group = int(workbook.msl_pressure)
    sea_level = group / 10 + (0 if group >= rules.BAROMETER_REFERENCE_CODE else 1000)
    barometer = (
        sea_level - amounts.sea_level_offset_hpa - (amounts.total_correction_hpa or 0)
    )
    worked = derive.apply_to_workbook(
        workbook.model_copy(
            update={
                "barometer_reading": f"{barometer:.1f}",
                "dew_point": None,
                "relative_humidity": None,
                "msl_pressure": None,
            }
        ),
        amounts,
    )
    issues: list[SynopValidationIssue] = []
    sheet_dew = finite_number(cells[DEW_POINT])
    if worked.dew_point and sheet_dew is not None:
        gap = abs(int(worked.dew_point) - sheet_dew) / 10
        if gap > DEW_POINT_TOLERANCE_C:
            issues.append(
                SynopValidationIssue(
                    field="dew_point",
                    code="sheet_differs_from_formula",
                    message=f"The sheet's dew point is {gap:.1f} C away from the register's formula.",
                    severity="warning",
                )
            )
    sheet_humidity = finite_number(cells[RELATIVE_HUMIDITY])
    if worked.relative_humidity and sheet_humidity is not None:
        gap_percent = abs(int(worked.relative_humidity) - sheet_humidity)
        if gap_percent > HUMIDITY_TOLERANCE_PERCENT:
            issues.append(
                SynopValidationIssue(
                    field="relative_humidity",
                    code="sheet_differs_from_formula",
                    message=f"The sheet's humidity is {gap_percent:.0f} points away from the register's formula.",
                    severity="warning",
                )
            )
    return issues


def main_month(reports: Sequence[HourReport]) -> tuple[int, int] | None:
    """The local year and month of most rows: one sheet holds one month.

    Two months with as many rows raise ``Cl1FormatError``: nobody can say which rows
    are the mistyped ones.
    """
    months = Counter((r.local.year, r.local.month) for r in reports if r.local)
    if not months:
        return None
    most = max(months.values())
    first, *others = sorted(month for month, rows in months.items() if rows == most)
    if others:
        names = " and ".join(f"{y}-{m:02d}" for y, m in (first, *others))
        raise Cl1FormatError(
            f"{names} have the same number of rows ({most} each), so the month of the "
            "sheet is not known. Correct the year and the month, or save each month as "
            "its own file."
        )
    return first


def _mark_other_months(reports: Sequence[HourReport]) -> None:
    """Block every row that is not of the sheet's month: its date is mistyped."""
    main = main_month(reports)
    for report in reports:
        if (
            main is None
            or report.local is None
            or (report.local.year, report.local.month) == main
        ):
            continue
        report.status = "blocked"
        report.issues.append(
            SynopValidationIssue(
                field="time_utc",
                code="other_month",
                message=(
                    f"This row is of {report.local:%Y-%m-%d}, but the sheet is of "
                    f"{main[0]}-{main[1]:02d}. Check the year and the month."
                ),
                severity="error",
            )
        )


def hours_without_a_row(
    reports: Sequence[HourReport],
) -> list[tuple[datetime, datetime]]:
    """The local hours of the sheet's month that no row has, as (first, last) pairs.

    This is where a mistyped day shows: the hour that the row belongs to has none.
    """
    main = main_month(reports)
    if main is None:
        return []
    present = {r.local for r in reports if r.local is not None}
    start = datetime(*main, 1, tzinfo=next(iter(present)).tzinfo)
    gaps: list[tuple[datetime, datetime]] = []
    for number in range(24 * calendar.monthrange(*main)[1]):
        hour = start + timedelta(hours=number)
        if hour in present:
            continue
        if gaps and gaps[-1][1] == hour - timedelta(hours=1):
            gaps[-1] = (gaps[-1][0], hour)
        else:
            gaps.append((hour, hour))
    return gaps


def _mark_duplicates(reports: Sequence[HourReport]) -> set[int]:
    """Block all rows that share one UTC hour; return their row numbers.

    Nobody can say which of them is the right one: a mistyped day puts a good row at
    the hour of another. A row of zeros holds nothing, so it does not count. An hour
    not observed that holds other values does.
    """
    by_hour: dict[datetime, list[HourReport]] = defaultdict(list)
    for report in reports:
        # An hour not observed has an issue only when it holds values.
        empty = report.status == "not_observed" and not report.issues
        if report.observed_at is not None and not empty:
            by_hour[report.observed_at].append(report)
    repeated: set[int] = set()
    for hour, same in by_hour.items():
        if len(same) == 1:
            continue
        *others, last = [str(report.row) for report in same]
        for report in same:
            repeated.add(report.row)
            report.status = "blocked"
            report.issues.append(
                SynopValidationIssue(
                    field="time_utc",
                    code="duplicate_hour",
                    message=(
                        f"Sheet rows {', '.join(others)} and {last} are for the same "
                        f"hour ({hour:%Y-%m-%d %H:%M} UTC), so none of them is saved. "
                        "Correct the day or the hour, or delete the row that is wrong."
                    ),
                    severity="error",
                )
            )
    return repeated


def check_sheet(
    rows: Sequence[tuple[int, list[str]]],
    amounts: derive.PressureSettings | None,
    *,
    utc_offset_hours: int = UTC_OFFSET_HOURS,
    saved: Mapping[datetime, SynopWorkbook] | None = None,
    archive: bool = False,
) -> list[HourReport]:
    """Convert and validate every row, oldest hour first.

    ``archive`` is for hours that will be saved as ``historical``: it allows older
    years (``observation_date``).

    The hour-to-hour checks look at the previous hour and the hour three earlier, as
    the register does on save; only hours that would be saved count as history, plus
    any hours already ``saved`` in the register.
    """
    zone = timezone(timedelta(hours=-utc_offset_hours))
    reports = [convert_row(number, cells, zone) for number, cells in rows]
    cells_by_row = dict(rows)
    history: dict[datetime, SynopWorkbook] = dict(saved or {})
    _mark_other_months(reports)
    duplicates = _mark_duplicates(reports)
    timed = [r for r in reports if r.observed_at is not None]
    for report in sorted(
        timed, key=lambda r: r.observed_at or datetime.min.replace(tzinfo=UTC)
    ):
        if report.workbook is None or report.observed_at is None:
            continue
        if report.row in duplicates:
            continue
        past = {
            hours: history[report.observed_at - timedelta(hours=hours)]
            for hours in (1, 3)
            if report.observed_at - timedelta(hours=hours) in history
        }
        found, _decoded = rules.validate_synop(report.workbook, amounts, past)
        report.issues.extend(found)
        report.issues.extend(
            rules.check_observation_time(report.workbook, report.observed_at)
        )
        report.issues.extend(
            observation_date.check(
                report.observed_at, now=datetime.now(UTC), archive=archive
            )
        )
        report.issues.extend(
            _cross_check(cells_by_row[report.row], report.workbook, amounts)
        )
        if report.errors:
            report.status = "blocked"
        else:
            history[report.observed_at] = report.workbook
    return reports


def may_update(
    state: str,
    body_notes: str | None,
    review_outcome: str | None,
    *,
    supersedes_id: object | None,
    historical: bool = False,
) -> bool:
    """Whether an hour already in the register may be refreshed from the sheet.

    Only a draft (or, for a ``--historical`` run, a historical row) the importer
    itself made and nobody has reviewed. Anything typed by an observer, reviewed,
    accepted or sent is left alone and listed instead. So is a correction
    (``supersedes_id``): it can keep the import's notes, and is a person's work.
    """
    return (
        supersedes_id is None
        and (state == "draft" or (historical and state == "historical"))
        and review_outcome is None
        and (body_notes or "").startswith(IMPORT_NOTE_PREFIX)
    )


# Fields the hourly sheet never holds; the daily importer adds them to the same draft.
DAILY_FIELDS = ("s3_rainfall_24h", "s3_max_temp", "s3_min_temp", "wind_gust")


def carry_over(
    body: dict[str, object], live_body: Mapping[str, object]
) -> dict[str, object]:
    """The refreshed body with any daily values the draft already holds kept.

    A re-run of the hourly import refreshes an unreviewed draft from the sheet; without
    this it would silently drop the rainfall, extremes and gust added since. The gust is
    stored in the unit of the wind indicator, so it is dropped when the sheet changed
    that indicator.
    """
    same_unit = body.get("wind_indicator") == live_body.get("wind_indicator")
    kept = {
        name: live_body[name]
        for name in DAILY_FIELDS
        if name not in body
        and live_body.get(name) not in (None, "")
        and (name != "wind_gust" or same_unit)
    }
    return {**body, **kept}


def local_register_problem(
    url: str | None, environment: str, expected_db: str
) -> str | None:
    """Why saving must be refused for this register URL, or None when it is local.

    The database name alone proves nothing (production is also called ``eregister``),
    so the host must be this machine or the local compose Postgres as well.
    """
    if environment != "local":
        return f"ENVIRONMENT is {environment!r}, not 'local'."
    if not url:
        return "EREGISTER_DATABASE_URL is not set."
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("postgresql", "postgres") or not host:
        return "EREGISTER_DATABASE_URL must be a PostgreSQL URL with a host."
    if host not in LOCAL_HOSTS:
        return f"The register host {host!r} is not this machine or the local compose Postgres."
    if parts.path.lstrip("/") != expected_db:
        return f"The database is {parts.path.lstrip('/')!r}, expected {expected_db!r}."
    return None


def without_import_mark(body: dict[str, Any]) -> dict[str, Any]:
    """The body with a leading import mark in its notes turned into the edited mark.

    The mark is text a client can send; the routes that a person uses call this so a
    hand-saved hour is never taken for the importer's own row. A body without the
    mark comes back as it is. Notes may sit flat or in a nested ``workbook``.
    """
    changed = dict(body)
    if isinstance(changed.get("workbook"), dict):
        changed["workbook"] = dict(changed["workbook"])
    for holder in (changed, changed.get("workbook")):
        if isinstance(holder, dict) and is_imported(holder.get("notes")):
            marked = str(holder["notes"])
            holder["notes"] = EDITED_NOTE_PREFIX + marked[len(IMPORT_NOTE_PREFIX) :]
    return changed


def notes_of(body: object) -> str | None:
    """The notes of a stored entry, or none."""
    notes = body.get("notes") if isinstance(body, Mapping) else None
    return notes if isinstance(notes, str) else None


def is_imported(notes: object) -> bool:
    """Whether a record's notes say this importer made it."""
    return isinstance(notes, str) and notes.startswith(IMPORT_NOTE_PREFIX)


def merge_sheet_gaps(
    issues: Sequence[SynopValidationIssue],
) -> list[SynopValidationIssue]:
    """One note for every group the hourly sheet never had, in place of a warning each.

    The groups are still blank and still listed; the note says why, so a reviewer of
    an imported month is not shown the same absent columns as problems on every hour.
    """
    gaps = [issue for issue in issues if issue.code in SHEET_GAPS]
    if not gaps:
        return list(issues)
    names = list(dict.fromkeys(SHEET_GAPS[issue.code] for issue in gaps))
    listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    note = SynopValidationIssue(
        field=gaps[0].field,
        code="not_in_source",
        message=(
            f"Not in the hourly sheet this hour was imported from, so left blank: "
            f"{listed}."
        ),
        severity="warning",
    )
    kept = [issue for issue in issues if issue.code not in SHEET_GAPS]
    return [*kept, note]
