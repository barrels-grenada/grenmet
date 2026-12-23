"""The published warning's PDF (pure: no database, no storage)."""

from datetime import UTC, datetime
from typing import Any

import pytest

from src.cap import pdf as cap_pdf
from src.utils import sheet_frame

SENT = datetime(2026, 9, 24, 20, 0, tzinfo=UTC)  # 4:00 p.m. in Grenada
NOW = datetime(2026, 9, 24, 20, 5, tzinfo=UTC)


def block(**changes: Any) -> dict[str, Any]:
    return {
        "headline": "Flash flooding expected in the north",
        "event": "Flood",
        "severity": "Severe",
        "urgency": "Immediate",
        "certainty": "Likely",
        "description": "Heavy rainfall expected across St. George's.",
        "instruction": "Move to higher ground.",
        "onset": datetime(2026, 9, 24, 22, 0, tzinfo=UTC),
        "effective": None,
        "expires": datetime(2026, 9, 25, 12, 0, tzinfo=UTC),
        "parameters": [
            {"value_name": "GMS:product", "value": "Warning"},
            {"value_name": "awareness_level", "value": "3; orange; Severe"},
        ],
        "areas": ["St. Mark", "St. John"],
    } | changes


def render(
    monkeypatch,
    *blocks: dict[str, Any],
    status="Actual",
    msg_type="Alert",
    refs=(),
    reason=None,
) -> tuple[str, int]:
    """The printed words and the page count."""
    seen = {}
    fit = sheet_frame.fit

    def keep(*args, **kwargs):
        seen["document"] = fit(*args, **kwargs)
        return seen["document"]

    monkeypatch.setattr(sheet_frame, "fit", keep)
    result = cap_pdf.render_alert_pdf(
        identifier="GRD-2026-001",
        sent=SENT,
        status=status,
        msg_type=msg_type,
        info_blocks=list(blocks),
        references=refs,
        reason=reason,
        now=NOW,
    )
    assert result.startswith(b"%PDF-")
    pages = seen["document"].pages
    words = " ".join(
        box.text
        for page in pages
        for box in page._page_box.descendants()
        if type(box).__name__ == "TextBox"
    )
    return " ".join(words.split()), len(pages)


def test_a_warning_shows_level_period_areas_and_advice_on_one_page(monkeypatch):
    text, pages = render(monkeypatch, block())
    assert pages == 1
    for expected in (
        "Amber: Flood warning",
        "Be prepared",
        "Issued 4:00 p.m., Thu 24 Sep 2026",
        "From 6:00 p.m., Thu 24 Sep until 8:00 a.m., Fri 25 Sep · Starts later",
        "Reference GRD-2026-001",
        "St. Mark, St. John",
        "How likely: medium. How strong the impact: severe.",
        "What to expect",
        "What to do",
        "Move to higher ground.",
        "weather.gd",
    ):
        assert expected in text
    assert "NOT A" not in text


@pytest.mark.parametrize(
    ("status", "words"),
    [
        ("Exercise", "EXERCISE: NOT A REAL WARNING"),
        ("Test", "TEST MESSAGE: NOT A REAL WARNING"),
        ("Draft", "DRAFT: NOT A WARNING"),
        ("System", "SYSTEM MESSAGE: NOT A WARNING"),
        ("unknown", "DRAFT: NOT A WARNING"),
    ],
)
def test_what_is_not_actual_says_so_on_every_page(monkeypatch, status, words):
    long = block(description="Rain will continue. " * 190, instruction="Stay. " * 600)
    text, pages = render(monkeypatch, long, long, status=status)
    assert pages > 1
    assert text.count(words) >= pages


def test_an_update_names_what_it_replaces(monkeypatch):
    text, _ = render(
        monkeypatch, block(), msg_type="Update", refs=[("GRD-2026-000", SENT)]
    )
    assert "Replaces GRD-2026-000, sent 4:00 p.m., Thu 24 Sep" in text


@pytest.mark.parametrize(
    ("changes", "msg_type", "words"),
    [
        ({}, "Cancel", "Cancelled: this warning is over"),
        ({"response_types": ["AllClear"]}, "Update", "All clear: this warning is over"),
    ],
)
def test_a_cancel_or_all_clear_has_no_level_band(monkeypatch, changes, msg_type, words):
    text, _ = render(monkeypatch, block(**changes), msg_type=msg_type)
    assert words in text
    for absent in ("Amber", "Be prepared", "Warning period", "How likely"):
        assert absent not in text
    assert "Was for" in text


def test_each_block_keeps_its_own_period_and_areas(monkeypatch):
    over = block(
        event="Wind",
        onset=None,
        expires=datetime(2026, 9, 24, 19, 0, tzinfo=UTC),
        areas=["Carriacou"],
    )
    text, _ = render(monkeypatch, block(), over)
    assert text.lower().count("warning period") == 2
    assert "Until 3:00 p.m., Thu 24 Sep" in text
    assert "Carriacou" in text
    assert text.count("This part has ended.") == 1


@pytest.mark.parametrize(
    "level", ["", "orange", "3; orange; Minor", "9; purple; Severe"]
)
def test_no_declared_colour_is_never_guessed(monkeypatch, level):
    parameters = [{"value_name": "awareness_level", "value": level}]
    text, _ = render(
        monkeypatch, block(parameters=parameters, onset=None, expires=None)
    )
    for absent in ("Amber", "Red:", "Yellow", "Green", "Be prepared", "Take action"):
        assert absent not in text
    assert "Until further notice" in text


def test_text_is_escaped_and_keeps_its_lines(monkeypatch):
    text, _ = render(
        monkeypatch,
        block(
            headline="<script>alert(1)</script>",
            description="Line one\nLine two & more",
            instruction="<b>Move</b>",
        ),
    )
    assert "<script>alert(1)</script>" in text
    assert "<b>Move</b>" in text
    assert "Line one Line two & more" in text
    css = (sheet_frame.BASE / "sheet.css").read_text()
    assert "white-space: pre-wrap" in css


def test_unicode_and_empty_blocks_render(monkeypatch):
    text, _ = render(
        monkeypatch, {"headline": "Tempête: Grenâda", "description": "Café ☂"}
    )
    assert "Tempête: Grenâda" in text
    assert render(monkeypatch)[0]


def test_the_sheet_font_exists():
    assert (sheet_frame.BASE / "fonts" / "NotoSans-Regular.ttf").is_file()


def test_a_cancel_gives_its_reason(monkeypatch):
    text, _ = render(monkeypatch, msg_type="Cancel", reason="The rain has moved away.")
    assert "Cancelled: this warning is over" in text
    assert "The rain has moved away." in text
