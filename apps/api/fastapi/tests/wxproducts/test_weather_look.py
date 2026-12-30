"""The look of the daily forecast PDFs that the owner approved on 30 December 2026."""

import json
import re
import zlib
from collections.abc import Iterator
from typing import Any

import pytest

from src.wxproducts import forecast_pdf, service, validation, weather_sheet
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import current_input
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions
from tests.wxproducts.test_one_page_sheets import (
    alert,
    captured,
    printed,
    render,
    sheet_values,
)

TIDES = {
    "tide1Type": "High",
    "tide1Time": "04:10",
    "tide1Height": "0.6",
    "tide2Type": "Low",
    "tide2Time": "10:20",
    "tide3Type": "High",
    "tide3Time": "16:35",
    "tide3Height": "0.5",
}
LAND = {
    "maxTemperature": "30",
    "minTemperature": "25",
    "windDirFrom": "E",
    "windSpeedMin": "13",
    "windSpeedMax": "22",
    "windGust": "27",
    "rainChance": "Medium",
    "seaStateFrom": "Moderate",
    "waveHeightMin": "2.1",
    "waveHeightMax": "2.7",
}


def cells(kind: str, values: dict[str, str]) -> list[tuple[str, str]]:
    context = forecast_pdf.forecast_context(kind, values, status="", revision="r1")
    return [(cell["label"], cell["value"]) for cell in context["cells"]]


def test_the_conditions_keep_both_tides_and_both_sun_times_side_by_side():
    sun = {"sunsetToday": "17:52", "sunriseTomorrow": "06:27"}
    assert cells("morning", LAND | TIDES | sun) == [
        ("Highest today", "30°C"),
        ("Lowest tonight", "25°C"),
        ("Wind, gusts 31 mph", "E 15–25 mph"),
        ("Chance of rain", "Medium"),
        ("Seas", "Moderate"),
        ("Waves", "7–9 ft"),
        ("High tide, 2 and 1.6 ft", "4:10 a.m., 4:35 p.m."),
        ("Low tide", "10:20 a.m."),
        ("Sunset today", "5:52 p.m."),
        ("Sunrise tomorrow", "6:27 a.m."),
    ]
    midday = cells("midday", LAND | TIDES | {"observedTemperature": "29.4"})
    assert midday[0] == ("Airport at midday", "29.4°C")
    assert ("Seas, 7–9 ft", "Moderate") in midday
    evening = cells(
        "evening", {k: v for k, v in LAND.items() if k != "maxTemperature"} | TIDES
    )
    assert evening[:4] == [
        ("Lowest tonight", "25°C"),
        ("Chance of rain", "Medium"),
        ("Wind", "E 15–25 mph"),
        ("Gusts", "31 mph"),
    ]
    for kind in (midday, evening):
        assert [label.split(",")[0] for label, _ in kind].index("High tide") % 2 == 0


@pytest.mark.parametrize("missing", sorted(LAND))
@pytest.mark.parametrize("kind", ["morning", "midday", "evening"])
def test_no_value_is_lost_when_another_is_missing(kind, missing):
    values = {k: v for k, v in LAND.items() if k != missing} | TIDES
    if kind == "midday":
        values["observedTemperature"] = "29.4"
    context = forecast_pdf.forecast_context(kind, values, status="", revision="r1")
    said = " ".join(f"{c['label']} {c['value']}" for c in context["cells"])
    for tile in context["tiles"]:
        if not tile["icon"].startswith("arrow"):
            assert tile["value"] in said, tile


def named(**changes: str) -> dict[str, Any]:
    item: dict[str, Any] = alert("Rough seas", **changes)
    weather_sheet.name_alerts([item])
    return item


@pytest.mark.parametrize(
    ("colour", "card", "action"),
    [
        ("green", "Green alert: Rough seas", "Low impact"),
        ("yellow", "Yellow warning: Rough seas", "Be aware"),
        ("orange", "Orange warning: Rough seas", "Be prepared"),
        ("red", "Red warning: Rough seas", "Take action now"),
        ("", "Alert: Rough seas", "Level not given"),
    ],
)
def test_an_alert_is_named_by_its_level(colour, card, action):
    item = named(colour=colour)
    assert (item["card"], item["action"]) == (card, action)


def test_a_rating_is_said_only_as_far_as_it_was_given():
    assert named()["rating"] == "High likelihood, significant impact"
    assert named(impact="")["rating"] == "High likelihood, not given impact"
    assert named(impact="", likelihood="")["rating"] == (
        "Likelihood and impact not given"
    )


def evening(items: list[dict[str, str]], **changes: Any) -> dict[str, str]:
    days = {}
    for day in range(1, 5):
        days |= {
            f"day{day}Date": f"2026-09-{24 + day}",
            f"day{day}Weather": "Fair.",
            f"day{day}WindGust": "27",
            f"day{day}WindSpeedMin": "13",
            f"day{day}Sunrise": "05:56",
            f"day{day}Sunset": "18:12",
        }
    snapshot = json.loads(captured(items)) | changes
    return (
        sheet_values("evening", long=False, items=[])
        | days
        | {"advisories": json.dumps(snapshot)}
    )


