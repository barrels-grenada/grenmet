"""IWXXM 2025-2 TAF encoder (#1492): TAF text for TGPY (station 78958) to schema-valid XML.

The XSD tests need the fetched schemas (``tests/iwxxm_support.require_schemas``); the
parser and structure tests run everywhere.
"""

import xml.etree.ElementTree as ET
from datetime import UTC, datetime

import pytest
from defusedxml import ElementTree as safe_et

from src.iwxxm import document as iwxxm_document
from src.iwxxm import taf as iwxxm_taf
from tests.iwxxm_support import require_schemas

NS = {"i": iwxxm_document.IWXXM_NAMESPACE, "g": iwxxm_document.GML_NAMESPACE}
ISSUED = datetime(2026, 12, 15, 5, 0, tzinfo=UTC)

BASE_TAF = (
    "TAF TGPY 150500Z 1506/1612 08012KT 9999 FEW020 SCT025CB TX31/1518Z TN24/1608Z"
)
CHANGES_TAF = (
    "TAF TGPY 150500Z 1506/1612 08012G22KT 9999 -SHRA FEW020 SCT025CB "
    "BECMG 1512/1514 10008KT "
    "TEMPO 1518/1522 4000 +TSRA BKN012CB "
    "PROB30 1600/1604 3000 SHRA "
    "PROB40 TEMPO 1604/1606 2000 TSRA "
    "FM160800 VRB03KT CAVOK"
)
CAVOK_TAF = "TAF TGPY 150500Z 1506/1612 VRB03KT CAVOK"
NSW_TAF = (
    "TAF TGPY 150500Z 1506/1612 09010KT 9999 NSC TEMPO 1510/1512 RA BECMG 1514/1516 NSW"
)
CANCEL_TAF = "TAF AMD TGPY 151100Z 1506/1612 CNL"
NIL_TAF = "TAF TGPY 150500Z NIL"
AMEND_TAF = "TAF AMD TGPY 151100Z 1512/1612 09010KT 9999 VV004"


def encoded(text: str) -> ET.Element:
    taf = iwxxm_taf.parse(text, ISSUED)
    document = iwxxm_taf.encode_taf(taf)
    assert document.xml is not None
    return safe_et.fromstring(document.xml)


def test_parse_resolves_times_against_the_issue_month() -> None:
    taf = iwxxm_taf.parse(CHANGES_TAF, ISSUED)
    assert taf.icao == "TGPY"
    assert taf.issued_at == ISSUED
    assert taf.valid_from == datetime(2026, 12, 15, 6, tzinfo=UTC)
    assert taf.valid_to == datetime(2026, 12, 16, 12, tzinfo=UTC)
    assert [c.indicator for c in taf.changes] == [
        "BECOMING",
        "TEMPORARY_FLUCTUATIONS",
        "PROBABILITY_30",
        "PROBABILITY_40_TEMPORARY_FLUCTUATIONS",
        "FROM",
    ]
    assert taf.changes[-1].start == datetime(2026, 12, 16, 8, tzinfo=UTC)
    assert taf.changes[-1].cavok


def test_validity_rolling_into_the_next_month() -> None:
    taf = iwxxm_taf.parse(
        "TAF TGPY 312300Z 0100/0206 09010KT 9999 FEW020",
        datetime(2026, 12, 31, 23, 0, tzinfo=UTC),
    )
    assert taf.valid_from == datetime(2027, 1, 1, 0, tzinfo=UTC)
    assert taf.valid_to == datetime(2027, 1, 2, 6, tzinfo=UTC)


def test_hour_24_is_the_end_of_the_day() -> None:
    taf = iwxxm_taf.parse("TAF TGPY 150500Z 1506/1624 09010KT 9999 FEW020", ISSUED)
    assert taf.valid_to == datetime(2026, 12, 17, 0, tzinfo=UTC)


