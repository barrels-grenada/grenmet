"""What an amendment keeps of the forecast it amends (#4102)."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from src.aviationmet.rendering_taf import render_forecast
from src.aviationmet.schemas_taf import TafForecast
from src.aviationmet.taf_remaining import reads_differently, remaining
from src.iwxxm import taf as taf_reader
from src.iwxxm.aviation_rules import validate_aviation

#: The TAF of 06Z is amended at 10:37.
BEGIN = datetime(2026, 12, 23, 6, tzinfo=UTC)
AMENDED = datetime(2026, 12, 23, 10, 37, tzinfo=UTC)
#: As the table stores it.
STORED_START = AMENDED.replace(tzinfo=None)
FEW = [{"amount": "FEW", "height_ft": 2000}]
LOW = [{"amount": "BKN", "height_ft": 800}]
FAIR = {
    "wind_direction_deg": 90,
    "wind_speed_kt": 12,
    "gust_kt": 24,
    "visibility_m": 9999,
    "clouds": FEW,
}
SHOWER = {"visibility_m": 4000, "weather": ["SHRA"]}
STORM = {"visibility_m": 3000, "weather": ["TSRA"]}
TURN = {"wind_direction_deg": 130, "wind_speed_kt": 18}


def _group(kind: str, begins: float, ends: float | None, **says: Any) -> dict[str, Any]:
    """A change group, its times in hours UTC of the 23rd."""
    day = BEGIN.replace(hour=0)
    times = {"from_time": day + timedelta(hours=begins)}
    if ends is not None:
        times["to_time"] = day + timedelta(hours=ends)
    return {"indicator": kind, **times, **says}


BEGUN = _group("FM", 10, None, **TURN, visibility_m=9999, clouds=FEW)


def _stored(base: dict[str, Any], *changes: dict[str, Any]) -> dict[str, Any]:
    whole = TafForecast.model_validate({"base": base, "changes": list(changes)})
    return whole.model_dump(mode="json")


@pytest.mark.parametrize(
    ("base", "changes", "left"),
    [
        pytest.param(
            FAIR,
            [
                _group("TEMPO", 7, 9, **SHOWER),
                _group("PROB30", 8, 10, **SHOWER),
                _group("TEMPO", 13, 15, **SHOWER),
            ],
            "09012G24KT 9999 FEW020 TEMPO 2313/2315 4000 SHRA",
            id="a TEMPO or PROB that is over is left out",
        ),
        pytest.param(
            FAIR,
            [_group("TEMPO", 8, 12, **SHOWER), _group("BECMG", 10, 11, **TURN)],
            "09012G24KT 9999 FEW020 TEMPO 2310/2312 4000 SHRA BECMG 2310/2311 13018KT",
            id="a group under way begins with the amendment",
        ),
        pytest.param(
            FAIR,
            [
                _group("BECMG", 7, 8, **SHOWER, clouds=LOW),
                _group("BECMG", 8, 10, **TURN, weather=["NSW"]),
            ],
            "13018KT 4000 BKN008",
            id="a BECMG that is complete is the prevailing forecast",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [
                _group("TEMPO", 8, 14, visibility_m=1500),
                _group("PROB30", 10, 14, visibility_m=800),
                _group("FM", 10, None, **TURN, visibility_m=9999, clouds=FEW),
                _group("TEMPO", 12, 14, **SHOWER),
                _group("FM", 15, None, **FAIR),
            ],
            "13018KT 9999 FEW020 TEMPO 2312/2314 4000 SHRA FM231500 09012G24KT 9999 FEW020",
            id="an FM that has begun ends what is written before it",
        ),
        pytest.param(
            {"wind_speed_kt": 3, "cavok": True},
            [_group("BECMG", 7, 8, **TURN), _group("BECMG", 8, 9, visibility_m=6000)],
            "13018KT 6000 NSC",
            id="CAVOK ends where a part of it changes",
        ),
        pytest.param(
            {**FAIR, **SHOWER, "clouds": LOW},
            [_group("BECMG", 7, 8, weather=["NSC"])],
            "09012G24KT 4000 SHRA NSC",
            id="NSC speaks of the cloud and not of the weather",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [_group("BECMG", 7, 8, cavok=True)],
            "09012G24KT CAVOK",
            id="CAVOK ends weather and cloud",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [_group("BECMG", 7, 8, **TURN)],
            "13018KT 4000 SHRA FEW020",
            id="a BECMG of the wind changes the wind and its gust, nothing else",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [_group("BECMG", 7, 8, visibility_m=1500)],
            "09012G24KT 1500 SHRA FEW020",
            id="a BECMG of the visibility keeps the weather",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [_group("BECMG", 7, 8, clouds=LOW)],
            "09012G24KT 4000 SHRA BKN008",
            id="a BECMG of the cloud keeps the weather",
        ),
        pytest.param(
            {**FAIR, **SHOWER},
            [_group("BECMG", 7, 8, weather=["NSW"])],
            "09012G24KT 4000 FEW020",
            id="NSW ends the weather and keeps the rest",
        ),
        pytest.param(
            {"wind_speed_kt": 3, "cavok": True},
            [_group("BECMG", 7, 8, **TURN)],
            "13018KT CAVOK",
            id="a wind does not end CAVOK",
        ),
        pytest.param(
            FAIR,
            [_group("BECMG", 7, 8, cavok=True), _group("BECMG", 8, 9, weather=["BR"])],
            "09012G24KT 9999 BR NSC",
            id="weather ends CAVOK",
        ),
        pytest.param(
            FAIR,
            [_group("BECMG", 7, 8, cavok=True), _group("BECMG", 8, 9, clouds=LOW)],
            "09012G24KT 9999 BKN008",
            id="cloud ends CAVOK",
        ),
        pytest.param(
            FAIR,
            [
                _group("BECMG", 8, 10, visibility_m=3000),
                _group("BECMG", 7, 8, visibility_m=6000, clouds=LOW),
            ],
            "09012G24KT 3000 BKN008",
            id="the change that was complete last counts, whatever was written first",
        ),
        pytest.param(
            {**FAIR, **SHOWER, "clouds": LOW},
            [
                _group("FM", 7, None, **TURN, visibility_m=9999, weather=["NSW"]),
                _group("BECMG", 8, 9, visibility_m=6000),
            ],
            "13018KT 6000",
            id="an FM replaces everything, and a later BECMG changes the FM",
        ),
        pytest.param(
            FAIR,
            [BEGUN, _group("TEMPO", 12, 14, **STORM)],
            "13018KT 9999 FEW020 TEMPO 2312/2314 3000 TSRA",
            id="a TEMPO still to come after an FM that has begun, in order of time",
        ),
        pytest.param(
            FAIR,
            [_group("BECMG", 8, 9, visibility_m=6000), BEGUN],
            "13018KT 9999 FEW020",
            id="a BECMG before an FM that has begun, in order of time",
        ),
        pytest.param(
            FAIR,
            [_group("TEMPO", 12, 14, **STORM), _group("BECMG", 7, 8, **TURN)],
            "13018KT 9999 FEW020 TEMPO 2312/2314 3000 TSRA",
            id="without an FM the order of the groups says nothing",
        ),
        pytest.param(
            FAIR,
            [BEGUN, _group("TEMPO", 14, 16, **STORM), _group("TEMPO", 12, 13, **STORM)],
            "13018KT 9999 FEW020 TEMPO 2314/2316 3000 TSRA TEMPO 2312/2313 3000 TSRA",
            id="nor does it say anything of two groups on the same side of an FM",
        ),
        pytest.param(
            FAIR,
            [_group("TEMPO", 8, 9, **STORM), _group("BECMG", 7, 8, **TURN), BEGUN],
            "13018KT 9999 FEW020",
            id="two groups before a begun FM, out of order only with each other",
        ),
        pytest.param(
            FAIR,
            [
                BEGUN,
                _group("TEMPO", 13, 14, **STORM),
                _group("FM", 12, None, **FAIR),
            ],
            "13018KT 9999 FEW020 TEMPO 2313/2314 3000 TSRA "
            "FM231200 09012G24KT 9999 FEW020",
            id="an FM still to come moves nothing, the coding check names the order",
        ),
    ],
)
def test_the_copy_says_what_the_taf_said_for_the_hours_left(
    base: dict[str, Any], changes: list[dict[str, Any]], left: str
) -> None:
    copy = TafForecast.model_validate(remaining(_stored(base, *changes), STORED_START))
    text = " ".join(render_forecast(copy))
    assert text == left
    # The reader behind the IWXXM document takes it.
    taf_reader.parse(f"TAF AMD TGPY 231037Z 2310/2406 {text}=", AMENDED)


@pytest.mark.parametrize(
    "change",
    [
        pytest.param(_group("FM", 9, None, **TURN, clouds=FEW), id="no visibility"),
        pytest.param(_group("FM", 9, None, visibility_m=9999), id="no wind"),
        pytest.param(
            _group("BECMG", 8, 9, weather=["-RA", "BR", "FU"]), id="four codes with NSC"
        ),
    ],
)
def test_a_change_without_a_safe_place_leaves_everything_as_typed(
    change: dict[str, Any],
) -> None:
    """The others could only be moved past it, which would change their order. The coding
    check names what is over (below)."""
    base = {**FAIR, "weather": ["NSC"], "clouds": []}
    stored = _stored(
        base,
        _group("BECMG", 7, 8, **TURN),
        change,
        _group("BECMG", 9, 10, visibility_m=6000),
    )
    assert remaining(stored, STORED_START) is stored
    assert not reads_differently(stored, STORED_START)


@pytest.mark.parametrize(
    ("changes", "named"),
    [
        pytest.param(
            [_group("TEMPO", 12, 14, **STORM), BEGUN],
            {"group_order": "FM231000"},
            id="a TEMPO still to come before the FM",
        ),
        pytest.param(
            [BEGUN, _group("BECMG", 8, 9, visibility_m=4000)],
            {"group_order": "BECMG 2308/2309", "change_outside": "2308/2309"},
            id="a BECMG that was over before the FM",
        ),
    ],
)
def test_groups_out_of_order_around_a_begun_fm_stay_as_typed_and_are_named(
    changes: list[dict[str, Any]], named: dict[str, str]
) -> None:
    """The FM ends what is written before it: moved into the base, it took a TEMPO that is
    still to come with it without a word."""
    stored = _stored(FAIR, *changes)
    assert remaining(stored, STORED_START) is stored
    assert not reads_differently(stored, STORED_START)
    text = " ".join(render_forecast(TafForecast.model_validate(stored)))
    found = validate_aviation(
        "TAF",
        "TGPY",
        f"TAF AMD TGPY 231037Z 2310/2406 {text}=",
        issued_at=AMENDED,
        valid_from=AMENDED,
        valid_to=AMENDED.replace(day=24, hour=6, minute=0),
    )
    assert named.items() <= {i.code: i.group for i in reversed(found)}.items()


def test_only_a_complete_change_goes_into_the_base() -> None:
    over = _group("TEMPO", 7, 9, **SHOWER)
    assert not reads_differently(_stored(FAIR, over), STORED_START)
    under_way = _group("BECMG", 9, 12, **TURN)
    assert not reads_differently(_stored(FAIR, over, under_way), STORED_START)
    assert reads_differently(_stored(FAIR, _group("BECMG", 7, 9, **TURN)), STORED_START)


def test_a_group_that_an_fm_ended_early_is_not_left_out_without_a_word() -> None:
    """Showers until 14Z, and an FM at 10Z that did not repeat them: they are gone from
    the amendment, also where the base forecast is the same as before."""
    same = _group("FM", 10, None, **FAIR)
    assert reads_differently(
        _stored(FAIR, _group("TEMPO", 8, 14, **SHOWER), same), STORED_START
    )
    over = _group("TEMPO", 7, 10, **SHOWER)
    assert not reads_differently(_stored(FAIR, over, same), STORED_START)
    assert not reads_differently(_stored(FAIR, same), STORED_START)
    # It stands after the FM and so it is kept.
    kept = _group("TEMPO", 10, 14, **SHOWER)
    assert not reads_differently(_stored(FAIR, same, kept), STORED_START)


def test_a_forecast_with_nothing_over_stays_as_it_was_stored() -> None:
    stored = _stored(FAIR, _group("TEMPO", 10, 12, **SHOWER))
    assert remaining(stored, STORED_START) is stored
    assert remaining(stored, BEGIN.replace(tzinfo=None)) is stored


def test_the_coding_check_names_a_group_that_is_over() -> None:
    """For a draft that was made before the copy left such a group out."""
    found = validate_aviation(
        "TAF",
        "TGPY",
        "TAF AMD TGPY 231037Z 2310/2406 09012KT 9999 FEW020 TEMPO 2307/2309 4000 SHRA=",
        issued_at=AMENDED,
        valid_from=AMENDED,
        valid_to=AMENDED.replace(day=24, hour=6, minute=0),
    )
    outside = [issue for issue in found if issue.code == "change_outside"]
    assert [(issue.severity, issue.group) for issue in outside] == [
        ("error", "2307/2309")
    ]
