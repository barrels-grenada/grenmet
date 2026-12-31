"""A sheet never says less than is in force (#1197)."""

import json
from datetime import UTC, datetime
from functools import partial
from uuid import uuid4

import pytest

from src import advisory_snapshot
from src.cap.catalogue import HAZARD_GROUPS
from src.forecasts.advisories import (
    IMPACT_FROM_SEVERITY,
    LIKELIHOOD_FROM_CERTAINTY,
)
from src.wxproducts import forecast_pdf, weather_sheet
from src.wxproducts.schemas import PublicPublishedProduct
from tests.wxproducts.test_one_page_sheets import (
    alert,
    captured,
    printed,
    render,
    sheet_values,
)

TITLES = [event for group in HAZARD_GROUPS for event in group.events]
NONE_SAID = (
    "No warning in force",
    "No alert in force",
    "No alert was in force",
    "No small craft advisory",
)


def html(kind: str, values: dict[str, str]) -> str:
    """The sheet's words before layout: fast enough for every title on the list."""
    if kind != "marine-forecast":
        context = forecast_pdf.forecast_context(kind, values, status="", revision="r1")
    else:
        context = forecast_pdf.marine_forecast_context(values, status="", revision="r1")
    return forecast_pdf.weather_html(context)


@pytest.mark.parametrize("kind", ["evening", "marine-forecast"])
def test_with_any_title_in_force_nothing_says_there_is_none(kind):
    values = sheet_values(kind, long=False, items=[])
    for title in TITLES:
        page = html(kind, values | {"advisories": captured([alert(title)])})
        assert title in page, title
        for words in NONE_SAID:
            assert words not in page, title


def test_no_warning_is_said_once_when_nothing_is_in_force():
    page = html(
        "marine-forecast", sheet_values("marine-forecast", long=False, items=[])
    )
    assert page.count("No alert in force at 6:55 a.m., Thu 24 Sep") == 1
    assert page.count("No small craft advisory in force at 6:55 a.m., Thu 24 Sep.") == 1


def snapshot_at(captured_at: str, items: list[dict[str, str]]) -> str:
    return json.dumps({"complete": True, "capturedAt": captured_at, "items": items})


@pytest.mark.parametrize("kind", ["morning", "marine-forecast"])
def test_an_issue_made_again_after_the_start_does_not_say_starts_later(kind):
    began = alert("Small craft", validFrom="2026-09-24T09:00")
    values = sheet_values(kind, long=False, items=[]) | {
        # 09:30 in Grenada; the sheet still carries the scheduled 07:00.
        "advisories": snapshot_at("2026-09-24T13:30:00+00:00", [began])
    }
    assert "starts later" not in printed(render(kind, values)).lower()
    early = values | {"advisories": snapshot_at("2026-09-24T10:00:00+00:00", [began])}
    assert "starts later" in printed(render(kind, early)).lower()


def test_what_ended_before_it_was_issued_again_is_not_in_force():
    over = alert("Flood", validTo="2026-09-24T09:00")
    values = sheet_values("morning", long=False, items=[]) | {
        "advisories": snapshot_at("2026-09-24T13:30:00+00:00", [over])
    }
    assert "CAP Flood" not in printed(render("morning", values))


def test_alerts_left_out_are_counted_on_the_sheet():
    values = sheet_values("morning", long=False, items=[]) | {
        "advisories": json.dumps(
            {
                "capturedAt": "2026-09-24T10:55:00+00:00",
                "complete": True,
                "omitted": 3,
                "items": [alert("Flood")],
            }
        )
    }
    assert "3 more in force: see weather.gd" in printed(render("morning", values))
    none_listed = values | {
        "advisories": json.dumps(
            {
                "capturedAt": "2026-09-24T10:55:00+00:00",
                "complete": True,
                "omitted": 1,
                "items": [],
            }
        )
    }
    text = printed(render("morning", none_listed))
    assert "1 more in force: see weather.gd" in text
    assert "No warning in force" not in text