def test_a_non_ascii_digit_issue_time_is_not_echoed_as_a_missing_z() -> None:
    with pytest.raises(iwxxm_taf.TafParseError) as caught:
        iwxxm_taf.parse(
            "TAF TGPY \u0661\u0668\u0660\u0664\u0660\u0660 1806/1906 10013KT", ISSUED
        )
    assert "\u0661" not in str(caught.value)
    assert "letter Z" not in str(caught.value)


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("METAR TGPY 150500Z", "does not start with TAF"),
        ("TAF TGPY 1506/1612 09010KT", "issue time"),
        ("TAF TGPY 150500Z 09010KT 9999", "validity period"),
        ("TAF TGPY 150500Z 1512/1506 09010KT", "must end after it starts"),
        ("TAF TGPY 150500Z 1506/1612 09010KT 9999 XYZ", "XYZ is not a group"),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 TEMPO 5000",
            "followed by YYG1G1/YYG2G2",
        ),
        ("TAF TGPY 150500Z 1506/1612 CNL 9999", "CNL ends the message"),
        ("TAF TGPY 150500Z 1530/1612 09010KT", "not a valid time"),
        ("TAF TGPY 150500Z 1506/1625 09010KT", "not a valid time"),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 FM140000 09010KT",
            "outside the validity",
        ),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 TEMPO 1504/1508 RA",
            "outside the validity",
        ),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 FM151000 09010KT FM151000 09010KT",
            "not after",
        ),
        ("TAF TGPY 150500Z 1506/1612 09010KT 10010KT", "wind appears twice"),
        ("TAF TGPY 150500Z 1506/1612 09010KT 9999 8000", "visibility appears twice"),
        ("TAF TGPY 150500Z 1506/1612 09010KT NSC FEW020", "NSC cannot be combined"),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 NSC TEMPO 1510/1512 NSW RA",
            "NSW cannot be combined",
        ),
        ("TAF TGPY 150500Z 1506/1612 09010KT CAVOK RA", "CAVOK cannot be combined"),
        (
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 TX31/1518Z TX32/1519Z",
            "TX appears twice",
        ),
        (
            "TAF TGPY COR 162200Z 1700/1724 11012KT 9999 FEW020",
            "COR comes before the station",
        ),
        (
            "TAF TGPY AMD 162200Z 1700/1724 11012KT 9999 FEW020",
            "AMD comes before the station",
        ),
        (
            "TAF TGPY CCA 162200Z 1700/1724 11012KT 9999 FEW020",
            "CCA comes before the station",
        ),
        (
            "TAF TGPY 180400 1806/1906 10013KT 9999 FEW020",
            "needs the letter Z after 180400",
        ),
        ("TAF TGPY 150500Z 1506/1612 09010KT " + "A" * 5000, "longer than"),
    ],
)
def test_unreadable_text_is_refused_with_the_reason(text: str, reason: str) -> None:
    with pytest.raises(iwxxm_taf.TafParseError, match=reason):
        iwxxm_taf.parse(text, ISSUED)
    record = iwxxm_taf.record_for_taf(text=text, issued_at=ISSUED)
    assert record["xml"] is None
    assert record["valid"] is False
    assert reason in record["errors"][0]


def test_unknown_aerodrome_is_a_gap_not_a_document() -> None:
    result = iwxxm_taf.encode_taf(iwxxm_taf.parse("TAF TGXX 150500Z NIL", ISSUED))
    assert result.xml is None
    assert "TGXX" in result.gaps[0]


def test_base_forecast_structure() -> None:
    root = encoded(BASE_TAF)
    assert root.tag == f"{{{iwxxm_document.IWXXM_NAMESPACE}}}TAF"
    assert root.get("reportStatus") == "NORMAL"
    assert root.get("isCancelReport") is None
    begin = root.find("i:validPeriod/g:TimePeriod/g:beginPosition", NS)
    assert begin is not None
    assert begin.text == "2026-12-15T06:00:00Z"

    forecast = root.find("i:baseForecast/i:MeteorologicalAerodromeForecast", NS)
    assert forecast is not None
    assert forecast.get("cloudAndVisibilityOK") == "false"
    assert forecast.get("changeIndicator") is None
    wind = forecast.find("i:surfaceWind/i:AerodromeSurfaceWindForecast", NS)
    assert wind is not None
    assert wind.get("variableWindDirection") == "false"

    speed = wind.find("i:meanWindSpeed", NS)
    assert speed is not None
    assert speed.text == "12"
    assert speed.get("uom") == "[kn_i]"

    layers = forecast.findall(
        "i:cloud/i:AerodromeCloudForecast/i:layer/i:CloudLayer", NS
    )
    assert len(layers) == 2
    assert forecast.find("i:temperature//i:maximumAirTemperature", NS) is not None
    assert root.findall("i:changeForecast", NS) == []


