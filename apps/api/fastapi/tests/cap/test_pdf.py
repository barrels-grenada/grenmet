"""CAP PDF renderer tests (pure — no DB, no storage)."""

import time
from dataclasses import replace
from datetime import UTC, datetime

import pytest

from src import warning_sheets
from src.cap.images import AreaShapes, InfoBlock, warning_map
from src.cap.levels import level_parameters, matrix_place
from src.cap.pdf import render_warning_pdf
from src.cap.schemas import CapNameValue
from src.hazard_library.levels import GmsColour, GmsProduct
from src.warning_sheets import Issuer, PublishedWarning, WarningMap, WarningPart
from src.wxproducts import forecast_pdf, warning_source
from src.wxproducts.warning_pdf import _path, warning_context


@pytest.fixture(autouse=True)
def installed_sheet() -> None:
    """The app installs it while `src.database` loads; a run of this file may not."""
    warning_source.register()


def test_render_alert_pdf_returns_pdf_bytes() -> None:
    from src.cap.pdf import render_alert_pdf

    pdf = render_alert_pdf(
        identifier="GRD-2026-001",
        sent=datetime(2026, 6, 28, 12, 0, tzinfo=UTC),
        info_blocks=[
            {
                "headline": "Flash Flood Warning",
                "event": "Flash Flood",
                "severity": "Severe",
                "urgency": "Immediate",
                "certainty": "Likely",
                "description": "Heavy rainfall expected across St. George's.",
                "instruction": "Move to higher ground.",
            }
        ],
    )
    assert isinstance(pdf, bytes)
    assert pdf[:4] == b"%PDF"
    assert len(pdf) > 500


def test_render_alert_pdf_handles_unicode_and_empty_info() -> None:
    from src.cap.pdf import render_alert_pdf

    pdf = render_alert_pdf(
        identifier="GRD-2026-002",
        sent=datetime(2026, 6, 28, 12, 0, tzinfo=UTC),
        info_blocks=[{"headline": "Tempête — Grenâda", "description": "Café ☂"}],
    )
    assert pdf[:4] == b"%PDF"


def test_render_alert_pdf_escapes_markup(monkeypatch) -> None:
    import weasyprint

    from src.cap.pdf import render_alert_pdf

    captured: list[str] = []

    class CapturingHTML:
        def __init__(self, *, string: str, **_: object) -> None:
            captured.append(string)

        def write_pdf(self) -> bytes:
            return b"%PDF-captured"

    monkeypatch.setattr(weasyprint, "HTML", CapturingHTML)
    render_alert_pdf(
        identifier="GRD-<2026>",
        sent=datetime(2026, 6, 28, 12, 0, tzinfo=UTC),
        info_blocks=[
            {
                "headline": "<script>alert(1)</script>",
                "description": "Line one\nLine two & more",
                "instruction": "<b>Move</b>",
                "starts": datetime(2026, 6, 28, 12, 0, tzinfo=UTC),
                "expected_from": datetime(2026, 6, 28, 16, 0, tzinfo=UTC),
            }
        ],
    )

    html = captured[0]
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html
    assert "<script>" not in html
    assert "<b>Move</b>" not in html
    assert "GRD-&lt;2026&gt;" in html
    assert "Line one\nLine two &amp; more" in html
    assert "white-space: pre-wrap" in html
    assert "Warning valid from: 28 Jun 2026, 8:00 am." in html
    assert "Expected from: 28 Jun 2026, 12:00 pm (Grenada time)." in html


def test_cap_font_file_exists() -> None:
    from src.cap.pdf import _FONT

    assert _FONT.is_file()


START = datetime(2027, 1, 1, 19, tzinfo=UTC)
END = datetime(2027, 1, 2, 10, tzinfo=UTC)
RAIN = WarningPart(
    event="Heavy rain",
    headline="Heavy rain is likely to cause flooding.",
    description="Low roads may flood.",
    instruction="Never drive through moving water.",
    product="Warning",
    colour="orange",
    likelihood="Medium",
    impact="Significant",
    severity="Severe",
    urgency="Expected",
    certainty="Likely",
    starts=START,
    ends=END,
    areas=("St. Andrew", "St. John"),
)
SEAS = replace(
    RAIN, event="Rough seas", headline="Seas are rough.", colour="yellow", likelihood=""
)
WARNING = PublishedWarning(
    identifier="GMS-1", sent=datetime(2027, 1, 1, 18, tzinfo=UTC), parts=(RAIN,)
)


