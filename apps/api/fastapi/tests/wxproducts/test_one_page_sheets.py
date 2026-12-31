"""Every weather sheet keeps to its pages, with the alerts in force (#1197).

A daily forecast is one A4 page and has a second one only for its alerts (owner,
30 December 2026); the other sheets are one page, the Climate Bulletin two."""

import json
from collections.abc import AsyncGenerator

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_snapshot
from src.main import app
from src.wxproducts import forecast_pdf, validation
from src.wxproducts.dependencies import ProductAuthor, get_author, get_session
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_preview import payload
from tests.wxproducts.test_public_products import insert_product, snapshot
from tests.wxproducts.test_public_products import weather_db as weather_db
from tests.wxproducts.test_validation import complete

SENTENCE = (
    "Cloudy to overcast with periods of moderate to heavy showers and isolated "
    "thunderstorms, mainly over northern and interior districts, becoming partly "
    "cloudy from late evening."
)


def clipped(text: str) -> str:
    """The longest text a snapshot item can carry."""
    return (text * 9)[:399] + "…"


IMPACTS = clipped("Heavy showers may flood low roads and rivers may rise quickly. ")
RESPONSE = clipped("Stay away from rivers and ghauts and follow official updates. ")


def alert(title: str, colour: str = "yellow", **changes: str) -> dict[str, str]:
    return {
        "source": "CAP",
        "title": title,
        "product": "Warning",
        "colour": colour,
        "likelihood": "High",
        "impact": "Significant",
        "impacts": IMPACTS,
        "response": RESPONSE,
        "validFrom": "2026-09-24T12:00",
        "validTo": "2026-09-25T12:00",
        "areas": "St. John, St. Mark, St. Patrick and Carriacou",
        "issuedAt": "2026-09-24T05:00",
        "reference": f"CAP {title}",
    } | changes


FOUR = [
    alert("Flood", "red"),
    alert("Wind", "orange", validFrom="2026-09-24T18:00"),
    alert("Small craft", validTo=""),
    alert("Tropical cyclone", "orange"),
]


def captured(items: list[dict[str, str]], *, complete: bool = True) -> str:
    return json.dumps(
        {
            # 06:55 in Grenada, just before the morning issue.
            "capturedAt": "2026-09-24T10:55:00+00:00",
            "complete": complete,
            "items": items,
        }
    )


def sheet_values(
    kind: str, *, long: bool, items: list[dict[str, str]]
) -> dict[str, str]:
    values = complete(kind) | {
        "issuedAt": "2026-09-24T07:00",
        "validFrom": "2026-09-24T07:00",
        "validTo": "2026-09-25T07:00",
    }
    if kind in validation.ADVISORY_KINDS:
        values["advisories"] = captured(items)
    if long:
        rules = {rule.key: rule for rule in validation.FIELDS[kind]}
        for key in ("summary", "synopsis", "outlook", "specialInterest", "systems"):
            if key in rules:
                values[key] = SENTENCE
        if "definition" in rules:
            values |= {"word": "Brief precipitation", "definition": SENTENCE}
        for day in range(1, 5):
            if f"day{day}Weather" in rules:
                values[f"day{day}Weather"] = SENTENCE
                values[f"day{day}Date"] = f"2026-09-{24 + day}"
                values[f"day{day}WindSpeedMin"] = "10"
                values[f"day{day}WaveHeightMin"] = "1.5"
        if kind in forecast_pdf.BULLETIN_NAMES:
            values |= {"impacts": IMPACTS * 2, "response": RESPONSE * 2}
    return values


def render(kind: str, values: dict[str, str]):
    return forecast_pdf.render_document(
        kind, values, status="DRAFT PREVIEW — NOT FOR ISSUE", revision="r1"
    )


def text_boxes(document):
    for page in document.pages:
        for box in page._page_box.descendants():
            if type(box).__name__ == "TextBox":
                yield box


def printed(document) -> str:
    return " ".join(" ".join(box.text for box in text_boxes(document)).split())