def test_change_groups_carry_their_indicator_and_period() -> None:
    root = encoded(CHANGES_TAF)
    changes = root.findall("i:changeForecast/i:MeteorologicalAerodromeForecast", NS)
    assert [c.get("changeIndicator") for c in changes] == [
        "BECOMING",
        "TEMPORARY_FLUCTUATIONS",
        "PROBABILITY_30",
        "PROBABILITY_40_TEMPORARY_FLUCTUATIONS",
        "FROM",
    ]
    end = changes[0].find("i:phenomenonTime/g:TimePeriod/g:endPosition", NS)
    assert end is not None
    assert end.text == "2026-12-15T14:00:00Z"

    fm_end = changes[-1].find("i:phenomenonTime/g:TimePeriod/g:endPosition", NS)
    assert fm_end is not None
    assert fm_end.text == "2026-12-16T12:00:00Z"

    assert changes[-1].get("cloudAndVisibilityOK") == "true"
    assert changes[-1].find("i:cloud", NS) is None


def test_cavok_carries_no_visibility_weather_or_cloud() -> None:
    root = encoded(CAVOK_TAF)
    forecast = root.find("i:baseForecast/i:MeteorologicalAerodromeForecast", NS)
    assert forecast is not None
    assert forecast.get("cloudAndVisibilityOK") == "true"
    for name in ("prevailingVisibility", "weather", "cloud"):
        assert forecast.find(f"i:{name}", NS) is None
    wind = forecast.find("i:surfaceWind/i:AerodromeSurfaceWindForecast", NS)
    assert wind is not None
    assert wind.get("variableWindDirection") == "true"

    assert wind.find("i:meanWindDirection", NS) is None


def test_cancelled_taf_has_no_forecast() -> None:
    root = encoded(CANCEL_TAF)
    assert root.get("reportStatus") == "AMENDMENT"
    assert root.get("isCancelReport") == "true"
    assert root.find("i:cancelledReportValidPeriod", NS) is not None
    for name in ("validPeriod", "baseForecast", "changeForecast"):
        assert root.find(f"i:{name}", NS) is None


def test_nil_taf_has_only_issue_time_and_aerodrome() -> None:
    root = encoded(NIL_TAF)
    assert root.get("reportStatus") == "NORMAL"
    assert [child.tag.split("}")[1] for child in root] == ["issueTime", "aerodrome"]


def test_nsw_and_nsc_are_nil_reasons() -> None:
    root = encoded(NSW_TAF)
    base = root.find("i:baseForecast/i:MeteorologicalAerodromeForecast", NS)
    assert base is not None
    cloud = base.find("i:cloud", NS)
    assert cloud is not None
    assert cloud.get("nilReason", "").endswith("nothingOfOperationalSignificance")
    changes = root.findall("i:changeForecast/i:MeteorologicalAerodromeForecast", NS)
    weather = changes[1].find("i:weather", NS)
    assert weather is not None
    assert weather.get("nilReason", "").endswith("nothingOfOperationalSignificance")


def test_one_temperature_is_a_gap() -> None:
    taf = iwxxm_taf.parse(
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 TX31/1518Z", ISSUED
    )
    assert "TX and TN" in iwxxm_taf.encode_taf(taf).gaps[0]


def test_same_text_gives_the_same_document() -> None:
    first = iwxxm_taf.encode_taf(iwxxm_taf.parse(CHANGES_TAF, ISSUED))
    second = iwxxm_taf.encode_taf(iwxxm_taf.parse(CHANGES_TAF, ISSUED))
    assert first.xml == second.xml


@pytest.mark.parametrize(
    "text",
    [BASE_TAF, CHANGES_TAF, CAVOK_TAF, NSW_TAF, CANCEL_TAF, NIL_TAF, AMEND_TAF],
    ids=["base", "changes", "cavok", "nsw", "cancel", "nil", "amend"],
)
def test_document_validates_against_the_iwxxm_xsd(text: str) -> None:
    require_schemas()
    record = iwxxm_taf.record_for_taf(text=text, issued_at=ISSUED)
    assert record["errors"] == []
    assert record["valid"] is True
    assert record["version"] == iwxxm_document.IWXXM_VERSION
    assert record["xml"] is not None


def test_a_broken_document_fails_the_xsd() -> None:
    require_schemas()
    record = iwxxm_taf.record_for_taf(text=BASE_TAF, issued_at=ISSUED)
    broken = str(record["xml"]).replace("<iwxxm:validPeriod>", "<iwxxm:bogus>", 1)
    assert iwxxm_document.schema_errors(broken)


