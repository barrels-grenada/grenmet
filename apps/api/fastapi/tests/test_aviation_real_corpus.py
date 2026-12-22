"""Our TAF and METAR readers against real messages and an independent decode.

The hand-written examples in ``test_iwxxm_taf.py`` show what we meant to support;
this file shows what the world actually sends. ``tests/fixtures/aviation_corpus``
holds real TAFs for TGPY and eleven neighbouring aerodromes and real TGPY METARs,
each with the values the Aviation Weather Center decoded from it
(``scripts/fetch_aviation_corpus.py`` records them; no test touches the network).

Three kinds of check:

- **Differential:** every value our reader takes from a message equals the reference
  decode. Two independent readers agreeing on hundreds of real messages is far stronger
  evidence than expected values written by the author of the code.
- **Baseline:** the real messages we refuse, and the real METARs where we differ from
  the reference, are listed with the reason in ``baseline.json``. Every entry today is
  a malformed message. A reader change that starts refusing a good message, or starts
  accepting a bad one, changes that list and fails here until the list is reviewed.
- **Conformance:** every real TGPY TAF we accept becomes IWXXM that passes the WMO
  schema and Schematron rules, and the official WMO example messages behave as
  documented.

A generated round-trip test (Hypothesis) covers the shapes fifteen days of Caribbean
weather never produce.
"""

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from src.eregister import awc, metar_decode
from src.iwxxm import document as iwxxm_document
from src.iwxxm import taf as iwxxm_taf
from src.iwxxm.aviation_rules import validate_aviation
from tests.iwxxm_support import require_schemas

CORPUS = Path(__file__).parent / "fixtures" / "aviation_corpus"
HOME = "TGPY"
# The corpus must stay big enough to mean something if it is ever re-recorded.
MIN_TAFS = 150
MIN_HOME_TAFS = 40
MIN_METARS = 300

# Reference change indicator and probability -> our change indicator.
INDICATORS: dict[tuple[str | None, int | None], str | None] = {
    (None, None): None,
    ("BECMG", None): "BECOMING",
    ("TEMPO", None): "TEMPORARY_FLUCTUATIONS",
    ("FM", None): "FROM",
    ("PROB", 30): "PROBABILITY_30",
    ("PROB", 40): "PROBABILITY_40",
    ("TEMPO", 30): "PROBABILITY_30_TEMPORARY_FLUCTUATIONS",
    ("TEMPO", 40): "PROBABILITY_40_TEMPORARY_FLUCTUATIONS",
}


def _load(name: str) -> Any:
    return json.loads((CORPUS / name).read_text(encoding="utf-8"))


TAFS: list[dict[str, Any]] = _load("tafs.json")["messages"]
METARS: list[dict[str, Any]] = _load("metars_tgpy.json")["messages"]
BASELINE: dict[str, Any] = _load("baseline.json")


def _when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def _parse(message: dict[str, Any]) -> iwxxm_taf.Taf | str:
    """The parsed TAF, or the reason it was refused."""
    try:
        return iwxxm_taf.parse(message["raw"], _when(message["issued"]))
    except iwxxm_taf.TafParseError as exc:
        return str(exc)


def _accepted() -> list[tuple[dict[str, Any], iwxxm_taf.Taf]]:
    pairs = []
    for message in TAFS:
        parsed = _parse(message)
        if not isinstance(parsed, str):
            pairs.append((message, parsed))
    return pairs


def _show(found: dict[str, Any]) -> str:
    return json.dumps(found, indent=2, sort_keys=True, default=str)


# --- the corpus itself -------------------------------------------------------------


def test_the_corpus_is_large_and_says_where_it_came_from() -> None:
    assert len(TAFS) >= MIN_TAFS
    assert sum(m["station"] == HOME for m in TAFS) >= MIN_HOME_TAFS
    assert len(METARS) >= MIN_METARS
    for name in ("tafs.json", "metars_tgpy.json"):
        header = _load(name)
        assert header["source"]
        assert datetime.fromisoformat(header["retrieved"]).tzinfo is None