def test_every_part_of_a_warning_prints_its_own_level_area_and_period():
    """Red is over before the issue, yellow starts before it, orange long after it."""
    parts = [
        alert(
            "Flood",
            colour,
            validFrom=f"2026-09-24T{begins}",
            validTo=f"2026-09-24T{ends}",
            areas=area,
        )
        for colour, begins, ends, area in (
            ("red", "05:00", "06:58", "St. George"),
            ("orange", "15:00", "20:00", "Carriacou"),
            ("yellow", "06:57", "12:00", "St. John"),
        )
    ]
    values = sheet_values("morning", long=False, items=parts)
    text = printed(render("morning", values))
    for area in ("St. George", "Carriacou", "St. John"):
        assert area in text
    assert "until 6:58 a.m." in text
    assert text.count("Starts later") == 1
    public = json.loads(advisory_snapshot.public(values["advisories"]))["items"]
    assert [(i["colour"], i["validTo"]) for i in public] == [
        ("red", "2026-09-24T06:58"),
        ("orange", "2026-09-24T20:00"),
        ("yellow", "2026-09-24T12:00"),
    ]


@pytest.mark.parametrize("kind", ["morning", "marine-forecast"])
def test_the_strongest_warning_is_number_one_whatever_its_kind(kind):
    items = [
        alert("Small craft"),
        alert("Flood"),
        alert("Wind", "orange", validFrom="2026-09-24T18:00"),
        alert("High surf", "orange", validFrom="2026-09-24T10:00"),
        alert("Landslide", "red", validFrom="2026-09-25T06:00"),
    ]
    page = html(kind, sheet_values(kind, long=False, items=items))
    places = [
        page.index(f"CAP {title}") for title in ("Landslide", "High surf", "Wind")
    ]
    weaker = [page.index(f"CAP {title}") for title in ("Flood", "Small craft")]
    assert [*places, min(weaker)] == sorted([*places, min(weaker)])


MARINE_ENDS = {"validFrom": "2026-09-24T12:00", "validTo": "2026-09-24T17:00"}
MARINE_LATER = {"validFrom": "2026-09-24T20:00", "validTo": "2026-09-25T17:00"}


@pytest.mark.parametrize(
    ("alerts", "expected"),
    [
        (
            [MARINE_ENDS],
            "Small craft: a marine alert ends at 5:00 p.m., Thu 24 Sep, by the "
            "time of issue. Check weather.gd.",
        ),
        (
            [MARINE_ENDS, MARINE_LATER],
            "Small craft: a marine alert ends at 5:00 p.m., Thu 24 Sep, by the "
            "time of issue, and another starts later. Check weather.gd.",
        ),
        ([MARINE_LATER], "a marine alert has been issued and starts later."),
        ([MARINE_ENDS, {}], "a marine alert is in force."),
    ],
    ids=["over by then", "over by then, another later", "later", "one in force"],
)
def test_small_craft_speaks_of_the_time_of_issue(alerts, expected):
    """Saved at 3:00 p.m. for 6:00 p.m."""
    items = [alert("Small craft", **changes) for changes in alerts]
    values = sheet_values("marine-forecast", long=False, items=[]) | {
        "issuedAt": "2026-09-24T18:00",
        "advisories": snapshot_at("2026-09-24T19:00:00+00:00", items),
    }
    page = html("marine-forecast", values)
    assert expected in page
    in_force = "exercise caution" in page
    assert in_force is ("in force" in expected)
    assert not any(words in page for words in NONE_SAID)


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (
            "",
            "2026-12-25T00:00",
            "Until 12:00 midnight at the end of Thu 24 Dec",
        ),
        (
            "2026-12-25T00:00",
            "",
            "From 12:00 midnight at the start of Fri 25 Dec until further notice",
        ),
    ],
)
def test_midnight_says_which_day_it_belongs_to(start, end, expected):
    assert forecast_pdf.warning_period(start, end) == expected


def long_words(prefix: str) -> str:
    """12,000 characters in which every word is its own."""
    return " ".join(f"{prefix}{number:05d}" for number in range(1800))