def parish(code: str) -> InfoBlock:
    geocodes = [{"value_name": "ISO3166-2:GD", "value": code}]
    area = AreaShapes("St. Andrew", geocodes=geocodes)
    return InfoBlock("Severe", "Heavy rain", END, (area,), START)


def drawn(warning: PublishedWarning) -> tuple[str, int]:
    """The words on the pages, and how many pages there are."""
    document = forecast_pdf._render_weather_sheet(warning_context(warning))
    words = [
        box.text
        for page in document.pages
        for box in page._page_box.descendants()
        if type(box).__name__ == "TextBox"
    ]
    return " ".join(" ".join(words).split()), len(document.pages)


def test_a_warning_prints_its_level_area_period_and_advice() -> None:
    text, pages = drawn(WARNING)
    assert pages == 1
    for words in (
        "ORANGE WARNING: HEAVY RAIN",
        "From 3:00 p.m., Fri 1 Jan until 6:00 a.m., Sat 2 Jan",
        "St. Andrew; St. John",
        "Low roads may flood.",
        "Never drive through moving water.",
        "Medium likelihood of significant impact",
    ):
        assert words in text


def test_every_part_has_a_page_with_its_own_level() -> None:
    text, pages = drawn(replace(WARNING, parts=(RAIN, SEAS)))
    assert pages == 2
    assert "ORANGE WARNING: HEAVY RAIN Be prepared · Part 1 of 2" in text
    assert "YELLOW WARNING: ROUGH SEAS Be aware · Part 2 of 2" in text


def test_a_cancellation_never_looks_like_a_warning() -> None:
    cancel = replace(WARNING, message="Cancel", reason="The rain moved north.")
    text, _ = drawn(cancel)
    assert "CANCELLED: HEAVY RAIN No longer in force" in text
    assert "The rain moved north." in text
    assert "ORANGE" not in text
    assert "likelihood of" not in text


@pytest.mark.parametrize("status", ["Test", "Exercise"])
def test_practice_says_so_on_every_page(status: str) -> None:
    text, _ = drawn(replace(WARNING, status=status, parts=(RAIN, SEAS)))
    assert f"{status}, not a real warning" in text
    assert text.count(f"{status.upper()}: ") == 2


def test_long_advice_loses_no_word() -> None:
    words = " ".join(f"w{number:04d}" for number in range(660))
    text, pages = drawn(
        replace(WARNING, parts=(replace(RAIN, description=words, instruction=words),))
    )
    assert pages > 1
    assert not set(words.split()) - set(text.split())


@pytest.mark.parametrize(
    "warning",
    [
        WARNING,
        replace(WARNING, message="Cancel", parts=()),
        replace(WARNING, parts=(WarningPart(event="Tsunami", headline="Tsunami"),)),
    ],
    ids=["full", "cancel without a text", "bare"],
)
def test_the_sheet_is_drawn_and_not_the_plain_page(warning, monkeypatch) -> None:
    def plain(**_: object) -> bytes:
        raise AssertionError("the plain page was used")

    monkeypatch.setattr("src.cap.pdf.render_alert_pdf", plain)
    blocks = [parish("GD-01") for _ in warning.parts]
    pdf = render_warning_pdf(warning, blocks)
    assert pdf.startswith(b"%PDF-")
    assert b"/Interpolate true" not in pdf


def test_a_fault_in_the_sheet_still_gives_a_pdf(monkeypatch) -> None:
    def broken(_: PublishedWarning) -> bytes:
        raise RuntimeError("no sheet today")

    plain: list[str] = []
    monkeypatch.setattr(warning_sheets, "_draw", broken)
    monkeypatch.setattr(
        "src.cap.pdf.render_alert_pdf",
        lambda **given: plain.append(given["title"]) or b"%PDF-plain",
    )
    assert render_warning_pdf(replace(WARNING, status="Test")) == b"%PDF-plain"
    assert plain == ["TEST: CAP Alert"]