# --- TAF: baseline of refused real messages ----------------------------------------


def test_the_refused_real_tafs_are_exactly_the_reviewed_list() -> None:
    refused = {
        message["raw"]: parsed
        for message in TAFS
        if isinstance(parsed := _parse(message), str)
    }
    assert refused == BASELINE["taf_refused"], (
        "The set of real TAFs the reader refuses changed. Read each one: if the "
        "change is intended, replace taf_refused in baseline.json with:\n"
        + _show(refused)
    )


def test_most_real_home_tafs_are_accepted() -> None:
    home = [m for m in TAFS if m["station"] == HOME]
    accepted = [m for m in home if not isinstance(_parse(m), str)]
    # 49 of 53 when recorded; the four refused are malformed (see baseline.json).
    assert len(accepted) / len(home) >= 0.9


def test_the_coding_rules_and_the_reader_refuse_the_same_real_tafs() -> None:
    """Two parsers written apart: a coding error on a TAF the reader accepts is a false
    alarm for the forecaster, and a refused TAF without one is a fault nobody sees."""
    flagged = {
        message["raw"]
        for message in TAFS
        if any(
            issue.severity == "error"
            for issue in validate_aviation(
                "TAF",
                message["station"],
                message["raw"],
                issued_at=_when(message["issued"]),
            )
        )
    }
    assert flagged == set(BASELINE["taf_refused"])


def test_a_real_taf_issued_the_evening_before_is_not_called_late() -> None:
    late = [
        message["raw"]
        for message in TAFS
        if any(
            issue.code == "issue_after_start"
            for issue in validate_aviation(
                "TAF",
                message["station"],
                message["raw"],
                issued_at=_when(message["issued"]),
            )
        )
        and _when(message["issued"]).timestamp() < message["valid_from"]
    ]
    assert late == []


# --- TAF: differential against the reference decode --------------------------------


METRES_PER_STATUTE_MILE = 1609.344
UNLIMITED_VISIBILITY_M = 9999


def _reference_visibility(forecast: iwxxm_taf.Forecast) -> str:
    """Our visibility as the reference writes it: statute miles, ``6+`` when unlimited."""
    if forecast.cavok:
        return "6+"
    if forecast.visibility_m is None:
        return ""
    if forecast.visibility_m >= UNLIMITED_VISIBILITY_M:
        return "6+"
    return f"{round(forecast.visibility_m / METRES_PER_STATUTE_MILE, 2):g}"


def _taf_differences(message: dict[str, Any], taf: iwxxm_taf.Taf) -> dict[str, Any]:
    found: dict[str, Any] = {}

    def differ(name: str, ours: object, reference: object) -> None:
        if ours != reference:
            found[name] = {"ours": ours, "reference": reference}

    assert taf.valid_from is not None
    assert taf.valid_to is not None
    differ("valid_from", int(taf.valid_from.timestamp()), message["valid_from"])
    differ("valid_to", int(taf.valid_to.timestamp()), message["valid_to"])
    ours = [taf.base, *taf.changes] if taf.base is not None else []
    theirs = message["forecasts"]
    differ("groups", len(ours), len(theirs))
    for number, (forecast, reference) in enumerate(zip(ours, theirs, strict=False)):
        at = f"group {number}"
        differ(f"{at} start", int(forecast.start.timestamp()), reference["timeFrom"])
        differ(
            f"{at} indicator",
            forecast.indicator,
            INDICATORS[(reference["fcstChange"], reference["probability"])],
        )
        # The reference carries earlier values forward into a BECMG group and we keep
        # each group as written, so there only what we read is compared. Every other
        # group is compared both ways: a value the reference read and we dropped is a
        # difference too.
        carried = reference["fcstChange"] == "BECMG"
        if forecast.wind_knots is not None or not carried:
            direction = "VRB" if forecast.wind_variable else forecast.wind_direction
            differ(f"{at} wind direction", direction, reference["wdir"])
            differ(f"{at} wind speed", forecast.wind_knots, reference["wspd"])
            differ(f"{at} gust", forecast.gust_knots, reference["wgst"])
        if forecast.layers or not carried:
            differ(
                f"{at} cloud",
                sorted([amount, base] for amount, base, _ in forecast.layers),
                sorted(reference["clouds"]),
            )
        if forecast.visibility_m is not None or forecast.cavok or not carried:
            differ(
                f"{at} visibility",
                _reference_visibility(forecast),
                str(reference["visib"] or ""),
            )
        if forecast.weather or not carried:
            differ(
                f"{at} weather",
                " ".join(forecast.weather) or None,
                reference["wxString"],
            )
        if forecast.vertical_visibility_ft is not None or not carried:
            vertical = reference["vertVis"]
            differ(
                f"{at} vertical visibility",
                forecast.vertical_visibility_ft,
                None if vertical is None else vertical * 100,
            )
    return found