@pytest.mark.parametrize(
    ("kind", "keys"),
    [("marine-forecast", ["outlook"]), ("flood", ["impacts", "response"])],
)
def test_very_long_text_loses_no_word(kind, keys):
    texts = {key: long_words(key[0]) for key in keys}
    assert all(len(text) >= 12000 for text in texts.values())
    values = sheet_values(kind, long=False, items=[]) | texts
    document = render(kind, values)
    page_words = []
    for page in document.pages:
        for box in page._page_box.descendants():
            # Only what lands above the footer (the 40mm bottom margin) counts.
            if (
                type(box).__name__ == "TextBox"
                and box.position_y + box.height <= page.height - 40 * 96 / 25.4 + 1
                and box.position_x + box.width <= page.width
            ):
                page_words += box.text.split()
    missing = {word for text in texts.values() for word in text.split()} - set(
        page_words
    )
    assert not missing, sorted(missing)[:5]
    assert len(document.pages) > 1


def test_the_no_warning_line_is_one_line():
    document = render("morning", sheet_values("morning", long=False, items=[]))
    boxes = [
        box.text
        for page in document.pages
        for box in page._page_box.descendants()
        if type(box).__name__ == "TextBox"
    ]
    assert "No alert in force at 6:55 a.m., Thu 24 Sep" in boxes


def test_an_official_title_is_not_told_twice_that_it_is_a_warning():
    part = alert("Hurricane Warning")
    values = sheet_values("morning", long=False, items=[part])
    text = printed(render("morning", values))
    assert "Yellow: Hurricane Warning" in text
    assert "warning: hurricane" not in text.lower()


@pytest.mark.parametrize(
    ("end", "expected"),
    [
        (
            "2026-09-25T00:00",
            "7:00 a.m., Thu 24 Sep to 12:00 midnight at the end of Thu 24 Sep",
        ),
        (
            "2026-09-25T07:00",
            "7:00 a.m., Thursday 24 September to 7:00 a.m., Friday 25 September 2026",
        ),
    ],
)
def test_the_valid_line_names_the_day_of_a_midnight_like_the_period(end, expected):
    start = "2026-09-24T07:00"
    values = {"issuedAt": start, "validFrom": start, "validTo": end}
    context = forecast_pdf.forecast_context("morning", values, status="", revision="r")
    assert context["valid"] == expected


@pytest.mark.parametrize("kind", ["evening", "marine-forecast"])
def test_a_warning_that_ends_before_the_issue_hour_is_on_an_early_sheet(kind):
    """Published at 3:00 p.m. for later: the sheet is public from then on."""
    ending = alert("Flood", validTo="2026-09-24T17:00")
    values = sheet_values(kind, long=False, items=[]) | {
        "issuedAt": "2026-09-24T18:00",
        "advisories": snapshot_at("2026-09-24T19:00:00+00:00", [ending]),
    }
    page = html(kind, values)
    assert "CAP Flood" in page
    assert "until 5:00 p.m., Thu 24 Sep" in page
    assert not any(words in page for words in NONE_SAID)


def test_an_old_snapshot_that_loses_its_last_warning_says_it_is_not_known():
    """It may hold one part of a warning of which another part was still in force."""
    over = alert("Flood", validTo="2026-09-24T06:30")
    values = sheet_values("marine-forecast", long=False, items=[]) | {
        "advisories": snapshot_at("2026-09-24T10:55:00+00:00", [over])
    }
    page = html("marine-forecast", values)
    assert "It is not known if a warning was in force" in page
    assert not any(words in page for words in NONE_SAID)


BROKEN = [
    "[" * 11_000,
    "[1]",
    '{"complete": true, "items": null}',
    '{"complete": true}',
    '{"complete": true, "items": ["Flood"]}',
    '{"complete": true, "items": [{"title": null}]}',
    '{"complete": true, "items": [], "omitted": "3"}',
    '{"complete": "yes", "items": []}',
]


