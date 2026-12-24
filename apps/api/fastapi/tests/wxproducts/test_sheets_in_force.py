"""A sheet never says less than is in force (#1197)."""

import json

import pytest

from src.cap.catalogue import HAZARD_GROUPS
from src.wxproducts import forecast_pdf
from tests.wxproducts.test_one_page_sheets import (
    alert,
    captured,
    printed,
    render,
    sheet_values,
)

TITLES = [event for group in HAZARD_GROUPS for event in group.events]
NONE_SAID = ("No warning in force", "No small craft advisory is in force")


def html(kind: str, values: dict[str, str]) -> str:
    """The sheet's words before layout: fast enough for every title on the list."""
    build = (
        forecast_pdf.marine_forecast_context
        if kind == "marine-forecast"
        else lambda v, **kw: forecast_pdf.forecast_context(kind, v, **kw)
    )
    context = build(values, status="", revision="r1")
    name = "marine" if kind == "marine-forecast" else "forecast"
    template = forecast_pdf._environment().get_template(f"{name}.html.j2")
    return template.render(**context, density="normal")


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
    assert page.count("No warning in force") == 1
    assert page.count("No small craft advisory is in force") == 1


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
            {"complete": True, "omitted": 3, "items": [alert("Flood")]}
        )
    }
    assert "3 more in force: see weather.gd" in printed(render("morning", values))
    none_listed = values | {
        "advisories": json.dumps({"complete": True, "omitted": 1, "items": []})
    }
    text = printed(render("morning", none_listed))
    assert "1 more in force: see weather.gd" in text
    assert "No warning in force" not in text


@pytest.mark.parametrize(("state", "starts_later"), [("later", True), ("now", False)])
def test_a_warning_with_other_parts_says_so(state, starts_later):
    part = alert("Flood", validFrom="2026-09-24T12:00", otherParts=state)
    values = sheet_values("morning", long=False, items=[part])
    text = printed(render("morning", values))
    assert "Other parts have their own area, level or time." in text
    assert ("Starts later" in text) is starts_later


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
            # Only what lands above the footer (the 16.5mm bottom margin) counts.
            if (
                type(box).__name__ == "TextBox"
                and box.position_y + box.height <= page.height - 16.5 * 96 / 25.4 + 1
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
    assert "No warning in force" in boxes


def test_a_title_that_names_its_own_row_is_printed_once():
    part = alert("Hurricane Warning")
    values = sheet_values("morning", long=False, items=[part])
    text = printed(render("morning", values))
    assert text.replace("CAP Hurricane Warning", "").count("Hurricane Warning") == 1


@pytest.mark.parametrize(
    ("end", "expected"),
    [
        ("2026-09-25T00:00", "until 12:00 midnight at the end of Thu 24 Sep"),
        ("2026-09-25T07:00", "until 7:00 a.m., Fri 25 Sep"),
    ],
)
def test_the_valid_line_names_the_day_of_a_midnight_like_the_period(end, expected):
    start = "2026-09-24T07:00"
    values = {"issuedAt": start, "validFrom": start, "validTo": end}
    context = forecast_pdf.forecast_context("morning", values, status="", revision="r")
    assert context["valid"] == expected
