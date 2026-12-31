"""The systems of the Tropical Weather Outlook on paper: a map and a row each."""

import re
from uuid import uuid4

import pytest

from src.guidance_schemas import GuidanceFact, GuidanceSystem, ProductGuidance
from src.wxproducts import forecast_pdf, tropical_sheet
from tests.wxproducts.test_one_page_sheets import printed, sheet_values


def fact(key: str, value: float | None = None, unit: str | None = None, **more):
    return GuidanceFact(key=key, record_type="analysis", value=value, unit=unit, **more)


def at(latitude: float, longitude: float) -> list[GuidanceFact]:
    return [
        fact("latitude", latitude, "degrees_north"),
        fact("longitude", longitude, "degrees_east"),
    ]


def chance(percent: float, hours: int) -> GuidanceFact:
    return fact("formation_probability", percent, "percent", horizon_hours=hours)


def system(name: str, feature: str, *facts: GuidanceFact, **more) -> GuidanceSystem:
    return GuidanceSystem(
        id=uuid4(), name=name, feature_type=feature, facts=list(facts), **more
    )


WAVE = system(
    "Tropical wave",
    "tropical_wave",
    fact("axis_longitude", -40, "degrees_east"),
    fact("axis_northern_limit", 16, "degrees_north"),
)
STORM = system(
    "Tropical Storm Example",
    "tropical_cyclone",
    *at(13.8, -47),
    fact("maximum_wind", 45, "kt"),
    fact("movement_direction", 278, "degrees", description="west"),
    fact("movement_speed", 14, "kt"),
    fact("gust", 55, "kt"),
    fact("convection_location", description="mostly east of the centre"),
    local_assessment="Strong wind from Tuesday.",
)
HURRICANE = system("Hurricane Sample", "tropical_cyclone", *at(22.5, -68))
AREA = system(
    "South of Cabo Verde", "disturbance", *at(11, -27), chance(40, 48), chance(70, 168)
)
OFF_MAP = system("Low", "low_pressure_area", *at(40, -40))


def outlook(*systems: GuidanceSystem):
    return forecast_pdf.render_document(
        "outlook",
        sheet_values("outlook", long=False, items=[]),
        status="",
        revision="r1",
        guidance=ProductGuidance(systems=list(systems)),
    )


def test_the_strongest_system_is_first():
    table = tropical_sheet.rows([WAVE, AREA, STORM, HURRICANE])
    assert [row["kind"] for row in table] == [
        "hurricane",
        "storm",
        "disturbance",
        "wave",
    ]
    assert [row["number"] for row in table] == [1, 2, 3, 4]


def test_a_row_says_where_it_is_and_what_is_not_in_a_column_is_listed():
    (row,) = tropical_sheet.rows([STORM])
    assert row["position"] == "13.8° N, 47° W"
    assert row["movement"] == "West at 14 kt"
    assert row["detail"] == "Winds 45 kt, gusts 55 kt"
    assert row["formed"] == "Already a tropical storm"
    assert row["more"] == [("convection location", "mostly east of the centre")]


def test_what_is_not_given_is_said_to_be_missing_and_never_guessed():
    text = printed(outlook(system("Trough", "other")))
    assert "Not given" in text
    assert "%" not in text.split("SYSTEMS BEING TRACKED")[1].split("FORMATION")[0]


def test_the_map_numbers_the_systems_that_have_a_place_on_it():
    table = tropical_sheet.rows([WAVE, STORM, OFF_MAP])
    drawn = tropical_sheet.sea_map(table, forecast_pdf.MAP_COLOURS)
    assert drawn is not None
    assert [label["text"] for label in drawn["labels"]] == [1, 3]
    assert drawn["absent"] == [2]
    said = re.search(r'alt="([^"]*)"', str(drawn["image"]))
    assert said is not None
    assert "Tropical Storm Example, 13.8° N, 47° W" in said[1]
    nowhere = tropical_sheet.rows([OFF_MAP])
    assert tropical_sheet.sea_map(nowhere, forecast_pdf.MAP_COLOURS) is None


def test_no_number_covers_another_one():
    near = [
        system(f"Low {n}", "low_pressure_area", *at(12 + n, -50 + n)) for n in range(4)
    ]
    drawn = tropical_sheet.sea_map(tropical_sheet.rows(near), forecast_pdf.MAP_COLOURS)
    assert drawn is not None
    size = tropical_sheet.NUMBER
    places = [(label["left"], label["top"]) for label in drawn["labels"]]
    for place, (left, top) in enumerate(places):
        for other_left, other_top in places[place + 1 :]:
            assert abs(left - other_left) >= size or abs(top - other_top) >= size