def test_the_map_is_left_out_when_it_cannot_show_the_whole_area() -> None:
    known = warning_map(parish("GD-01"))
    assert known is not None
    assert known.areas
    assert warning_map(parish("GD-99")) is None
    assert warning_map(InfoBlock("Severe", "Flood", None, ())) is None


@pytest.mark.parametrize(
    ("colour", "certainty", "severity", "place"),
    [
        (GmsColour.ORANGE, "Likely", "Severe", ("Medium", "Severe")),
        # The square of these two is orange.
        (GmsColour.YELLOW, "Likely", "Moderate", ("", "")),
        (GmsColour.YELLOW, "Possible", "Moderate", ("Low", "Significant")),
        (None, "Likely", "Severe", ("", "")),
    ],
)
def test_the_mark_never_stands_on_another_colour(
    colour, certainty, severity, place
) -> None:
    parameters = level_parameters(GmsProduct.WARNING, colour)
    assert matrix_place(parameters, certainty, severity) == place


def test_what_was_rated_on_the_alert_counts_first() -> None:
    rated = [
        CapNameValue(value_name="GMS:likelihood", value="High"),
        CapNameValue(value_name="GMS:impact", value="Minor"),
        *level_parameters(GmsProduct.WARNING, GmsColour.YELLOW),
    ]
    assert matrix_place(rated, "Likely", "Moderate") == ("High", "Minor")


def test_the_legend_never_shows_a_tick_that_is_not_on_the_matrix() -> None:
    # Rated by hand on the source alert: this square is red, the warning orange.
    rated = replace(RAIN, likelihood="High", impact="Severe")
    warning = replace(WARNING, parts=(rated,))
    (part,) = warning_context(warning)["parts"]
    assert not any(square["marks"] for row in part["matrix"] for square in row)
    assert part["alert"]["unmarked"] == "another colour"
    text, _ = drawn(warning)
    assert "No square is marked: the alert has another colour" in text


def test_areas_drawn_in_opposite_directions_are_shaded_where_they_overlap() -> None:
    def turn(points: str) -> float:
        corners = [tuple(map(float, point.split())) for point in points.split("L")]
        pairs = zip(corners, corners[1:] + corners[:1], strict=True)
        return sum(x * v - u * y for (x, y), (u, v) in pairs)

    ring = [(-61.8, 12.0), (-61.6, 12.0), (-61.6, 12.2), (-61.8, 12.2)]
    other = [(lon + 0.1, lat) for lon, lat in reversed(ring)]
    area = WarningMap([], [ring, other], -62, 11.9, -61.3, 12.5, "")
    first, second = (
        turn(points.rstrip("Z")) for points in _path(area.areas, area).split("M")[1:]
    )
    # One direction for all: where two of them meet, the winding never cancels out.
    assert first * second > 0


def test_a_warning_of_another_service_carries_its_name_and_contacts() -> None:
    issuer = Issuer(name="Trinidad and Tobago Meteorological Service")
    part = replace(
        RAIN,
        contact="+1 868 555 0100",
        web="https://met.example.org/" + "warning/" * 25,
    )
    text, _ = drawn(replace(WARNING, issuer=issuer, parts=(part,)))
    assert "Trinidad and Tobago Meteorological Service" in text
    assert "+1 868 555 0100" in text
    assert forecast_pdf.CONTACT["Phone"] not in text
    assert forecast_pdf.CONTACT["Email"] not in text
    assert "Republished by the Grenada Meteorological Service" in text
    own, _ = drawn(WARNING)
    assert forecast_pdf.CONTACT["Phone"] in own
    assert "Republished" not in own


