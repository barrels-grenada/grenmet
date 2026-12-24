"""Property-based tests for the eRegister's coded groups and humidity sums.

Example tests show known cases; these generate thousands of valid readings and
check rules that must hold for every one: a coded group decodes back to the
reading, humidity stays physical, a visibility code is always a real one.
Runs are derandomised so CI is reproducible; a failure prints the smallest
reading that breaks the rule, to copy into an example test.
"""

import cmath
import re
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from math import degrees, isclose, radians

import pytest
from hypothesis import assume, given, settings
from hypothesis import strategies as st

from src.eregister import cl1_import, derive, metar, obs_qc, parallel_compare
from src.eregister.schemas import SynopDecoded, SynopValidationIssue, SynopWorkbook
from tests import test_eregister_cl1_import as cl1_tests
from tests import test_eregister_metar as metar_tests

PROPERTY = settings(max_examples=500, deadline=None, derandomize=True)

# Air temperature at a Caribbean station and its tenths, well beyond records.
temperatures = st.decimals(
    min_value=Decimal("-60.0"), max_value=Decimal("60.0"), places=1
)
# Station and sea-level pressure in tenths of hPa, inside the coded range.
pressures_hpa = st.decimals(
    min_value=Decimal("870.0"), max_value=Decimal("1085.0"), places=1
)


@PROPERTY
@given(temperatures)
def test_temperature_group_decodes_back_to_the_reading(celsius: Decimal) -> None:
    group = derive.temperature_group(float(celsius))
    assert len(group) == 4
    assert group[0] in "01"
    assert derive._tenths(group) == float(celsius)
    # Never "negative zero": 0.0 and -0.0 are both 0000.
    assert group != "1000"


@PROPERTY
@given(st.decimals(min_value=Decimal("-60.00"), max_value=Decimal("60.00"), places=2))
def test_temperature_group_rounds_half_away_from_zero(celsius: Decimal) -> None:
    tenths = abs(celsius).quantize(Decimal("0.1"), ROUND_HALF_UP)
    expected = float(-tenths if celsius < 0 else tenths)
    # Exact: a truncating encoder would fail on every .x5 to .x9 reading.
    assert derive._tenths(derive.temperature_group(float(celsius))) == expected


@PROPERTY
@given(pressures_hpa)
def test_pressure_group_decodes_back_to_the_reading(hpa: Decimal) -> None:
    group = derive.pressure_group(hpa)
    assert len(group) == 4
    assert group.isdigit()
    assert derive._group_hpa(group) == hpa


@PROPERTY
@given(st.floats(min_value=-40, max_value=50, allow_nan=False))
def test_magnus_formula_and_its_inverse_agree(celsius: float) -> None:
    vapour = derive.saturation_vapour_pressure_hpa(celsius)
    assert vapour > 0
    assert isclose(derive.dew_point_from_vapour_pressure(vapour), celsius, abs_tol=1e-9)


@PROPERTY
@given(
    st.floats(min_value=-30, max_value=50, allow_nan=False),
    st.integers(min_value=1, max_value=100),
)
def test_dew_point_never_exceeds_the_air_temperature(air: float, percent: int) -> None:
    dew = derive.dew_point_from_humidity(air, percent)
    assert dew <= round(air, 1)
    # Saturated air has its dew point at the air temperature.
    if percent == 100:
        assert abs(dew - air) <= 0.05 + 1e-9


@PROPERTY
@given(
    st.floats(min_value=-30, max_value=50, allow_nan=False),
    st.floats(min_value=0.0, max_value=1.0, allow_nan=False),
)
def test_relative_humidity_is_the_vapour_ratio_as_a_percentage(
    air: float, ratio: float
) -> None:
    vapour = derive.saturation_vapour_pressure_hpa(air) * ratio
    percent = derive.relative_humidity_percent(air, vapour)
    # Half rounds up, like the entry screen: within one percent of the ratio.
    assert abs(percent - ratio * 100) <= 0.5 + 1e-9


