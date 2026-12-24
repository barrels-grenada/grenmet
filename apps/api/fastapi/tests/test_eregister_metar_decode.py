"""Decoding a METAR for GMS Pro: wind, visibility, ceiling and flight category."""

import pytest

from src.eregister.metar_decode import decode, flight_category

SM = 1609.344


@pytest.mark.parametrize(
    ("visibility_m", "ceiling_ft", "expected"),
    [
        # Ceiling boundaries (visibility clear): <500 LIFR, 500-<1000 IFR,
        # 1000-3000 MVFR, >3000 VFR.
        (9999, 499, "LIFR"),
        (9999, 500, "IFR"),
        (9999, 999, "IFR"),
        (9999, 1000, "MVFR"),
        (9999, 3000, "MVFR"),
        (9999, 3001, "VFR"),
        (9999, None, "VFR"),
        # Visibility boundaries (no ceiling): <1 SM LIFR, 1-<3 IFR, 3-5 MVFR, >5 VFR.
        (1600, None, "LIFR"),  # 0.994 SM
        (1610, None, "IFR"),  # just over 1 SM
        (4800, None, "IFR"),  # 2.98 SM
        (4830, None, "MVFR"),  # just over 3 SM
        (8046, None, "MVFR"),  # 5 SM
        (8050, None, "VFR"),  # just over 5 SM
        # The worse of the two decides.
        (800, 5000, "LIFR"),
        (9999, 400, "LIFR"),
        (3000, 3500, "IFR"),
        (6000, 2500, "MVFR"),
        # No visibility: no category.
        (None, 200, None),
        (None, None, None),
    ],
)
def test_flight_category_boundaries(visibility_m, ceiling_ft, expected) -> None:
    assert flight_category(visibility_m=visibility_m, ceiling_ft=ceiling_ft) == expected


def test_decodes_the_main_body() -> None:
    result = decode("METAR TGPY 191200Z 07012G22KT 9999 FEW020 BKN025 31/24 Q1014=")
    assert (result.wind_direction_deg, result.wind_speed_kt, result.wind_gust_kt) == (
        70,
        12,
        22,
    )
    assert result.visibility_m == 9999
    assert result.ceiling_ft == 2500  # FEW is not a ceiling
    assert result.flight_category == "MVFR"


def test_an_impossible_wind_or_gust_is_left_out() -> None:
    gust = decode("METAR TGPY 221400Z 07015G251KT 9999 BKN040 27/23 Q1014")
    assert (gust.wind_speed_kt, gust.wind_gust_kt) == (15, None)
    speed = decode("METAR TGPY 221400Z 070251KT 9999 BKN040 27/23 Q1014")
    assert speed.wind_speed_kt is None
    assert speed.visibility_m == 9999
    assert decode("070250G250KT").wind_gust_kt == 250


@pytest.mark.parametrize("typed", ["99915G25KT", "999 15KT", "36115KT"])
def test_a_direction_above_360_gives_no_wind(typed: str) -> None:
    result = decode(f"METAR TGPY 221400Z {typed} 9999 BKN040 27/23 Q1014")
    assert (result.wind_direction_deg, result.wind_variable) == (None, False)
    assert (result.wind_speed_kt, result.wind_gust_kt) == (None, None)
    assert (result.visibility_m, result.ceiling_ft) == (9999, 4000)


@pytest.mark.parametrize(
    ("typed", "metres", "category"),
    [
        ("0800NDV", 800, "LIFR"),
        ("0800 NDV", 800, "LIFR"),
        ("9999NDV", 9999, "MVFR"),
        ("////NDV", None, None),
    ],
)
def test_a_visibility_of_an_automatic_station_is_read(
    typed: str, metres: int | None, category: str | None
) -> None:
    result = decode(f"METAR TGPY 221400Z AUTO 07015KT {typed} BKN025 27/23 Q1014")
    assert (result.visibility_m, result.flight_category) == (metres, category)


def test_a_visibility_is_not_read_as_the_start_of_a_wind() -> None:
    result = decode("METAR TGPY 221400Z 0800 5KT BKN040 27/23 Q1014")
    assert (result.visibility_m, result.wind_speed_kt) == (800, None)
    assert decode("36015KT 9999").wind_direction_deg == 360


def test_cavok_is_clear_and_variable_wind_has_no_direction() -> None:
    result = decode("METAR TGPY 191200Z VRB02KT CAVOK 30/24 Q1013")
    assert result.wind_variable
    assert result.wind_direction_deg is None
    assert (result.visibility_m, result.ceiling_ft) == (9999, None)
    assert result.flight_category == "VFR"


def test_vertical_visibility_is_the_ceiling_and_trends_are_ignored() -> None:
    result = decode(
        "METAR TGPY 191200Z 00000KT 0800 FG VV002 24/24 Q1010 BECMG 9999 NSC"
    )
    assert result.wind_speed_kt == 0
    assert (result.visibility_m, result.ceiling_ft) == (800, 200)
    assert result.flight_category == "LIFR"