def test_a_long_address_stays_in_its_column() -> None:
    address = "https://weather.example.org/" + "a" * 300
    document = forecast_pdf._render_weather_sheet(
        warning_context(
            replace(
                WARNING,
                identifier="urn:oid:" + "2.49.0.1.308." * 9,
                parts=(replace(RAIN, description=address, areas=(address,)),),
            )
        )
    )
    # 8 mm of the paper stay free on the right, in CSS pixels.
    edge = (210 - 8) * 96 / 25.4
    boxes = [
        box
        for page in document.pages
        for box in page._page_box.descendants()
        if type(box).__name__ == "TextBox"
    ]
    assert max(box.position_x + box.width for box in boxes) <= edge + 1
    column = [box for box in boxes if "aaaa" in box.text]
    middle = 105 * 96 / 25.4
    assert column
    assert all(box.position_x + box.width <= middle for box in column)


@pytest.mark.parametrize(
    ("message", "word"), [("Ack", "Acknowledgement"), ("Error", "Error report")]
)
def test_traffic_between_systems_is_not_called_a_warning(message, word) -> None:
    text, _ = drawn(replace(WARNING, message=message, parts=()))
    assert word in text
    assert "New warning" not in text
    assert "WEATHER WARNING" not in text.upper()


@pytest.mark.parametrize("message", ["Ack", "Error"])
def test_traffic_with_a_text_and_a_note_warns_of_nothing(message) -> None:
    text, _ = drawn(replace(WARNING, message=message, reason="Sent twice."))
    assert "Sent twice." in text
    assert "Low roads may flood." in text
    assert "ORANGE" not in text
    assert "likelihood of" not in text
    assert "cancelled" not in text.lower()


def test_a_cancellation_with_its_own_text_lists_what_it_ended() -> None:
    ended = ("Heavy rain for St. Andrew", "Rough seas for Carriacou")
    text, _ = drawn(replace(WARNING, message="Cancel", ended=ended))
    assert all(words in text for words in ended)
    assert "What the warning said".upper() not in text.upper()


@pytest.mark.parametrize("parts", [(RAIN,), ()])
def test_the_longest_identifier_stays_above_the_edge_of_the_page(parts) -> None:
    identifier = "urn:oid:" + "2.49.0.1.308." * 19
    document = forecast_pdf._render_weather_sheet(
        warning_context(replace(WARNING, identifier=identifier, parts=parts))
    )
    (page,) = document.pages
    boxes = [b for b in page._page_box.descendants() if type(b).__name__ == "TextBox"]
    # 7 mm of the paper stay free below, in CSS pixels.
    assert max(b.position_y + b.height for b in boxes) <= (297 - 7) * 96 / 25.4
    # Nothing of it is lost: the page has it whole once.
    assert identifier in "".join(b.text for b in boxes)


def test_valid_starts_when_the_warning_takes_effect() -> None:
    """The hazard can be expected later; "Period" says when."""
    part = replace(RAIN, effective=datetime(2027, 1, 1, 12, tzinfo=UTC))
    text, _ = drawn(replace(WARNING, parts=(part,)))
    assert "8:00 a.m., Friday 1 January to 6:00 a.m., Saturday 2 January" in text
    assert "From 3:00 p.m., Fri 1 Jan until 6:00 a.m., Sat 2 Jan" in text


def test_a_very_long_area_list_is_drawn_well_inside_the_time_of_a_job() -> None:
    """The worker gives up after 300 seconds; this took about 100 (#5266)."""
    areas = tuple(f"Area{number:04d}{'x' * 990}" for number in range(5))
    started = time.monotonic()
    drawn(replace(WARNING, parts=(replace(RAIN, areas=areas),)))
    assert time.monotonic() - started < 30


def test_an_all_clear_is_not_titled_a_warning() -> None:
    text, _ = drawn(replace(WARNING, parts=(replace(RAIN, all_clear=True),)))
    assert "WEATHER ALL CLEAR" in text.upper()
    assert "WEATHER WARNING" not in text.upper()
    assert "New warning" not in text