def test_every_accepted_real_taf_agrees_with_the_reference_decode() -> None:
    pairs = [(m, t) for m, t in _accepted() if not t.nil and not t.cancelled]
    assert len(pairs) >= MIN_TAFS
    disagreements = {
        message["raw"]: found
        for message, taf in pairs
        if (found := _taf_differences(message, taf))
    }
    assert not disagreements, _show(disagreements)


def test_the_reference_decoded_every_group_of_the_accepted_tafs() -> None:
    """Guards the oracle: a group the reference could not read proves nothing."""
    undecoded = {
        message["raw"]: [
            f["notDecoded"] for f in message["forecasts"] if f["notDecoded"]
        ]
        for message, _ in _accepted()
        if any(f["notDecoded"] for f in message["forecasts"])
    }
    assert not undecoded, _show(undecoded)


def test_every_accepted_real_taf_keeps_its_groups_inside_the_validity_period() -> None:
    for message, taf in _accepted():
        if taf.nil or taf.valid_from is None or taf.valid_to is None:
            continue
        assert taf.icao == message["station"]
        for change in taf.changes:
            assert taf.valid_from <= change.start < change.end <= taf.valid_to, message[
                "raw"
            ]


# --- TAF: IWXXM conformance over the corpus ----------------------------------------


def test_every_accepted_real_home_taf_is_valid_iwxxm() -> None:
    """WMO schema and Schematron rules over every real TGPY TAF, not two examples."""
    require_schemas()
    failures: dict[str, Any] = {}
    checked = 0
    for message, _ in _accepted():
        if message["station"] != HOME:
            continue
        checked += 1
        record = iwxxm_taf.record_for_taf(
            text=message["raw"], issued_at=_when(message["issued"])
        )
        if record["valid"] is not True or record["schematron"] != "passed":
            failures[message["raw"]] = {
                "valid": record["valid"],
                "schematron": record["schematron"],
                "errors": record["errors"],
            }
    assert checked >= MIN_HOME_TAFS
    assert not failures, _show(failures)


# Official WMO IWXXM 2025-2 example messages, from the .tac files beside the example
# instances at https://schemas.wmo.int/iwxxm/2025-2/examples/ (taf-A5-1, taf-A5-2,
# taf-NIL-collect). YUDO is ICAO's fictitious aerodrome.
WMO_ISSUED = datetime(2026, 12, 16, 0, 0, tzinfo=UTC)
WMO_A5_1 = (
    "TAF YUDO 151800Z 1600/1618 13005MPS 9000 BKN020 BECMG 1606/1608 SCT015CB BKN020 "
    "TEMPO 1608/1612 17006G12MPS 1000 TSRA SCT010CB BKN020 FM161230 15004MPS 9999 BKN020"
)
WMO_A5_2 = "TAF AMD YUDO 161500Z 1600/1618 CNL"
WMO_NIL = "TAF YUDO 160000Z NIL"


