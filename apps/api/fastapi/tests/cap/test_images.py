"""CAP image renderer tests (pure Pillow — no DB, no storage, no network)."""

import io

import pytest
from PIL import Image, ImageDraw

from src.cap import images, picture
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


def _card(
    monkeypatch: pytest.MonkeyPatch,
    *,
    severities: tuple[str, ...] = ("Severe",),
    message_type: str = "Alert",
    headline: str = "EXERCISE: invented flood warning",
    areas: tuple[str, ...] = ("St. George",),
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
            identifier="EXERCISE-GRD-2026-001",
            headline=headline,
            severities=severities,
            message_type=message_type,
            area_names=areas,
        )
    assert png[:8] == _PNG_MAGIC
    img = Image.open(io.BytesIO(png))
    assert img.size == (1200, 630)
    return " ".join(words), img.convert("RGB").getpixel((5, 5))


def test_card_of_a_cancellation_is_grey_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    words, color = _card(monkeypatch, message_type="Cancel")
    assert words.startswith("CANCELLED ")
    assert "ALERT" not in words
    assert color == picture.CANCELLED_COLOR
    assert color not in picture.SEVERITY_COLORS.values()


@pytest.mark.parametrize("severities", [("Minor", "Extreme"), ("Extreme", "Minor")])
def test_card_takes_the_highest_severity(
    monkeypatch: pytest.MonkeyPatch, severities: tuple[str, ...]
) -> None:
    words, color = _card(monkeypatch, severities=severities)
    assert words.startswith("EXTREME ALERT ")
    assert color == picture.SEVERITY_COLORS["Extreme"]


def test_card_of_an_update_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    words, color = _card(monkeypatch, message_type="Update")
    assert words.startswith("UPDATED: SEVERE ALERT ")
    assert color == picture.SEVERITY_COLORS["Severe"]


def test_card_names_every_area(monkeypatch: pytest.MonkeyPatch) -> None:
    areas = ("St. George", "St. David", "Carriacou and Petite Martinique")
    words, _ = _card(monkeypatch, areas=areas)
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
    words, _ = _card(monkeypatch, areas=areas)
    assert "see the full warning" in words
    assert "..." not in words


def test_card_marks_a_cut_headline(monkeypatch: pytest.MonkeyPatch) -> None:
    words, _ = _card(monkeypatch, headline="EXERCISE: heavy rain expected " * 100)
    assert "(see the full warning)" in words.replace("  ", " ")
    assert "..." not in words


@pytest.mark.parametrize("letter", ["É", "é", "ñ", "–", "—", "’"])
def test_picture_font_has_accented_letters_and_dashes(letter: str) -> None:
    face = picture.font(40)
    missing = bytes(face.getmask("\uffff"))
    assert bytes(face.getmask(letter)) != missing


def test_card_title_and_colour_come_from_the_shared_heading() -> None:
    assert images.heading is picture.heading
