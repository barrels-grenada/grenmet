"""Hazard words in a summary against the coded reports, and the real-corpus eval.

Everything here is offline: hand-written summaries and recorded real messages, no model.
"""

import pytest

from src.aviationmet import summary_check, summary_phenomena
from src.aviationmet.schemas_summary import SummaryText
from tests.aviationmet.corpus_pairs import pairs

METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 28/23 Q1013 NOSIG="
TAF = "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 SCT250="
STORM_TAF = (
    "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 TEMPO 1920/1923 TSRA FEW018CB="
)


def _summary(**changes: object) -> SummaryText:
    fields: dict[str, object] = {
        "headline": "Fine weather",
        "now": "Light wind and few clouds.",
        "next_hours": [],
        "hazards": [],
    }
    fields.update(changes)
    return SummaryText.model_validate(fields)


def _reason(taf: str = TAF, metar: str = METAR, **changes: object) -> str | None:
    return summary_check.rejection_reason(_summary(**changes), taf=taf, metar=metar)


@pytest.mark.parametrize(
    "text",
    [
        "Thunderstorms are expected this evening.",
        "Lightning in the area.",
        "Cumulonimbus clouds nearby.",
        "Hail is possible.",
        "Squalls at times.",
        "A funnel cloud was reported.",
        "A waterspout near the coast.",
        "Patches of fog at dawn.",
        "Volcanic ash drifting in.",
        "Wind shear on the approach.",
    ],
)
def test_a_hazard_the_reports_do_not_state_is_rejected(text: str) -> None:
    assert _reason(hazards=[text]) == "phenomenon not in report"
    assert _reason(now=text) == "phenomenon not in report"


def test_a_hazard_is_backed_by_its_code_in_either_report() -> None:
    assert _reason(taf=STORM_TAF, hazards=["Thunderstorm with cumulonimbus"]) is None
    metar = METAR.replace("NOSIG", "FG")
    assert _reason(metar=metar, hazards=["Fog at the aerodrome"]) is None
    metar = METAR.replace("NOSIG", "WS R10")
    assert _reason(metar=metar, hazards=["Wind shear reported"]) is None
    assert _reason(metar=METAR.replace("NOSIG", "RETS"), hazards=["Thunder"]) is None


def test_the_codes_are_read_as_groups_not_as_substrings() -> None:
    # TGPY, TEMPO and TSS-like text hold TS/CB letters but are not weather groups.
    taf = "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 TEMPO 1920/1923 SHRA="
    assert _reason(taf=taf, hazards=["Showers"]) is None
    assert _reason(taf=taf, hazards=["Thunderstorms"]) == "phenomenon not in report"


@pytest.mark.parametrize(
    "text",
    [
        "No thunderstorms are reported.",
        "Free of fog.",
        "There is no sign of hail or squalls.",
        "Without any thunderstorm activity.",
    ],
)
def test_a_negated_mention_is_not_an_invented_hazard(text: str) -> None:
    assert _reason(now=text) is None


def test_a_negated_mention_does_not_satisfy_an_omission() -> None:
    assert (
        _reason(taf=STORM_TAF, now="No thunderstorms expected.", hazards=[])
        == "phenomenon omitted"
    )
    # Only the clause it sits in is negated.
    assert _reason(taf=STORM_TAF, now="No fog, but thunderstorms later.") is None


@pytest.mark.parametrize(
    ("taf", "metar", "words"),
    [
        (STORM_TAF, METAR, "Thunderstorms later with cumulonimbus."),
        (TAF, METAR.replace("NOSIG", "SQ"), "Squalls reported."),
        (TAF, METAR.replace("NOSIG", "GR"), "Hail reported."),
        (TAF, METAR.replace("NOSIG", "FC"), "Funnel cloud reported."),
        (TAF, METAR.replace("NOSIG", "VA"), "Volcanic ash reported."),
        (TAF, METAR.replace("NOSIG", "WS ALL RWY"), "Wind shear reported."),
        (TAF, METAR.replace("NOSIG", "+SHRA"), "Heavy showers."),
        (TAF, METAR.replace("9999", "0800"), "Low visibility."),
        (TAF, METAR.replace("FEW018", "OVC003"), "Low ceiling of overcast cloud."),
    ],
)
def test_a_stated_significant_phenomenon_must_be_named(
    taf: str, metar: str, words: str
) -> None:
    assert _reason(taf=taf, metar=metar, hazards=[words]) is None
    assert _reason(taf=taf, metar=metar) == "phenomenon omitted"


def test_cumulonimbus_alone_needs_cumulonimbus_but_a_thunderstorm_covers_it() -> None:
    taf = TAF.replace("FEW020", "FEW020CB")
    assert _reason(taf=taf) == "phenomenon omitted"
    assert _reason(taf=taf, hazards=["Cumulonimbus clouds"]) is None
    # TS is not in this report: naming a thunderstorm is invented.
    assert _reason(taf=taf, hazards=["Thunderstorms"]) == "phenomenon not in report"