@pytest.mark.parametrize(
    ("message", "borrowed", "title"),
    [
        ("Alert", False, "WEATHER ALL CLEAR"),
        ("Update", False, "WEATHER ALL CLEAR"),
        # Its own words are what says that it is cancelled: they announce no all clear.
        ("Cancel", False, "WEATHER WARNING CANCELLED"),
        # What was cancelled is an All Clear.
        ("Cancel", True, "WEATHER ALL CLEAR CANCELLED"),
        ("Ack", False, "ACKNOWLEDGEMENT"),
        ("Error", False, "ERROR REPORT"),
    ],
)
def test_the_title_of_an_all_clear(message: str, borrowed: bool, title: str) -> None:
    part = replace(RAIN, all_clear=True)
    warning = replace(WARNING, message=message, borrowed=borrowed, parts=(part,))
    assert warning_context(warning)["title"].upper() == title


@pytest.mark.parametrize(
    ("borrowed", "all_clear", "withdraws", "title"),
    [
        # A warning cancelled by a text marked AllClear, and by one without a text.
        (False, True, False, "Weather Warning Cancelled"),
        (True, False, False, "Weather Warning Cancelled"),
        # An All Clear withdrawn without a text, and by "Flooding continues".
        (True, True, True, "All Clear Withdrawn"),
        (False, False, True, "All Clear Withdrawn"),
    ],
)
def test_what_a_cancellation_says_of_what_it_ended(
    borrowed: bool, all_clear: bool, withdraws: bool, title: str
) -> None:
    words = "The flood danger has passed." if borrowed else "Flooding continues."
    part = replace(RAIN, all_clear=all_clear, headline=words, description=words)
    warning = replace(
        WARNING,
        message="Cancel",
        borrowed=borrowed,
        withdraws_all_clear=withdraws,
        parts=(part,),
    )
    assert warning_context(warning)["title"] == title
    text, _ = drawn(warning)
    if withdraws:
        assert "ALL CLEAR WITHDRAWN: HEAVY RAIN" in text.upper()
        assert "Check the warnings now in force" in text
        assert "No longer in force" not in text
        assert "danger has passed" not in text
        assert ("Flooding continues." in text) is not borrowed
    else:
        assert "No longer in force" in text
        assert "All Clear withdrawn" not in text


def test_mixed_cancellation() -> None:
    clear = replace(
        RAIN,
        all_clear=True,
        event="Flood",
        headline="Flood over",
        description="Danger passed",
        instruction="Go home",
        areas=("North",),
    )
    context = warning_context(
        replace(WARNING, message="Cancel", borrowed=True, parts=(RAIN, clear))
    )
    assert context["title"] == "Weather Warning Cancelled"
    assert context["subtitle"] == "All Clear withdrawn"
    assert context["running_title"] == "Warning cancelled, All Clear withdrawn"
    assert dict(context["foot_facts"])["Message"] == "Cancellation"
    assert context["valid"].startswith("Issued at")
    assert context["reason_title"] == "Reason"
    assert context["advice_title"] == "What this message says"
    rain, flood = context["parts"]
    assert rain["alert"]["card"] == "Cancelled: Heavy rain"
    assert flood["alert"]["card"] == "All Clear withdrawn: Flood"
    assert flood["alert"]["action"] == "Check the warnings now in force"
    assert all(
        words not in str(flood) for words in ("Flood over", "Danger passed", "Go home")
    )


def test_plain_page_omits_the_withdrawn_reassurance(monkeypatch) -> None:
    plain: list[str] = []
    monkeypatch.setattr(warning_sheets, "_draw", None)
    monkeypatch.setattr(
        "src.cap.pdf.render_alert_pdf",
        lambda **given: plain.append(str(given)) or b"%PDF-plain",
    )
    clear = replace(RAIN, all_clear=True, headline="Flood over", description="Safe")
    warning = replace(WARNING, message="Cancel", borrowed=True, parts=(RAIN, clear))
    assert render_warning_pdf(warning) == b"%PDF-plain"
    assert "All Clear withdrawn: Heavy rain" in plain[0]
    assert "Check the warnings now in force" in plain[0]
    assert "Flood over" not in plain[0]
    assert "Safe" not in plain[0]