def test_six_systems_stay_on_one_page_with_every_name():
    systems = [
        WAVE,
        STORM.model_copy(update={"facts": STORM.facts[:-1]}),
        HURRICANE,
        AREA,
        OFF_MAP,
        system("Trough", "other"),
    ]
    document = outlook(*systems)
    assert len(document.pages) == 1
    text = printed(document)
    assert all(item.name in text for item in systems)
    assert "Strong wind from Tuesday." in text


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        ("Hurricane Sample", "hurricane"),
        ("Major Hurricane Sample", "hurricane"),
        ("Tropical Depression Two", "depression"),
        ("Tropical Storm Sample, formerly Tropical Depression Two", "storm"),
        ("Tropical Storm Sample (was Hurricane Sample)", "storm"),
        ("Subtropical Storm Sample", "substorm"),
        ("Subtropical Depression Two", "subdepression"),
        ("Remnants of Hurricane Sample", "past"),
        ("Formerly Hurricane Sample", "past"),
        ("Ex-Hurricane Sample", "past"),
        ("Post-Tropical Cyclone Sample", "past"),
        ("Extratropical Cyclone Sample", "past"),
        ("Potential Tropical Cyclone Two", "disturbance"),
        ("Fay (formerly Tropical Depression Six)", "cyclone"),
        ("Sample, previously Invest 95L", "cyclone"),
        ("Formerly Potential Tropical Cyclone Two, now Tropical Storm Sample", "storm"),
        ("Former Hurricane Sample now a Tropical Storm", "storm"),
        ("Hurricane Sample becoming extratropical", "hurricane"),
        ("Hurricane Sample, expected to become Post-Tropical", "hurricane"),
        ("Hurricane Sample weakening to a Tropical Storm", "cyclone"),
        ("Sample", "cyclone"),
    ],
)
def test_the_stage_is_the_one_that_the_system_has_now(name, kind):
    cyclone = system(name, "tropical_cyclone", *at(20, -60))
    assert tropical_sheet.kind_of(cyclone) == kind
    (row,) = tropical_sheet.rows([cyclone])
    assert bool(row["formed"]) == (kind not in ("past", "disturbance"))
    assert ("ubtropical" in row["formed"]) == kind.startswith("sub")


@pytest.mark.parametrize(
    ("value", "changes", "said"),
    [
        (278, {"description": "west"}, "West"),
        (285, {"description": "west-northwest"}, "West-northwest"),
        (355, {"description": "north"}, "North"),
        # The number was changed and the word stayed.
        (360, {"description": "west", "edited": True}, "360°"),
        (360, {"description": "west"}, "360°"),
        (280, {"description": "west", "source_value": 270}, "280°"),
        (278, {"description": "W"}, "W"),
        (290, {"description": "WNW"}, "WNW"),
        (270, {"description": "westward"}, "Westward"),
        (360, {"description": "W", "edited": True}, "360°"),
        (360, {"description": "westward", "source_value": 270}, "360°"),
        (360, {"description": "toward the west", "edited": True}, "360°"),
        (270, {"description": "and turning slowly"}, "270°"),
        (None, {"description": "nearly stationary"}, "Nearly stationary"),
        (None, {"edited": True, "source_text": "WEST"}, ""),
    ],
)
def test_the_direction_never_contradicts_the_arrow(value, changes, said):
    heading = fact("movement_direction", value, "degrees", **changes)
    (row,) = tropical_sheet.rows([system("Low", "low_pressure_area", heading)])
    assert row["movement"] == said


def test_words_that_are_no_direction_stay_in_the_list():
    heading = fact(
        "movement_direction",
        270,
        "degrees",
        qualifier="about",
        description="turning slowly",
    )
    (row,) = tropical_sheet.rows([system("Low", "low_pressure_area", heading)])
    assert row["more"] == [("movement direction", "turning slowly")]


@pytest.mark.parametrize("change", [{"edited": True}, {"source_value": 120}])
def test_a_cleared_value_is_not_given_and_never_the_source_again(change):
    cleared = {"source_text": "120 KT"} | change
    (row,) = tropical_sheet.rows(
        [
            system(
                "Hurricane Sample",
                "tropical_cyclone",
                fact("latitude", None, "degrees_north", **cleared),
                fact("longitude", -60, "degrees_east"),
                fact("maximum_wind", None, "kt", **cleared),
                fact("wave_height", None, "m", **cleared),
            )
        ]
    )
    assert row["detail"] == "Winds not given"
    assert row["position"] == "Not given"
    assert ("wave height", "not given") in row["more"]
    assert ("longitude", "60° W") in row["more"]
    assert "120" not in str(row)


def test_a_chance_keeps_the_words_typed_beside_its_number():
    likely = chance(40, 48).model_copy(update={"description": "if it stays offshore"})
    text = printed(outlook(system("Low", "low_pressure_area", likely)))
    assert "40% Medium if it stays offshore" in text


def test_the_corners_of_an_area_cut_off_by_the_map_stay_in_the_text():
    def corners(east: float) -> list[GuidanceFact]:
        return [
            fact("longitude_west", -40, "degrees_east"),
            fact("latitude_max", 15, "degrees_north"),
            fact("longitude_east", east, "degrees_east"),
            fact("latitude_min", 8, "degrees_north"),
        ]

    whole, cut = (
        tropical_sheet.rows([system("Area", "disturbance", *at(11, -27), *corners(e))])
        for e in (-20, -2)
    )
    assert whole[0]["more"] == []
    assert ("longitude east", "2° W") in cut[0]["more"]


def test_a_very_long_row_loses_no_word():
    words = " ".join(f"w{number:04d}" for number in range(900))
    text = printed(outlook(STORM.model_copy(update={"local_assessment": words})))
    assert not set(words.split()) - set(text.split())