@pytest.mark.parametrize("stored", BROKEN, ids=range(len(BROKEN)))
def test_a_broken_snapshot_is_incomplete_and_stops_no_reader(stored):
    public = PublicPublishedProduct(
        id=uuid4(),
        revision=1,
        publishedAt=datetime(2026, 9, 24, 11, tzinfo=UTC),
        kind="morning",
        values={"advisories": stored},
    )
    assert json.loads(public.values["advisories"])["complete"] is False
    values = sheet_values("marine-forecast", long=False, items=[])
    page = html("marine-forecast", values | {"advisories": stored})
    assert not any(words in page for words in NONE_SAID)


@pytest.mark.parametrize("title", ["Heat wave", "Heat-wave", "Tropical wave"])
def test_a_wave_of_heat_or_the_tropics_is_not_put_under_sea(title):
    assert forecast_pdf._hazard_row(title) != "sea"
    assert forecast_pdf._hazard_row("Large waves") == "sea"


def test_an_all_clear_says_so_in_its_title():
    values = sheet_values("flood", long=False, items=[]) | {
        "level": "Green",
        "notice": "All clear",
    }
    text = printed(render("flood", values))
    assert "ALL CLEAR: FLOOD / HEAVY RAIN" in text
    assert "alert: flood" not in text.lower()


def test_sectors_are_printed_once_in_words():
    values = sheet_values("marine", long=False, items=[]) | {
        "sectors": "marine,tourism"
    }
    context = forecast_pdf.bulletin_context("marine", values, status="", revision="r")
    assert dict(context["facts"])["Sectors"] == "Tourism & outdoors, Marine"
    assert "marine,tourism" not in dict(context["facts"]).values()


@pytest.mark.parametrize("value", ["0001-01-01T00:00", "9999-12-31T23:59"])
def test_a_time_at_the_end_of_the_calendar_stops_no_sheet(value):
    broken = alert("Flood", validFrom=value, validTo=value, issuedAt=value)
    values = sheet_values("morning", long=False, items=[broken])
    assert "Until further notice" in html("morning", values)
    assert weather_sheet.valid_line({"validFrom": value, "validTo": value}) == "—"


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        ("05:12", "5:12 a.m."),
        ("05:12, 17:40", "5:12 a.m., 5:40 p.m."),
        ("5:12 p.m.", "5:12 p.m."),
        ("about noon", "about noon"),
    ],
)
def test_a_marine_bulletin_prints_tides_and_sun_on_the_12_hour_clock(stored, expected):
    values = {"level": "Yellow", "highTides": stored, "sunset": "17:52"}
    context = forecast_pdf.bulletin_context("marine", values, status="", revision="r1")
    cells = {cell["label"]: cell["value"] for cell in context["cells"]}
    assert (cells["High tides"], cells["Sunset"]) == (expected, "5:52 p.m.")


@pytest.mark.parametrize("level", ["Green", "Yellow", ""])
def test_an_all_clear_is_named_at_every_level_and_keeps_the_typed_text(level):
    # Older issues had other levels, or none.
    values = sheet_values("flood", long=False, items=[]) | {
        "level": level,
        "notice": " All clear",
        "response": "Stay out of rivers.",
    }
    text = printed(render("flood", values))
    assert "all clear" in text.lower()
    assert "Stay out of rivers." in text
    assert not any(word in text for word in weather_sheet.ACTIONS.values())


@pytest.mark.parametrize("notice", ["Information", "Update", "Watch", "Advisory"])
def test_every_notice_is_on_the_page(notice):
    values = sheet_values("flood", long=False, items=[]) | {
        "level": "Green",
        "notice": notice,
    }
    assert notice.lower() in printed(render("flood", values)).lower()


def test_a_note_to_the_author_is_not_a_unit():
    values = sheet_values("cyclone", long=False, items=[]) | {"wind": "85"}
    values |= {"movement": "85"}
    assert "include units" not in printed(render("cyclone", values))


def test_many_short_lines_lose_no_word():
    lines = [f"Line {number:03d}." for number in range(110)]
    values = sheet_values("flood", long=False, items=[]) | {
        "response": "\n".join(lines)
    }
    text = printed(render("flood", values))
    assert all(line in text for line in lines)


def marked(context) -> list[tuple[str, list[int]]]:
    return [
        (square["colour"], square["marks"])
        for row in context["matrix"]
        for square in row
        if square["marks"]
    ]