@pytest.mark.parametrize("long", [False, True], ids=["ordinary", "longest"])
@pytest.mark.parametrize("kind", sorted(forecast_pdf.SHEET_KINDS))
def test_every_kind_keeps_to_its_pages(kind, long):
    document = render(
        kind, sheet_values(kind, long=long, items=FOUR if long else FOUR[:1])
    )
    # The Climate Bulletin stays two pages: one would need type below 7.5pt.
    pages = forecast_pdf.EXPECTED_PAGES[kind]
    if kind in forecast_pdf.TITLES:
        assert len(document.pages) <= pages
        pages = len(document.pages)
    else:
        assert pages == (2 if kind == "climate-bulletin" else 1)
        assert len(document.pages) == pages
    assert f"Page 1 of {pages}" in printed(document)


AXIS = {
    "Very low",
    "Low",
    "Medium",
    "High",
    "Minimal",
    "Minor",
    "Significant",
    "Severe",
}


@pytest.mark.parametrize("kind", ["evening", "marine-forecast", "climate-bulletin"])
def test_reading_text_is_never_smaller_than_the_floor(kind):
    document = render(kind, sheet_values(kind, long=True, items=FOUR))
    for box in text_boxes(document):
        text = box.text.strip()
        points = box.style["font_size"] * 0.75
        if not text:
            continue
        axis = text in AXIS or text.isdigit() or text.startswith("How ")
        assert points >= (5.49 if axis else 7.49), (text, points)


@pytest.mark.parametrize("count", [1, 2, 4])
@pytest.mark.parametrize("kind", ["morning", "midday", "evening", "marine-forecast"])
def test_alerts_print_their_period_areas_and_rating(kind, count):
    document = render(kind, sheet_values(kind, long=False, items=FOUR[:count]))
    text = printed(document)
    if kind == "marine-forecast":
        assert len(document.pages) == 1
        assert text.lower().count("warning period") == count
        rating = "How likely: high. How strong the impact: significant."
    else:
        assert len(document.pages) <= 2
        assert text.count("What to do") == count
        rating = (
            "High likelihood of significant impact"
            if count == 1
            else "high likelihood, significant impact"
        )
        assert text.lower().count(rating.lower()) == count
        rating = rating.lower()
        text = f"{text} {text.lower()}"
    assert text.count("St. John, St. Mark, St. Patrick and Carriacou") == count
    assert text.count("Issued 5:00 a.m., Thu 24 Sep") == count
    assert text.count("Full text at weather.gd") == count
    assert rating in text
    assert "From 12:00 noon, Thu 24 Sep until 12:00 noon, Fri 25 Sep" in text
    if count > 1:
        assert "From 6:00 p.m., Thu 24 Sep until 12:00 noon, Fri 25 Sep" in text
        assert "Starts later" in text
    if count > 2:
        assert "until further notice" in text


def context(items: list[dict[str, str]] | None, *, complete: bool = True):
    values = {"issuedAt": "2026-09-24T07:00"}
    if items is not None:
        values["advisories"] = captured(items, complete=complete)
    return forecast_pdf.forecast_context("morning", values, status="", revision="r1")


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (
            "2026-09-24T22:00:00+00:00",
            "2026-09-25T12:00:00+00:00",
            "From 6:00 p.m., Thu 24 Sep until 8:00 a.m., Fri 25 Sep",
        ),
        ("2026-09-24T18:00", "", "From 6:00 p.m., Thu 24 Sep until further notice"),
        ("", "2026-09-25T00:00", "Until 12:00 midnight at the end of Thu 24 Sep"),
        ("", "", "Until further notice"),
    ],
)
def test_warning_period_is_said_in_grenada_time(start, end, expected):
    assert forecast_pdf.warning_period(start, end) == expected


def test_an_alert_that_ended_before_the_issue_is_not_in_force():
    over = alert("Flood", validFrom="", validTo="2026-09-24T06:00")
    result = context([over])
    assert result["advisories"] == []
    assert "CAP Flood" not in printed(
        render(
            "morning",
            sheet_values("morning", long=False, items=[over]),
        )
    )


def test_rows_group_the_alerts_and_number_them_like_the_matrix():
    result = context([alert("Heat"), alert("Coastal flood"), alert("Thunderstorm")])
    rows = {
        row["name"]: [item["number"] for item in row["items"]]
        for row in result["hazards"]
    }
    assert rows == {"Rain and weather": [1], "Sea": [2], "Heat": [3]}
    marks = [m for line in result["matrix"] for cell in line for m in cell["marks"]]
    assert sorted(marks) == [1, 2, 3]