@PROPERTY
@given(st.sampled_from([code for code in range(100) if not 51 <= code <= 55]))
def test_visibility_range_is_a_proper_interval_or_unused(code: int) -> None:
    span = metar.visibility_range_m(code)
    assert span is not None
    low, high = span
    assert 0 <= low < high


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        (80, (30_000.0, 35_000.0)),
        (81, (35_000.0, 40_000.0)),
        (87, (65_000.0, 70_000.0)),
        (88, (70_000.0, 70_100.0)),
        (89, (70_100.0, float("inf"))),
    ],
)
def test_coarse_visibility_codes_follow_code_table_4377(
    code: int, expected: tuple[float, float]
) -> None:
    assert metar.visibility_range_m(code) == expected
    assert metar.visibility_range_m(55) is None


@PROPERTY
@given(
    st.decimals(min_value=Decimal("0"), max_value=Decimal("999.9"), places=1),
    st.decimals(min_value=Decimal("0"), max_value=Decimal("999.9"), places=1),
)
def test_visibility_code_is_valid_and_never_falls_as_visibility_rises(
    first: Decimal, second: Decimal
) -> None:
    low_km, high_km = sorted((first, second))
    low_code = derive.visibility_code_from_km(low_km)
    high_code = derive.visibility_code_from_km(high_km)
    for code in (low_code, high_code):
        assert len(code) == 2
        assert code.isdigit()
        assert not 51 <= int(code) <= 55
    assert int(low_code) <= int(high_code)


def metar_visibility_m(km: Decimal) -> int:
    """ICAO Annex 3 METAR visibility: rounded down to 50 m below 800 m, 100 m below
    5 km, whole kilometres below 10 km, and 9999 from 10 km."""
    metres = int(km * 1000)
    if metres >= 10_000:
        return 9999
    step = 50 if metres < 800 else 100 if metres < 5000 else 1000
    return metres - metres % step


@PROPERTY
@given(st.decimals(min_value=Decimal("0"), max_value=Decimal("200"), places=1))
def test_the_metar_visibility_of_a_reading_is_allowed_by_its_synop_code(
    km: Decimal,
) -> None:
    """The METAR cross-check accepts what an observer would report for the reading."""
    code = int(derive.visibility_code_from_km(km))
    allowed = metar.visibility_values(code)
    assert allowed is not None
    assert metar_visibility_m(km) in allowed


def degrees_apart(first: int, second: int) -> float:
    """The angle between two directions, worked out from their vectors."""
    turn = cmath.exp(1j * radians(second - first))
    return abs(degrees(cmath.phase(turn)))


@PROPERTY
@given(
    before=st.integers(min_value=27, max_value=36),
    after=st.integers(min_value=1, max_value=9),
    back=st.booleans(),
    max_step=st.integers(min_value=5, max_value=175),
)
def test_a_wind_that_turns_through_north_is_judged_by_its_turn(
    before: int, after: int, back: bool, max_step: int
) -> None:
    """350 to 010 is a turn of 20 degrees, in both directions, and not one of 340."""
    first, second = (after, before) if back else (before, after)
    limits = obs_qc.fitted(
        "wind_direction",
        obs_qc.Limits(max_step=float(max_step) + 0.5, step_window_minutes=60),
    )
    hour = datetime(2026, 12, 16, 12, tzinfo=UTC)
    earlier = obs_qc.Reading(hour - timedelta(hours=1), first * 10.0)
    flags = obs_qc.check_value(hour, second * 10.0, [earlier], limits)
    turned = degrees_apart(first * 10, second * 10)
    assert flags == ([obs_qc.STEP] if turned > max_step + 0.5 else [])


# Whole numbers an observer types in the hourly sheet: column, field, possible values.
VISIBILITY_CELL = (
    cl1_import.VISIBILITY,
    "visibility",
    [code for code in range(1, 90) if not 51 <= code <= 55],
)
TYPED_CELLS = [
    VISIBILITY_CELL,
    VISIBILITY_CELL,  # twice: the cell that matters most gets the most tries
    (cl1_import.WIND_DIR, "wind_dir", list(range(1, 37))),
    (cl1_import.WIND_SPEED, "wind_speed", list(range(1, 60))),
    (cl1_import.DRY_BULB, "air_temp", list(range(200, 360))),
]