@pytest.mark.parametrize(
    ("groups", "ceiling", "category"),
    [
        ("9999 BKN008///", 800, "IFR"),
        ("9999NDV BKN008///", 800, "IFR"),
        ("9999 OVC004///", 400, "LIFR"),
        ("9999 FEW004/// BKN012///", 1200, "MVFR"),
        ("9999 BKN012/// VV008", 800, "IFR"),
    ],
)
def test_a_cloud_whose_kind_was_not_observed_is_a_ceiling_too(
    groups: str, ceiling: int, category: str
) -> None:
    result = decode(f"METAR TGPY 221400Z AUTO 07015KT {groups} 27/23 Q1014")
    assert (result.ceiling_ft, result.flight_category) == (ceiling, category)


def test_overcast_below_a_few_layers_takes_the_lowest_ceiling_layer() -> None:
    result = decode("METAR TGPY 191200Z 09005KT 9999 SCT008 OVC012 27/24 Q1012")
    assert result.ceiling_ft == 1200
    assert result.flight_category == "MVFR"


@pytest.mark.parametrize(
    ("groups", "ceiling", "category"),
    [
        # The height was not observed.
        ("9999 BKN///", None, None),
        ("9999 OVC///CB", None, None),
        ("9999 FEW020 BKN///", None, None),
        # IFR already: it stands, a lower ceiling could only make it worse.
        ("3000 BR VV///", None, "IFR"),
        ("2000 +TSRA //////CB", None, "IFR"),
        ("9999 BKN008 //////CB", 800, "IFR"),
        # MVFR and VFR would claim too much.
        ("6000 BKN///", None, None),
        # The amount was not observed: the layer can be a ceiling.
        ("9999 //////", None, None),
        ("9999 ///015", None, None),
        ("9999 FEW020 //////CB", None, None),
        # No cloud group at all, and one that cannot be read.
        ("9999", None, None),
        ("9999 FEW020 BKN0I5", None, None),
        ("9999 FEW020 OVC", None, None),
        ("9999 FEW020 VV02", None, None),
        ("9999 FEW020 VV0O2", None, None),
        ("9999 FEW020 VV", None, None),
        ("9999 FEW020 BNK008", None, None),
        ("9999 FEW020 0VC008", None, None),
        # A layer of unknown amount below the stated ceiling can be a lower one.
        ("9999 BKN040 ///015", 4000, None),
        ("9999 BKN015 //////CB", 1500, None),
        ("9999 FEW020 ///", None, None),
        ("9999 FEW020 ///CB", None, None),
        ("9999 FEW020 ///015///", None, None),
        ("9999 FEW020 /////////", None, None),
        # A stated layer stays the highest the ceiling can be.
        ("9999 BKN/// OVC010", 1000, None),
        # LIFR already: nothing is worse.
        ("0400 FG VV///", None, "LIFR"),
        ("9999 BKN003 //////CB", 300, "LIFR"),
    ],
)
def test_a_ceiling_that_was_not_observed_is_unknown_not_absent(
    groups: str, ceiling: int | None, category: str | None
) -> None:
    result = decode(f"METAR TGPY 221400Z 07015KT {groups} 27/23 Q1014")
    assert result.ceiling_unknown
    assert (result.ceiling_ft, result.flight_category) == (ceiling, category)


@pytest.mark.parametrize(
    "groups",
    [
        "CAVOK",
        "9999 NSC",
        "9999 NCD",
        "9999 SKC",
        "9999 CLR",
        "9999 FEW020",
        "9999 SCT///",  # not a ceiling at any height
    ],
)
def test_a_sky_without_a_ceiling_is_known(groups: str) -> None:
    result = decode(f"METAR TGPY 221400Z 07015KT {groups} 27/23 Q1014 TEMPO BKN///")
    assert (result.ceiling_ft, result.ceiling_unknown) == (None, False)
    assert result.flight_category == "VFR"


def test_a_measured_ceiling_is_known() -> None:
    for groups in ("BKN025", "OVC004///", "VV002", "VV000"):
        result = decode(f"METAR TGPY 221400Z 07015KT 9999 {groups} 27/23 Q1014")
        assert result.ceiling_ft is not None
        assert not result.ceiling_unknown


@pytest.mark.parametrize("cloud", ["NSC", "FEW020", "BKN020"])
@pytest.mark.parametrize(
    "report",
    [
        # One element at a time that was not observed; VVTS is an aerodrome.
        "METAR VVTS 221400Z 07015KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z /////KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z //////KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z ///15KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z ///100KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z /////G//KT 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z /////MPS 9999 {} 27/23 Q1014",
        "METAR TGPY 221400Z 07015KT //// {} 27/23 Q1014",
        "METAR TGPY 221400Z 07015KT ////NDV {} 27/23 Q1014",
        "METAR TGPY 221400Z 07015KT ////SM {} 27/23 Q1014",
        "METAR TGPY 221400Z 07015KT 9999 // {} 27/23 Q1014",
        "METAR TGPY 221400Z 07015KT 9999 {} ///21 Q1013",
        "METAR TGPY 221400Z 07015KT 9999 {} ///M01 Q1013",
        "METAR TGPY 221400Z 07015KT 9999 {} ///// Q1013",
        "METAR TGPY 221400Z 07015KT 9999 {} 27/// Q1013",
        "METAR TGPY 221400Z 07015KT 9999 {} 27/23 Q////",
        "METAR TGPY 221400Z 07015KT 9999 {} 27/23 Q1013 RE// W///S/",
        "METAR TGPY 221400Z 07015KT 9999 R10/////// {} 27/23 Q1013",
    ],
)
def test_another_element_that_was_not_observed_is_not_an_unknown_ceiling(
    report: str, cloud: str
) -> None:
    result = decode(report.format(cloud))
    assert not result.ceiling_unknown
    assert result.ceiling_ft == (2000 if cloud == "BKN020" else None)
    if result.visibility_m is not None:
        assert result.flight_category == ("MVFR" if cloud == "BKN020" else "VFR")