def test_no_warning_is_said_only_when_every_source_was_read():
    none = printed(render("morning", sheet_values("morning", long=False, items=[])))
    assert none.count("No alert in force at") == 1
    base = sheet_values("morning", long=False, items=[])
    for advisories in ("", captured([], complete=False), "not json"):
        text = printed(render("morning", base | {"advisories": advisories}))
        assert "No alert" not in text
        assert "could not be read" in text
        assert "weather.gd" in text
    two = printed(
        render(
            "morning",
            base | {"advisories": captured(FOUR[:2], complete=False)},
        )
    )
    assert "No alert" not in two
    assert two.count("What to do") == 2
    assert "could not be read" in two


def test_nothing_is_printed_twice():
    values = sheet_values("morning", long=False, items=[]) | {
        "summary": "Fair with a passing shower.",
        "weatherType": "Showers",
        "weatherTypeText": "Fair with a passing shower.",
        "sunrise": "06:23",
        "sunset": "17:48",
        "sunsetToday": "17:48",
        "sunriseTomorrow": "06:24",
    }
    text = printed(render("morning", values))
    assert text.count("Fair with a passing shower.") == 1
    assert text.count("5:48 p.m.") == 1
    assert text.lower().count("sunrise") == 1
    assert "6:24 a.m." in text


@pytest.mark.parametrize("kind", ["morning", "evening", "marine-forecast"])
def test_retired_impact_keys_are_not_printed(kind):
    keys = (
        "weatherAlert",
        "weatherImpact",
        "weatherResponse",
        "windAlert",
        "windImpact",
        "marineAlert",
        "marineLevel",
        "marineImpact",
        "day1WindAlert",
    )
    retired = dict.fromkeys(keys, "RETIRED TEXT")
    values = sheet_values(kind, long=False, items=[]) | retired
    assert "RETIRED" not in printed(render(kind, values))


@pytest.mark.parametrize("kind", sorted(forecast_pdf.SHEET_KINDS))
def test_a_revision_with_only_an_issue_time_still_renders(kind):
    document = render(kind, {"issuedAt": "2025-01-02T07:00"})
    assert printed(document)


def test_an_alert_sheet_labels_its_period_and_sectors():
    values = sheet_values("flood", long=False, items=[]) | {
        "sectors": "marine,tourism",
        "area": "St. David",
    }
    text = printed(render("flood", values))
    assert "alert period" in text.lower()
    assert "From 7:00 a.m., Thu 24 Sep until 7:00 a.m., Fri 25 Sep" in text
    assert "or until superseded by the next issue" in text
    assert "St. David" in text
    assert "Tourism & outdoors, Marine" in text


@pytest.mark.usefixtures("db_async")
async def test_preview_route_puts_the_evening_alerts_on_page_two(
    async_client, actor, monkeypatch
):
    async def four(*_):
        return captured([alert(item["title"], validTo="") for item in FOUR])

    monkeypatch.setattr(advisory_snapshot, "capture", four)
    app.dependency_overrides[get_author] = lambda: ProductAuthor(actor, ["evening"])
    try:
        response = await async_client.post(
            "/api/v1/wxproducts/products/preview/pdf",
            json=payload("evening").model_dump(mode="json"),
        )
    finally:
        app.dependency_overrides.pop(get_author, None)
    assert response.status_code == 200, response.text
    assert response.headers["x-sheet-pages"] == "2"
    assert "x-sheet-warning" not in response.headers


async def test_public_response_leaves_out_the_keys_only_the_sheets_print(
    async_client, weather_db: AsyncSession
):
    product = snapshot(
        issuedAt="2000-01-01T00:00",
        validFrom="2000-01-01T00:00",
        validTo="2099-01-01T00:00",
        advisories=captured([alert("Flood")]),
    )
    await insert_product(weather_db, product)

    async def override() -> AsyncGenerator[AsyncSession]:
        yield weather_db

    app.dependency_overrides[get_session] = override
    try:
        listed = await async_client.get("/api/v1/wxproducts/public/products")
        one = await async_client.get(f"/api/v1/wxproducts/public/products/{product.id}")
    finally:
        app.dependency_overrides.pop(get_session, None)
    expected = {
        k: v for k, v in alert("Flood").items() if k not in ("areas", "issuedAt")
    }
    for values in (listed.json()["products"][0]["values"], one.json()["values"]):
        assert json.loads(values["advisories"])["items"] == [expected]