def test_record_without_schemas_is_kept_with_a_note(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(iwxxm_document, "schemas_installed", lambda: False)
    record = iwxxm_taf.record_for_taf(text=BASE_TAF, issued_at=ISSUED)
    assert record["valid"] is None
    assert record["note"] == iwxxm_document.SCHEMAS_MISSING_NOTE
    assert record["xml"] is not None


@pytest.mark.parametrize(
    ("text", "status"),
    [
        ("TAF COR TGPY 150500Z 1506/1612 09010KT 9999 FEW020", "CORRECTION"),
        ("TAF CCA TGPY 150500Z 1506/1612 09010KT 9999 FEW020", "CORRECTION"),
        ("TAF AMD TGPY 150500Z 1506/1612 09010KT 9999 FEW020", "AMENDMENT"),
        ("TAF AMD CCA TGPY 150500Z 1506/1612 09010KT 9999 FEW020", "CORRECTION"),
    ],
)
def test_report_status(text: str, status: str) -> None:
    taf = iwxxm_taf.parse(text, ISSUED)
    assert taf.status == status
    assert taf.amended == (" AMD " in text)
    assert encoded(text).get("reportStatus") == status


def test_february_and_leap_day_rollover() -> None:
    leap = iwxxm_taf.parse(
        "TAF TGPY 282300Z 2900/0106 09010KT 9999 FEW020",
        datetime(2028, 2, 28, 23, 0, tzinfo=UTC),
    )
    assert leap.valid_from == datetime(2028, 2, 29, 0, tzinfo=UTC)
    assert leap.valid_to == datetime(2028, 3, 1, 6, tzinfo=UTC)
    plain = iwxxm_taf.parse(
        "TAF TGPY 282300Z 0100/0206 09010KT 9999 FEW020",
        datetime(2027, 2, 28, 23, 0, tzinfo=UTC),
    )
    assert plain.valid_from == datetime(2027, 3, 1, 0, tzinfo=UTC)
    with pytest.raises(iwxxm_taf.TafParseError):
        iwxxm_taf.parse(
            "TAF TGPY 282300Z 3006/3012 09010KT", datetime(2027, 2, 28, 23, tzinfo=UTC)
        )


def test_extra_weather_token_is_encoded() -> None:
    root = encoded("TAF TGPY 150500Z 1506/1612 09010KT 9999 BCFG FEW020")
    weather = root.find(
        "i:baseForecast/i:MeteorologicalAerodromeForecast/i:weather", NS
    )
    assert weather is not None
    href = weather.get("{http://www.w3.org/1999/xlink}href", "")
    assert href.endswith("/BCFG")


def test_long_token_is_truncated_in_the_reason() -> None:
    record = iwxxm_taf.record_for_taf(
        text="TAF TGPY 150500Z 1506/1612 09010KT " + "Z" * 200, issued_at=ISSUED
    )
    assert len(record["errors"][0]) < 120


def test_hour_24_with_minutes_is_refused() -> None:
    with pytest.raises(iwxxm_taf.TafParseError, match="hour 24"):
        iwxxm_taf.parse(
            "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 FM162430 09010KT", ISSUED
        )


@pytest.mark.parametrize(
    "text",
    [
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 RA FEW020 TEMPO 1510/1512 NSW",
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 BECMG 1510/1512 NSC",
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 BECMG 1610/1612 08010KT",
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 TEMPO 1506/1508 4000 RA",
        "TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 FM150600 08010KT 9999 SCT020",
    ],
    ids=[
        "nsw-after-rain",
        "nsc-after-cloud",
        "ends-at-valid-to",
        "starts-at-valid-from",
        "fm-at-valid-from",
    ],
)
def test_edge_groups_stay_accepted(text: str) -> None:
    require_schemas()
    record = iwxxm_taf.record_for_taf(text=text, issued_at=ISSUED)
    assert record["errors"] == []
    assert record["valid"] is True


@pytest.mark.parametrize("token", ["FM161200", "FM161300"])
def test_fm_at_or_after_valid_to_is_refused(token: str) -> None:
    with pytest.raises(iwxxm_taf.TafParseError, match="outside the validity"):
        iwxxm_taf.parse(
            f"TAF TGPY 150500Z 1506/1612 09010KT 9999 FEW020 {token} 08010KT", ISSUED
        )


def test_a_wind_of_100_kt_or_more_says_above_99() -> None:
    text = "TAF TGPY 241600Z 2418/2518 120P99GP99KT 0800 +RA OVC005="
    issued = datetime(2026, 12, 24, 16, tzinfo=UTC)
    record = iwxxm_taf.record_for_taf(text=text, issued_at=issued)
    xml = record["xml"]
    for name in ("meanWindSpeed", "windGustSpeed"):
        assert f'<iwxxm:{name} uom="[kn_i]">99</iwxxm:{name}>' in xml
        assert f"<iwxxm:{name}Operator>ABOVE</iwxxm:{name}Operator>" in xml
    require_schemas()
    assert (record["valid"], record["errors"]) == (True, [])