def test_the_wmo_cancellation_example_is_read_as_a_cancelled_amendment() -> None:
    taf = iwxxm_taf.parse(WMO_A5_2, WMO_ISSUED)
    assert (taf.icao, taf.cancelled, taf.status) == ("YUDO", True, "AMENDMENT")
    assert taf.valid_from == datetime(2026, 12, 16, 0, tzinfo=UTC)
    assert taf.valid_to == datetime(2026, 12, 16, 18, tzinfo=UTC)


def test_the_wmo_nil_example_is_read_as_nil() -> None:
    taf = iwxxm_taf.parse(WMO_NIL, WMO_ISSUED)
    assert (taf.icao, taf.nil, taf.base) == ("YUDO", True, None)


def test_the_wmo_metres_per_second_example_is_refused_not_misread() -> None:
    """Grenada reports wind in knots; a wind in MPS is refused, never read as knots."""
    with pytest.raises(iwxxm_taf.TafParseError, match="13005MPS"):
        iwxxm_taf.parse(WMO_A5_1, WMO_ISSUED)


def test_a_planted_vertical_visibility_is_read_in_the_base_and_a_change_group() -> None:
    """No recorded TAF carries VV, so a reader that dropped or invented it would pass
    the corpus; this synthetic one pins it."""
    taf = iwxxm_taf.parse(
        "TAF TGPY 150500Z 1506/1612 09010KT 0200 FG VV002 TEMPO 1508/1510 0500 FG VV004 "
        "BECMG 1510/1512 9999 FEW020",
        datetime(2026, 12, 15, 5, tzinfo=UTC),
    )
    assert taf.base is not None
    assert taf.base.vertical_visibility_ft == 200
    tempo, becoming = taf.changes
    assert tempo.vertical_visibility_ft == 400
    assert becoming.vertical_visibility_ft is None
    assert becoming.layers


# --- METAR: differential against the reference decode ------------------------------


def _reference_ceiling(clouds: list[list[Any]]) -> int | None:
    """The lowest BKN or OVC base in the reference decode (the reader also counts VV;
    no recorded METAR has one)."""
    bases = [base for cover, base in clouds if cover in ("BKN", "OVC")]
    return min(bases, default=None)


def _metar_differences(message: dict[str, Any]) -> dict[str, Any]:
    decoded = metar_decode.decode(message["raw"])
    elements = awc.elements(message["raw"])
    reference = message["decoded"]
    direction = "VRB" if decoded.wind_variable else decoded.wind_direction_deg
    pairs = {
        "wind direction": (direction, reference["wdir"]),
        "wind speed": (decoded.wind_speed_kt, reference["wspd"]),
        "gust": (decoded.wind_gust_kt, reference["wgst"]),
        "flight category": (decoded.flight_category, reference["fltCat"]),
        "temperature": (elements["temperature"], reference["temp"]),
        "dew point": (elements["dew_point"], reference["dewp"]),
        "qnh": (elements["qnh"], reference["altim"]),
        "ceiling": (decoded.ceiling_ft, _reference_ceiling(reference["clouds"])),
    }
    return {
        name: {"ours": ours, "reference": theirs}
        for name, (ours, theirs) in pairs.items()
        if ours != theirs
    }


def test_real_metars_differ_from_the_reference_only_where_reviewed() -> None:
    differences = {
        message["raw"]: found
        for message in METARS
        if (found := _metar_differences(message))
    }
    assert differences == BASELINE["metar_differences"], (
        "Where our METAR readers and the reference decode disagree changed. Read "
        "each one: if the change is intended, replace metar_differences in "
        "baseline.json with:\n" + _show(differences)
    )


def test_almost_every_real_metar_agrees_with_the_reference() -> None:
    disagreeing = sum(bool(_metar_differences(message)) for message in METARS)
    # 3 of 361 when recorded, each a mistyped message.
    assert disagreeing / len(METARS) <= 0.02


