"""CAP image renderer tests (pure Pillow — no DB, no storage, no network)."""

import io
from datetime import UTC, datetime

import pytest
from PIL import Image, ImageDraw

from src.cap import picture
from src.cap.images import render_area_map, render_social_image

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def test_render_area_map_with_polygons_returns_png() -> None:
    polygons = [[[-61.75, 12.05], [-61.74, 12.05], [-61.74, 12.06], [-61.75, 12.06]]]
    png = render_area_map(
        polygons=polygons, identifier="GRD-2026-001", area_desc="St. George's"
    )
    assert png is not None
    assert png[:8] == _PNG_MAGIC


def test_render_area_map_without_geometry_returns_none() -> None:
    assert render_area_map(polygons=[], identifier="x", area_desc="") is None


def _part(
    severity: str = "Severe",
    *areas: str,
    headline: str = "EXERCISE: invented flood warning",
    expires: datetime | None = None,
    all_clear: bool = False,
) -> picture.Part:
    return picture.Part(
        severity=severity,
        headline=headline,
        areas=areas or ("St. George",),
        expires=expires,
        all_clear=all_clear,
    )


def _card(
    monkeypatch: pytest.MonkeyPatch,
    *parts: picture.Part,
    message_type: str = "Alert",
    standing: picture.Standing = "current",
    identifier: str = "EXERCISE-GRD-2026-001",
) -> tuple[str, tuple[int, int, int]]:
    """All the words on a social card, in order, and its background colour."""
    words: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: object
    ) -> None:
        real(self, xy, text, **kwargs)
        _, _, right, bottom = self.textbbox(xy, text, font=kwargs["font"])
        assert right <= 1200 - 40, text
        assert bottom <= 630, text
        words.append(text)

    with monkeypatch.context() as patched:
        patched.setattr(ImageDraw.ImageDraw, "text", record)
        png = render_social_image(
            identifier=identifier,
            message_type=message_type,
            parts=parts or (_part(),),
            standing=standing,
        )
    assert png[:8] == _PNG_MAGIC
    img = Image.open(io.BytesIO(png))
    assert img.size == (1200, 630)
    return " ".join(words), img.convert("RGB").getpixel((5, 5))


@pytest.mark.parametrize(
    ("message_type", "standing", "title"),
    [
        ("Cancel", "current", "CANCELLED"),
        ("Alert", "cancelled", "CANCELLED"),
        ("Alert", "replaced", "REPLACED. See the latest warning."),
        ("Update", "replaced", "REPLACED. See the latest warning."),
    ],
)
def test_card_of_a_withdrawn_warning_is_grey_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
    message_type: str,
    standing: picture.Standing,
    title: str,
) -> None:
    words, color = _card(
        monkeypatch,
        _part("Extreme", expires=datetime(2026, 12, 22, tzinfo=UTC)),
        message_type=message_type,
        standing=standing,
    )
    assert words.startswith(f"{title} ")
    assert "ALERT" not in words
    assert "Until" not in words
    assert color == picture.GREY


@pytest.mark.parametrize("swapped", [False, True])
def test_card_shows_no_area_under_a_higher_level_than_its_own(
    monkeypatch: pytest.MonkeyPatch, swapped: bool
) -> None:
    parts = [
        _part("Minor", "Carriacou", headline="Minor surf", expires=None),
        _part(
            "Extreme",
            "St. George",
            headline="Extreme flood",
            expires=datetime(2026, 12, 22, 1, 0, tzinfo=UTC),
        ),
    ]
    words, color = _card(monkeypatch, *(parts[::-1] if swapped else parts))
    assert words.startswith(
        "EXTREME ALERT Extreme flood Until 21 Dec 2026, 9:00 pm (Grenada time) "
        "St. George Also: MINOR in Carriacou "
    )
    assert "Minor surf" not in words
    assert color == picture.SEVERITY_COLORS["Extreme"]


def test_card_cuts_lower_areas_and_never_the_most_severe(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    low = [f"Invented district number {n}" for n in range(200)]
    words, _ = _card(
        monkeypatch, _part("Minor", *low), _part("Extreme", "The north coast")
    )
    assert "The north coast" in words
    assert "Other areas are at a lower level. See the full warning." in words
    assert "Invented district" not in words


def test_card_of_an_update_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    words, color = _card(monkeypatch, message_type="Update")
    assert words.startswith("UPDATED: SEVERE ALERT ")
    assert color == picture.SEVERITY_COLORS["Severe"]


def test_card_of_all_clear(monkeypatch: pytest.MonkeyPatch) -> None:
    clear = _part("Extreme", "Carriacou", all_clear=True)
    words, color = _card(monkeypatch, clear)
    assert words.startswith("ALL CLEAR ")
    assert color == picture.GREY
    words, color = _card(monkeypatch, clear, _part("Minor", "St. George"))
    assert words.startswith("MINOR ALERT ")
    assert "Also: ALL CLEAR in Carriacou" in words
    assert color == picture.SEVERITY_COLORS["Minor"]


def test_card_names_every_area(monkeypatch: pytest.MonkeyPatch) -> None:
    areas = ("St. George", "St. David", "Carriacou and Petite Martinique")
    words, _ = _card(monkeypatch, _part("Severe", *areas))
    assert "St. George; St. David; Carriacou and Petite Martinique" in words
    assert "full warning" not in words


@pytest.mark.parametrize(
    "areas",
    [
        tuple(f"Invented district number {n}" for n in range(60)),
        tuple(f"Area {n}" for n in range(500)),
        ("An invented area with a very long description " * 40,),
    ],
)
def test_card_says_where_to_find_areas_that_do_not_fit(
    monkeypatch: pytest.MonkeyPatch, areas: tuple[str, ...]
) -> None:
    words, _ = _card(monkeypatch, _part("Severe", *areas))
    assert "see the full warning" in words
    assert "..." not in words


def test_card_marks_a_cut_headline(monkeypatch: pytest.MonkeyPatch) -> None:
    long = "EXERCISE: heavy rain expected " * 100
    words, _ = _card(monkeypatch, _part(headline=long))
    assert "(see the full warning)" in words.replace("  ", " ")


def test_card_cuts_a_long_identifier(monkeypatch: pytest.MonkeyPatch) -> None:
    words, _ = _card(monkeypatch, identifier="urn:oid:" + "2.49.0.1.308" * 40)
    assert words.endswith("…")


@pytest.mark.parametrize(
    ("raw", "shown", "lost"),
    [
        ("Waves ≥ 3 m", "Waves at least 3 m", False),
        ("north\u202eeast\x00 side\n now", "northeast side now", False),
        ("Z" + "\u0301" * 30, "\u0179\u0301\u0301", False),
        ("Grand Étang – côte", "Grand Étang – côte", False),
        ("Flood \U0001f30a here", "Flood here", True),
    ],
)
def test_text_is_cleaned_before_it_is_drawn(raw: str, shown: str, lost: bool) -> None:
    assert picture.clean(raw) == (shown, lost)


def test_card_sends_the_reader_on_when_characters_are_left_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    words, _ = _card(monkeypatch, _part(headline="Invented \U0001f30a warning"))
    assert "see the full warning" in words
    assert "\U0001f30a" not in words


@pytest.mark.parametrize("letter", ["É", "é", "ñ", "–", "—", "’", "…"])
def test_picture_font_has_accented_letters_and_dashes(letter: str) -> None:
    face = picture.font(40)
    missing = bytes(face.getmask("\uffff"))
    assert bytes(face.getmask(letter)) != missing