def test_a_recent_thunderstorm_backs_a_mention_but_is_not_required() -> None:
    metar = METAR.replace("NOSIG", "RETS")
    assert _reason(metar=metar) is None
    assert _reason(metar=metar, hazards=["Recent thunder"]) is None


def test_plain_showers_and_moderate_visibility_need_no_mention() -> None:
    taf = TAF.replace("SCT250", "SHRA BKN012")
    assert _reason(taf=taf, metar=METAR.replace("9999", "4000")) is None


def test_the_thresholds_are_the_documented_ones() -> None:
    assert summary_phenomena.LOW_VISIBILITY_M == 1000
    assert summary_phenomena.LOW_CEILING_FT == 500
    assert _reason(metar=METAR.replace("9999", "1000")) is None
    assert _reason(metar=METAR.replace("FEW018", "BKN005")) is None


# --- Eval over the real corpus: offline, no model ------------------------------------

#: A faithful summary names each stated phenomenon in plain words and adds nothing.
PHRASES = {
    "thunderstorm": "Thunderstorm",
    "cumulonimbus": "Cumulonimbus cloud",
    "hail": "Hail",
    "squall": "Squall",
    "funnel cloud": "Funnel cloud",
    "volcanic ash": "Volcanic ash",
    "wind shear": "Wind shear",
    "heavy": "Heavy precipitation",
    "low visibility": "Low visibility",
    "low ceiling": "Low ceiling",
}


def _faithful(required: set[str]) -> SummaryText:
    return _summary(hazards=[PHRASES[name] for name in sorted(required)])


def test_the_corpus_sample_is_real_and_large_enough() -> None:
    cases = pairs()
    assert len(cases) >= 300
    assert all(" TGPY " in c["taf"] and c["taf"].startswith("TAF") for c in cases)
    assert all(c["metar"].startswith(("METAR", "SPECI")) for c in cases)


def test_a_faithful_summary_of_every_real_pair_passes() -> None:
    for case in pairs():
        _, required = summary_phenomena.stated(case["taf"], case["metar"])
        reason = summary_check.rejection_reason(
            _faithful(required), taf=case["taf"], metar=case["metar"]
        )
        assert reason is None, (case["name"], reason)


def test_leaving_out_a_stated_phenomenon_is_rejected_on_every_real_pair() -> None:
    checked = 0
    for case in pairs():
        _, required = summary_phenomena.stated(case["taf"], case["metar"])
        for dropped in required:
            summary = _faithful(required - {dropped})
            reason = summary_check.rejection_reason(
                summary, taf=case["taf"], metar=case["metar"]
            )
            assert reason == "phenomenon omitted", (case["name"], dropped)
            checked += 1
    # The corpus really holds cumulonimbus, so the loop above is not vacuous.
    assert checked >= 5


def test_naming_a_hazard_absent_from_a_real_pair_is_rejected() -> None:
    checked = 0
    for case in pairs():
        present, required = summary_phenomena.stated(case["taf"], case["metar"])
        for name in summary_phenomena.CLAIMABLE:
            if name in present:
                continue
            summary = _summary(
                hazards=[*_faithful(required).hazards, PHRASES.get(name, name)]
            )
            reason = summary_check.rejection_reason(
                summary, taf=case["taf"], metar=case["metar"]
            )
            assert reason == "phenomenon not in report", (case["name"], name)
            checked += 1
    assert checked >= 100


@pytest.mark.parametrize(
    "text",
    [
        "Thunderstorms are not expected.",
        "Fog is not forecast.",
        "Thunderstorms unlikely; cumulonimbus absent.",
        "No rain, thunderstorms are not forecast.",
        "Thunderstorms have ended.",
        "Thunderstorms no longer expected.",
        "Thunderstorms clearing.",
        "Thunderstorms and hail are not expected.",
        "Thunderstorms: not forecast.",
        "Thunderstorms: none expected.",
        "Thunderstorms and cumulonimbus: none.",
        "Thunderstorms - none.",
        "Thunderstorms: nil.",
        "Thunderstorms improbable.",
    ],
)
def test_a_mention_negated_after_the_word_is_neither_invented_nor_naming(
    text: str,
) -> None:
    assert _reason(now=text) is None
    assert _reason(taf=STORM_TAF, now=text) == "phenomenon omitted"


def test_a_negation_in_another_clause_does_not_hide_a_mention() -> None:
    assert _reason(taf=STORM_TAF, now="Thunderstorms later, not fog.") is None
    assert _reason(taf=STORM_TAF, now="Thunderstorms over the sea.") is None


def test_groups_with_a_suffix_and_double_codes_are_read_correctly() -> None:
    taf = TAF.replace("FEW020", "OVC003TCU")
    assert _reason(taf=taf) == "phenomenon omitted"
    assert _reason(metar=METAR.replace("9999", "0800NE")) == "phenomenon omitted"
    # SGSN is snow grains and snow, not hail.
    assert _reason(metar=METAR.replace("NOSIG", "SGSN")) is None
    assert _reason(metar=METAR.replace("NOSIG", "SGSN"), now="Hail") == (
        "phenomenon not in report"
    )
    assert _reason(taf=STORM_TAF, now="Thundershowers possible.") is None