def test_the_cross_check_wind_reader_agrees_with_the_metar_decoder() -> None:
    """Two readers of the same wind group in this codebase must not drift apart."""
    for message in METARS:
        decoded = metar_decode.decode(message["raw"])
        wind = awc.elements(message["raw"])["wind"]
        if wind is None:
            assert decoded.wind_speed_kt is None, message["raw"]
            continue
        direction, speed, gust = wind
        ours = "VRB" if decoded.wind_variable else f"{decoded.wind_direction_deg:03d}"
        assert (direction, speed, gust) == (
            ours,
            decoded.wind_speed_kt,
            decoded.wind_gust_kt,
        ), message["raw"]


# --- TAF: generated round trip -----------------------------------------------------

PROPERTY = settings(max_examples=300, deadline=None, derandomize=True)
ISSUED = datetime(2026, 12, 15, 5, 0, tzinfo=UTC)
VALID_FROM = datetime(2026, 12, 15, 6, tzinfo=UTC)
VALID_HOURS = 30
# The weather words are the reader's own table, so this test checks structure and
# order, not the vocabulary; the real corpus above checks the words that are used.
WEATHER = sorted(iwxxm_taf.WEATHER_TOKENS)


def _hour(offset: int) -> str:
    """Day and hour, ``offset`` hours into the validity period (1506 is offset 0)."""
    total = VALID_FROM.hour + offset
    return f"{VALID_FROM.day + total // 24:02d}{total % 24:02d}"


@st.composite
def winds(draw: st.DrawFn) -> dict[str, Any]:
    variable = draw(st.booleans())
    speed = draw(st.integers(min_value=0, max_value=120))
    gust = draw(st.none() | st.integers(min_value=speed + 1, max_value=150))
    direction = None if variable else draw(st.integers(min_value=1, max_value=36)) * 10
    return {
        "wind_variable": variable,
        "wind_direction": direction,
        "wind_knots": speed,
        "gust_knots": gust,
    }


def _wind_text(wind: dict[str, Any]) -> str:
    direction = "VRB" if wind["wind_variable"] else f"{wind['wind_direction']:03d}"
    gust = "" if wind["gust_knots"] is None else f"G{wind['gust_knots']:02d}"
    return f"{direction}{wind['wind_knots']:02d}{gust}KT"


layers = st.lists(
    st.tuples(
        st.sampled_from(["FEW", "SCT", "BKN", "OVC"]),
        st.integers(min_value=0, max_value=450).map(lambda hundreds: hundreds * 100),
        st.sampled_from([None, "CB", "TCU"]),
    ),
    min_size=1,
    max_size=iwxxm_taf.MAX_CLOUD_LAYERS,
)


@st.composite
def conditions(draw: st.DrawFn, *, complete: bool) -> tuple[dict[str, Any], str]:
    """The expected fields of one forecast group and the text that states them.

    ``complete`` is the base forecast, which always states its wind.
    """
    expected: dict[str, Any] = {}
    words: list[str] = []
    if complete or draw(st.booleans()):
        wind = draw(winds())
        expected.update(wind)
        words.append(_wind_text(wind))
    if draw(st.booleans()):
        expected["cavok"] = True
        words.append("CAVOK")
        return expected, " ".join(words)
    if complete or draw(st.booleans()):
        expected["visibility_m"] = draw(st.integers(min_value=0, max_value=9999))
        words.append(f"{expected['visibility_m']:04d}")
    weather = draw(
        st.lists(st.sampled_from(WEATHER), max_size=iwxxm_taf.MAX_WEATHER_GROUPS)
    )
    if weather:
        expected["weather"] = weather
        words.extend(weather)
    elif not complete and draw(st.booleans()):
        expected["no_significant_weather"] = True
        words.append("NSW")
    sky = draw(st.sampled_from(["layers", "nsc", "vv", "none"]))
    if sky == "layers":
        expected["layers"] = draw(layers)
        words.extend(
            f"{amount}{base // 100:03d}{kind or ''}"
            for amount, base, kind in expected["layers"]
        )
    elif sky == "nsc":
        expected["no_significant_cloud"] = True
        words.append("NSC")
    elif sky == "vv":
        expected["vertical_visibility_ft"] = draw(st.integers(0, 20)) * 100
        words.append(f"VV{expected['vertical_visibility_ft'] // 100:03d}")
    if not words:
        expected["no_significant_weather"] = True
        words.append("NSW")
    return expected, " ".join(words)