def test_an_unknown_ceiling_stays_unknown_beside_a_missing_temperature() -> None:
    for cloud in ("BKN///", "VV///", "//////", "///015"):
        for temperature in ("///21", "/////"):
            result = decode(
                f"METAR TGPY 221400Z 07015KT 9999 {cloud} {temperature} Q1013"
            )
            assert (result.ceiling_unknown, result.flight_category) == (True, None)


@pytest.mark.parametrize("unknown", ["///040CB", "///015", "///040///"])
def test_an_unknown_layer_above_a_stated_ceiling_changes_nothing(unknown: str) -> None:
    result = decode(f"METAR TGPY 221400Z 07015KT 9999 BKN015 {unknown} 27/23 Q1014")
    assert (result.ceiling_ft, result.ceiling_unknown) == (1500, False)
    assert result.flight_category == "MVFR"


@pytest.mark.parametrize(
    "report",
    [
        "METAR TGPY 221400Z /// 15KT 9999 NSC 27/23 Q1014",  # a blank in the wind
        "METAR TGPY 221400Z 07015KT 9999 RRA NSC 27/23 Q1014",  # weather
        "METAR TGPY 221400Z 07015KT 9999 NSC 27/23 Q1013.9",  # after the cloud
        # A few or scattered layer is no ceiling, whatever is typed after it.
        "METAR TGPY 221400Z 07015KT 9999 FEW018 SCT039?31/25 Q1010",
        "METAR TGPY 2214Z 07015KT 9999 NSC 27/23 Q1014",  # before it
        "METAR TGPY 221400Z 07015KT 060V120 9999 R10/1200U -RA NSC 27/23 Q1014",
    ],
)
def test_a_fault_outside_the_cloud_is_not_an_unknown_ceiling(report: str) -> None:
    result = decode(report)
    assert (result.ceiling_ft, result.ceiling_unknown) == (None, False)
    assert result.flight_category == "VFR"


@pytest.mark.parametrize("cloud", ["///008", "BNK008", "//////CB"])
@pytest.mark.parametrize("start", ["07015KT 9999", "07015KT ////", "07015KT"])
@pytest.mark.parametrize("end", ["1013", "////", "/////KT", "15KT"])
def test_a_group_after_the_temperature_does_not_hide_the_cloud(
    start: str, cloud: str, end: str
) -> None:
    result = decode(f"METAR TGPY 221400Z {start} FEW020 {cloud} 27/23 {end}")
    assert (result.ceiling_ft, result.ceiling_unknown) == (None, True)


@pytest.mark.parametrize(
    "groups",
    [
        "9999 FEW020 ///008 27/23 1014",  # a pressure without its Q
        "9999 FEW020 //////CB 27/23 1014",
        "9999 FEW020 /// 27/23 1014",
        "9999 FEW020 ///008 27/23 ////",
        "9999 27/23 FEW020 ///008 Q1014",
        "9999 ///008 5000 FEW020 27/23 Q1014",
        "/// 07015KT 9999 FEW020 27/23 Q1014",  # the wind is complete
        "9999 27/23 FEW020 VV00O Q1014",
        "9999 FEW020 /// 15KT 27/23 Q1014",  # not the place of the wind
        "9999 /// 15KT FEW020 27/23 Q1014",
        "9999 FEW020 SCT030BKN008 27/23 Q1014",  # no space between two layers
        "9999 SCT030OVC008 27/23 Q1014",
        "9999 SCT030VV/// 27/23 Q1014",
        "9999 FEW020///008 27/23 Q1014",
        "9999 FEW020 RABKN008 27/23 Q1014",
    ],
)
def test_an_unknown_layer_counts_wherever_it_stands(groups: str) -> None:
    result = decode(f"METAR TGPY 221400Z 07015KT {groups}")
    assert (result.ceiling_ft, result.ceiling_unknown) == (None, True)
    assert result.flight_category is None


@pytest.mark.parametrize("wind", ["07015KT", "VRB05KT", "07015G25KT", "/////KT"])
def test_a_blank_before_a_complete_wind_is_an_unknown_layer(wind: str) -> None:
    result = decode(f"METAR TGPY 221400Z 9999 FEW020 /// {wind} 27/23 Q1014")
    assert (result.ceiling_ft, result.ceiling_unknown) == (None, True)
    assert result.flight_category is None