def day_alerts(values: dict[str, str]) -> list[tuple[list[int], bool]]:
    context = forecast_pdf.forecast_context("evening", values, status="", revision="r")
    return [
        ([a["number"] for a in d["alerts"]], d["no_alert"]) for d in context["days"]
    ]


def test_each_day_of_the_evening_names_only_its_own_alerts():
    items = [
        # Over at the first minute of the 26th: not an alert of that day.
        alert("Wind", validFrom="2026-09-24T06:00", validTo="2026-09-26T00:00"),
        alert("Flood", "red", validFrom="2026-09-26T06:00", validTo="2026-09-27T06:00"),
        alert("Heat", "green", validFrom="2026-09-28T00:00", validTo=""),
    ]
    assert [numbers for numbers, _ in day_alerts(evening(items))] == [
        [2],
        [1],
        [1],
        [3],
    ]


@pytest.mark.parametrize("change", [{"complete": False}, {"omitted": 2}])
def test_a_day_says_no_alert_only_when_every_alert_was_read(change):
    assert day_alerts(evening([]))[0] == ([], True)
    assert day_alerts(evening([], **change))[0] == ([], False)
    text = printed(render("evening", evening([], **change)))
    assert "No alert" not in text
    assert text.count("See weather.gd") == 4


def test_a_day_keeps_its_gusts_and_sun_times():
    text = printed(render("evening", evening([])))
    assert text.count(", gusts 31 mph") == 4
    assert text.count("Sun: 5:56 a.m. to 6:12 p.m.") == 4


def test_the_evening_alerts_stand_together_on_page_two():
    document = render("evening", evening([alert("Flood"), alert("Wind")]))
    assert len(document.pages) == 2
    first = " ".join(
        box.text
        for box in document.pages[0]._page_box.descendants()
        if type(box).__name__ == "TextBox"
    )
    assert "Yellow warning: flood" in first
    assert "page 2" in first
    assert "What to do" not in first


def test_only_the_alerts_that_fit_stand_on_page_one():
    short = {"impacts": "Loose items may blow about.", "response": "Tie them down."}
    items = [alert(name, **short) for name in ("Wind", "Flood", "Heat", "Dust")]
    values = sheet_values("morning", long=False, items=items)
    values.pop("word", None)
    text = printed(render("morning", values))
    assert "Page 1 of 2" in text
    assert "2 more on page 2" in text
    assert "Alerts and advisories (4), continued".lower() in text.lower()
    assert text.count("What to do") == 4


def test_a_very_long_summary_loses_no_word():
    words = " ".join(f"s{number:05d}" for number in range(1500))
    values = sheet_values("morning", long=False, items=[alert("Flood")])
    document = render("morning", values | {"summary": words})
    foot = 40 * 96 / 25.4
    seen = {
        word
        for page in document.pages
        for box in page._page_box.descendants()
        if type(box).__name__ == "TextBox"
        and box.position_y + box.height <= page.height - foot + 1
        for word in box.text.split()
    }
    assert not set(words.split()) - seen


def streams(content: bytes) -> Iterator[bytes]:
    for found in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", content, re.DOTALL):
        try:
            yield zlib.decompress(found[1])
        except zlib.error:
            continue


@pytest.mark.parametrize("kind", ["morning", "evening", "marine-forecast", "marine"])
def test_an_archived_sheet_keeps_to_its_standard(kind):
    values = sheet_values(kind, long=False, items=[alert("Flood")])
    content = forecast_pdf.render_sheet_pdf(
        kind, values, status="", revision="r1", archival=True
    )
    # PDF/A forbids image smoothing: with it a file only claims the standard.
    assert b"/Interpolate true" not in content
    accessible = kind in forecast_pdf.TITLES
    metadata = next(
        text
        for text in streams(content)
        if b"<pdfaid:part>" in text or b"pdfaid:part=" in text
    )
    assert (b"<pdfuaid:part>1</pdfuaid:part>" in metadata) is accessible


async def test_a_sheet_that_cannot_be_drawn_never_stops_a_publication(
    weather_sessions, actor, monkeypatch
):
    def broken(*_: Any, **__: Any) -> None:
        raise RuntimeError("no sheet today")

    monkeypatch.setattr(forecast_pdf, "render_document", broken)
    payload = current_input(action="publish")
    async with weather_sessions() as session:
        await service.write_product(session, payload, actor)
        source = await service.pdf_source(session, payload.id, 1, None)
    assert source.current_publication


def test_the_times_are_given_with_their_days_in_full():
    values = {"issuedAt": "2027-01-01T07:00", "validFrom": "2026-12-31T18:00"}
    assert weather_sheet.issued_line(values) == "7:00 a.m., Friday 1 January 2027"
    assert weather_sheet.issued_line({}) == "—"
    assert weather_sheet.valid_line(values | {"validTo": "2027-01-01T18:00"}) == (
        "6:00 p.m., Thursday 31 December 2026 to 6:00 p.m., Friday 1 January 2027"
    )
    assert weather_sheet.valid_line(values) == "—"
    assert validation.GRENADA.key == "America/Grenada"