@pytest.mark.parametrize("kind", ["morning", "midday", "evening", "marine-forecast"])
@pytest.mark.parametrize(
    ("colour", "certainty", "severity", "agrees"),
    [
        ("red", "Observed", "Extreme", True),
        ("orange", "Likely", "Severe", True),
        ("yellow", "Possible", "Moderate", True),
        # The words of these warnings lead to an orange square.
        ("red", "Likely", "Extreme", False),
        ("yellow", "Likely", "Moderate", False),
    ],
)
def test_a_warning_is_never_marked_on_another_colour(
    kind, colour, certainty, severity, agrees
):
    warning = alert(
        "Flood",
        colour,
        likelihood=LIKELIHOOD_FROM_CERTAINTY[certainty],
        impact=IMPACT_FROM_SEVERITY[severity],
    )
    values = sheet_values(kind, long=False, items=[warning])
    build = (
        forecast_pdf.marine_forecast_context
        if kind == "marine-forecast"
        else partial(forecast_pdf.forecast_context, kind)
    )
    context = build(values, status="", revision="r")
    assert marked(context) == ([(colour, [1])] if agrees else [])
    text = printed(render(kind, values))
    assert f"{colour} warning: flood" in text.lower()
    assert ("No square is marked" in text) is not agrees


@pytest.mark.parametrize(("impact", "agrees"), [("Minimal", True), ("Minor", False)])
def test_a_green_alert_is_never_marked_on_yellow(impact, agrees):
    values = sheet_values("flood", long=False, items=[]) | {
        "level": "Green",
        "likelihood": "Medium",
        "impact": impact,
    }
    context = forecast_pdf.bulletin_context("flood", values, status="", revision="r")
    assert marked(context) == ([("green", [1])] if agrees else [])
    assert ("No square is marked" in printed(render("flood", values))) is not agrees


@pytest.mark.parametrize("others", [1, 2, 3])
def test_an_unmarked_alert_among_others_is_named(others):
    items = [alert("Flood", "red", likelihood="Medium", impact="Severe")] + [
        alert(f"Wind {n}", "orange") for n in range(others)
    ]
    values = sheet_values("morning", long=False, items=items)
    context = forecast_pdf.forecast_context("morning", values, status="", revision="r")
    assert marked(context) == [("orange", list(range(2, others + 2)))]
    assert "Not marked (square of another colour): 1" in printed(
        render("morning", values)
    )


@pytest.mark.parametrize("others", [0, 1, 2, 3])
def test_an_outlook_without_a_level_is_never_marked(others):
    outlook = alert("Flood", "", likelihood="Low", impact="Severe")
    items = [alert(f"Wind {n}", "orange") for n in range(others)] + [outlook]
    values = sheet_values("morning", long=False, items=items)
    context = forecast_pdf.forecast_context("morning", values, status="", revision="r")
    number = next(a["number"] for a in context["advisories"] if not a["colour"])
    assert number not in [mark for _, marks in marked(context) for mark in marks]
    assert sum(len(marks) for _, marks in marked(context)) == others
    text = printed(render("morning", values))
    if others:
        assert f"Not marked (no level): {number}" in text
    else:
        assert "No square is marked: the alert has no level" in text
    assert ("Each number is an alert" in text) is (others > 1)


@pytest.mark.parametrize("marks", [True, False])
@pytest.mark.parametrize("kind", ["morning", "midday", "evening", "marine-forecast"])
def test_the_longest_reason_keeps_the_pages(kind, marks):
    """Both reasons in one line, beside the longest text."""
    items = [
        alert("Flood", "", likelihood="Low", impact="Severe"),
        alert("Wind", "red", likelihood="Medium", impact="Severe"),
        alert("Heat", "orange" if marks else "yellow"),
        alert("Dust", "orange" if marks else "yellow"),
    ]
    values = sheet_values(kind, long=True, items=items)
    document = render(kind, values)
    assert "(no level, or a square of another colour)" in printed(document)
    assert ("Each number is an alert" in printed(document)) is marks
    assert len(document.pages) == 2