@st.composite
def typed_fractions(draw: st.DrawFn) -> tuple[int, str, str]:
    """A typed cell with a fraction, from 66.002 to 66.998: (column, field, cell)."""
    column, field, values = draw(st.sampled_from(TYPED_CELLS))
    whole = draw(st.sampled_from(values))
    thousandths = draw(st.integers(min_value=2, max_value=998))
    return column, field, f"{whole + Decimal(thousandths) / 1000}"


@PROPERTY
@given(typed_fractions())
def test_a_fraction_in_a_typed_cell_is_never_rounded_into_a_reading(
    typed: tuple[int, str, str],
) -> None:
    """Neither saved by the import nor called equal by the comparison."""
    column, field, cell = typed
    row = cl1_tests.cells(**{f"c{column}": cell})
    (report,) = cl1_tests.check([row])
    assert report.status == "blocked"
    assert cl1_tests.errors(report)[field] == "unreadable_cell"
    old, _ = parallel_compare.old_hours(cl1_tests.as_csv(row))
    (hour,) = old.values()
    assert hour[field] == parallel_compare.UNREADABLE


@PROPERTY
@given(st.sampled_from(VISIBILITY_CELL[2]), st.integers(min_value=0, max_value=1000))
def test_what_a_formula_leaves_behind_a_visibility_is_no_fraction(
    code: int, millionths: int
) -> None:
    cell = f"{code + Decimal(millionths) / 1_000_000:.6f}"
    (report,) = cl1_tests.check([cl1_tests.cells(c8=cell)])
    assert "visibility" not in cl1_tests.errors(report)
    assert report.workbook is not None
    assert report.workbook.visibility == f"{code:02d}"


@st.composite
def metar_reports(draw: st.DrawFn) -> tuple[SynopWorkbook, SynopDecoded, str]:
    """An observation, its decoded values and the METAR that the register writes."""
    dew = draw(st.integers(min_value=100, max_value=280))
    workbook = metar_tests.workbook(
        wind_dir=f"{draw(st.integers(min_value=1, max_value=36)):02d}",
        wind_speed=f"{draw(st.integers(min_value=1, max_value=60)):02d}",
        visibility=f"{draw(st.sampled_from(VISIBILITY_CELL[2])):02d}",
        air_temp=f"{draw(st.integers(min_value=dew, max_value=360)):03d}",
        dew_point=f"{dew:03d}",
        s3_layer1_amount="1",
        s3_layer1_form="1",
        s3_layer1_height=f"{draw(st.integers(min_value=1, max_value=49)):02d}",
    )
    qnh = draw(st.integers(min_value=980, max_value=1040))
    decoded = metar_tests.decoded(float(qnh), workbook)
    text = metar.text(workbook, decoded)
    assert text is not None
    return workbook, decoded, text


def notes_on(
    typed: str, workbook: SynopWorkbook, decoded: SynopDecoded
) -> list[SynopValidationIssue]:
    """Everything the register says about a typed METAR."""
    book = workbook.model_copy(update={"metar_text": typed})
    return [*metar.impossible(book), *metar.compare(book, decoded)]


# 090015KT: the last digit of the direction typed twice gives the right speed with a
# zero before it. The register says nothing about it (the test below).
SPEED_WITH_A_ZERO = re.compile(r"\d{3}0\d\dKT")