CHANGE_WORDS = {
    "BECMG": "BECOMING",
    "TEMPO": "TEMPORARY_FLUCTUATIONS",
    "PROB30": "PROBABILITY_30",
    "PROB40": "PROBABILITY_40",
    "PROB30 TEMPO": "PROBABILITY_30_TEMPORARY_FLUCTUATIONS",
    "PROB40 TEMPO": "PROBABILITY_40_TEMPORARY_FLUCTUATIONS",
}


@st.composite
def tafs(draw: st.DrawFn) -> tuple[str, list[dict[str, Any]]]:
    """TAF text and, per group, the indicator and fields a correct reader returns."""
    base, base_text = draw(conditions(complete=True))
    text = f"TAF {HOME} 150500Z {_hour(0)}/{_hour(VALID_HOURS)} {base_text}"
    groups = [{"indicator": None, **base}]
    for _ in range(draw(st.integers(min_value=0, max_value=4))):
        word = draw(st.sampled_from(sorted(CHANGE_WORDS)))
        start = draw(st.integers(min_value=0, max_value=VALID_HOURS - 1))
        end = draw(st.integers(min_value=start + 1, max_value=VALID_HOURS))
        fields, words = draw(conditions(complete=False))
        text += f" {word} {_hour(start)}/{_hour(end)} {words}"
        groups.append({"indicator": CHANGE_WORDS[word], **fields})
    return text, groups


FIELDS = (
    "cavok",
    "wind_direction",
    "wind_variable",
    "wind_knots",
    "gust_knots",
    "visibility_m",
    "weather",
    "no_significant_weather",
    "layers",
    "vertical_visibility_ft",
    "no_significant_cloud",
)
BLANK = iwxxm_taf.Forecast(start=VALID_FROM, end=VALID_FROM)


@PROPERTY
@given(tafs())
def test_a_generated_taf_reads_back_as_exactly_what_was_written(
    case: tuple[str, list[dict[str, Any]]],
) -> None:
    text, groups = case
    taf = iwxxm_taf.parse(text, ISSUED)
    assert taf.base is not None
    read = [taf.base, *taf.changes]
    assert len(read) == len(groups)
    for forecast, expected in zip(read, groups, strict=True):
        assert forecast.indicator == expected["indicator"]
        for name in FIELDS:
            # A field the text did not state must come back at its empty value.
            assert getattr(forecast, name) == expected.get(
                name, getattr(BLANK, name)
            ), (text, name)


@PROPERTY
@given(tafs())
def test_a_generated_taf_always_encodes_to_a_document(
    case: tuple[str, list[dict[str, Any]]],
) -> None:
    """Whatever a forecaster can validly write, the encoder returns XML, never raises."""
    text, _ = case
    encoded = iwxxm_taf.encode_taf(iwxxm_taf.parse(text, ISSUED))
    assert encoded.xml is not None
    assert iwxxm_document.IWXXM_NAMESPACE in encoded.xml


@PROPERTY
@given(
    st.sampled_from(sorted(CHANGE_WORDS)),
    st.integers(min_value=0, max_value=VALID_HOURS),
    st.integers(min_value=0, max_value=VALID_HOURS),
)
def test_a_change_period_that_does_not_run_forward_is_refused(
    word: str, start: int, length_back: int
) -> None:
    """A zero-length or backwards period is refused, never stored as a forecast."""
    end = max(0, start - length_back)
    text = (
        f"TAF {HOME} 150500Z {_hour(0)}/{_hour(VALID_HOURS)} 09010KT 9999 FEW020 "
        f"{word} {_hour(start)}/{_hour(end)} 4000 SHRA"
    )
    with pytest.raises(iwxxm_taf.TafParseError, match="must end after it starts"):
        iwxxm_taf.parse(text, ISSUED)
