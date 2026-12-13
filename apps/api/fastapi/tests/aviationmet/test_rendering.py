"""Text form of a warning, written from the structured record."""

from datetime import UTC, datetime

from src.aviationmet import rendering
from src.aviationmet.models import AviationWarning


def _warning(**fields: object) -> AviationWarning:
    base: dict[str, object] = {
        "kind": "aerodrome",
        "aerodrome": "TGPY",
        "phenomenon": "thunderstorm",
        "observed": True,
        "trend": "intensifying",
        "valid_from": datetime(2026, 12, 10, 12, 0, tzinfo=UTC),
        "valid_to": datetime(2026, 12, 10, 16, 0, tzinfo=UTC),
        "sequence": 2,
    }
    return AviationWarning(**{**base, **fields})


def test_aerodrome_warning_text() -> None:
    warning = _warning(wind_direction_deg=90, wind_speed_kt=25, gust_kt=40)
    assert rendering.render_warning(warning) == (
        "TGPY AD WRNG 2 VALID 101200/101600 TS OBS WIND 090/25KT GUST 40KT INTSF"
    )


def test_draft_has_no_number_and_forecast_wind_without_direction() -> None:
    warning = _warning(
        sequence=None, observed=False, wind_speed_kt=30, trend="no_change"
    )
    assert rendering.render_warning(warning) == (
        "TGPY AD WRNG VALID 101200/101600 TS FCST WIND 30KT NC"
    )


def test_wind_shear_text_with_runway_and_remarks() -> None:
    warning = _warning(
        kind="wind_shear", phenomenon="wind_shear", runway="10", remarks="Rep by pilot"
    )
    assert rendering.render_warning(warning) == (
        "TGPY WS WRNG 2 VALID 101200/101600 OBS WS RWY 10 INTSF RMK REP BY PILOT"
    )


def test_cancellation_names_the_warning_it_ends() -> None:
    warning = _warning(cancel_sequence=3)
    assert rendering.render_cancellation(warning) == (
        "TGPY AD WRNG 3 VALID 101200/101600 CNL AD WRNG 2 101200/101600"
    )