@PROPERTY
@given(
    report=metar_reports(),
    place=st.integers(min_value=0, max_value=10_000),
    slip=st.sampled_from(["left out", "typed twice", "?", "#", "Ø"]),
)
def test_a_metar_with_a_broken_group_never_passes_in_silence(
    report: tuple[SynopWorkbook, SynopDecoded, str], place: int, slip: str
) -> None:
    """One letter or digit left out, typed twice or replaced, anywhere in the report."""
    workbook, decoded, text = report
    assert notes_on(text, workbook, decoded) == []
    letters = [at for at, char in enumerate(text) if char not in " ="]
    at = letters[place % len(letters)]
    put = {"left out": "", "typed twice": text[at] * 2}.get(slip, slip)
    broken = text[:at] + put + text[at + 1 :]
    assume(not SPEED_WITH_A_ZERO.search(broken))
    assert notes_on(broken, workbook, decoded) != [], broken


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="a wind speed typed as 015 is read as 15 and saved without a note",
)
def test_a_wind_speed_with_a_zero_before_it_gets_a_note() -> None:
    """070015KT is not a wind group (FM 15): the speed has three digits from 100 only.

    Strict: the repair makes this pass, which fails the run until the mark goes.
    """
    workbook = metar_tests.workbook()
    decoded = metar_tests.decoded(wb=workbook)
    text = metar.text(workbook, decoded)
    assert text is not None
    assert notes_on(text.replace("07015KT", "070015KT"), workbook, decoded) != []


@st.composite
def synop_readings(draw: st.DrawFn) -> dict[str, str]:
    """A plausible 78958 main-hour report: air, dew point, pressures, wind, visibility."""
    air = draw(st.integers(min_value=150, max_value=360))  # tenths of a degree
    dew = draw(st.integers(min_value=100, max_value=air))
    station = draw(st.integers(min_value=10_000, max_value=10_200))  # tenths of hPa
    # 78958 sea level is the station pressure plus 1.0 hPa (GMS rule).
    sea_level = station + 10
    direction = draw(st.integers(min_value=1, max_value=36))
    speed = draw(st.integers(min_value=1, max_value=40))
    visibility = draw(
        st.integers(min_value=10, max_value=89).filter(
            lambda code: not 51 <= code <= 55
        )
    )
    return {
        "air_temp": f"{air:03d}",
        "dew_point": f"{dew:03d}",
        "station_pressure": f"{station % 10_000:04d}",
        "msl_pressure": f"{sea_level % 10_000:04d}",
        "wind_dir": f"{direction:02d}",
        "wind_speed": f"{speed:02d}",
        "wind_gust": "",
        "visibility": f"{visibility:02d}",
    }


@settings(max_examples=200, deadline=None, derandomize=True)
@given(synop_readings())
def test_an_independent_decoder_reads_every_encoded_report_as_the_register_does(
    reading: dict[str, str],
) -> None:
    """Encode with the register, decode with pymetdecoder: both must agree."""
    from pymetdecoder import synop

    from src.eregister import rules
    from src.eregister.encoders import encode
    from tests.test_eregister_send import workbook

    book = workbook(**reading)
    _, ours = rules.validate_synop(book)
    other = synop.SYNOP().decode(encode.synop_tac(book))
    assert ours.air_temperature_k == pytest.approx(
        other["air_temperature"]["value"] + 273.15
    )
    assert ours.dew_point_k == pytest.approx(
        other["dewpoint_temperature"]["value"] + 273.15
    )
    assert ours.station_pressure_pa == pytest.approx(
        other["station_pressure"]["value"] * 100
    )
    assert ours.mean_sea_level_pressure_pa == pytest.approx(
        other["sea_level_pressure"]["value"] * 100
    )
    assert ours.wind_direction_deg == other["surface_wind"]["direction"]["value"]
    assert ours.wind_speed_ms == pytest.approx(
        other["surface_wind"]["speed"]["value"] * 1852 / 3600, abs=0.05
    )
    if reading["visibility"] == "89":
        # Over 70 km: pymetdecoder gives the 70 km bound ("isGreater"); BUFR
        # carries 81 900 m by WMO B/C1 regulation 1.4.2.2.2 (rules.py).
        assert other["visibility"]["quantifier"] == "isGreater"
        assert ours.visibility_m == pytest.approx(81_900)
    else:
        assert ours.visibility_m == pytest.approx(other["visibility"]["value"])
