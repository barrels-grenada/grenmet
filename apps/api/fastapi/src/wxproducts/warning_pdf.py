"""The PDF of a CAP warning in the look of the weather sheets (owner, 30 Dec 2026).

One page for each part of the warning; long advice runs on. `cap` hands over plain data
through `src/warning_sheets.py` and keeps a plain PDF for when this drawing fails.
"""

import math
import textwrap
from datetime import datetime
from typing import Any

from src import warning_sheets
from src.sheet_format import moment, period_end
from src.utils.timezones import GRENADA
from src.warning_sheets import PublishedWarning, Ring, WarningMap, WarningPart

from . import forecast_pdf, weather_sheet

# Characters of advice that still fit beside the map and the matrix.
LONG_ADVICE = 900
MAP_WIDTH, MAP_HEIGHT = 91.4, 66.0
LEVELS = {"green", "yellow", "orange", "red"}
# The symbol of a hazard, by a word of its name; the first that fits.
SYMBOLS = (
    (("cyclone", "hurricane", "tropical storm", "tornado"), "tornado"),
    (("thunder", "lightning"), "cloud-lightning"),
    (("landslide", "rockfall", "mudslide"), "triangle-alert"),
    (("sea", "surf", "swell", "wave", "marine", "craft", "coast", "tsunami"), "waves"),
    (("flood",), "droplets"),
    (("rain", "shower"), "cloud-rain"),
    (("wind", "gale"), "wind"),
    (("heat",), "thermometer-sun"),
    (("dust", "haze", "smoke", "ash"), "haze"),
)
# Characters of an identifier that fit in its place in the foot, and in the one line of
# the bar below it.
IDENTIFIER_ROOM, BAR_ROOM = 60, 48
# Messages between systems, which warn of nothing.
TRAFFIC = {"Ack": "Acknowledgement", "Error": "Error report"}
PRACTICE = {
    "Test": "Test, not a real warning",
    "Exercise": "Exercise, not a real warning",
}


def _symbol(event: str) -> str:
    text = event.lower()
    if "heat" in text:
        return "thermometer-sun"
    return next(
        (name for words, name in SYMBOLS if any(word in text for word in words)),
        "triangle-alert",
    )


def _local(value: datetime | None) -> datetime | None:
    return value.astimezone(GRENADA) if value else None


def _period(part: WarningPart) -> str:
    starts, ends = _local(part.starts), _local(part.ends)
    until = f"until {period_end(ends)}" if ends else "until further notice"
    if starts is None:
        return until[:1].upper() + until[1:]
    return f"From {period_end(starts, starting=True)} {until}"


def _one_way(ring: Ring) -> Ring:
    """The ring counterclockwise. Two rings that turn in opposite directions would
    cancel each other out where they overlap, and leave a hole in the shaded area."""
    following = ring[1:] + ring[:1]
    turn = sum(x * v - u * y for (x, y), (u, v) in zip(ring, following, strict=True))
    return ring if turn >= 0 else ring[::-1]


def _path(rings: list[Ring], area: WarningMap) -> str:
    # Degrees of longitude are shorter than those of latitude here.
    narrow = math.cos(math.radians((area.south + area.north) / 2))
    wide, high = (area.east - area.west) * narrow, area.north - area.south
    scale = min(MAP_WIDTH / wide, MAP_HEIGHT / high)
    left, top = (MAP_WIDTH - wide * scale) / 2, (MAP_HEIGHT - high * scale) / 2
    return "".join(
        "M"
        + "L".join(
            f"{left + (lon - area.west) * narrow * scale:.2f} "
            f"{top + (area.north - lat) * scale:.2f}"
            for lon, lat in _one_way(ring)
        )
        + "Z"
        for ring in rings
    )


def _map(part: WarningPart, colour: str) -> dict[str, Any] | None:
    area = part.map
    if area is None:
        return None
    shades = forecast_pdf.PALETTE
    fill = shades[forecast_pdf.WARNING_TOKENS[forecast_pdf.tone_for(colour)][0]]
    body = (
        f'<path d="{_path(area.land, area)}" fill="#ffffff" stroke="{shades["text-secondary"]}" stroke-width=".25"/>'
        f'<path d="{_path(area.areas, area)}" fill="{fill}" fill-opacity=".8" fill-rule="nonzero" '
        f'stroke="{shades["navy"]}" stroke-width=".6" stroke-linejoin="round"/>'
        f'<path d="{_path(area.land, area)}" fill="none" stroke="{shades["text-secondary"]}" stroke-width=".25"/>'
    )
    alt = f"Map of the area of the warning: {', '.join(part.areas) or 'not named'}"
    return {
        "image": weather_sheet.svg_image(MAP_WIDTH, MAP_HEIGHT, body, alt),
        "credit": area.credit,
        "beyond": area.beyond,
    }


def _short(identifier: str, room: int = IDENTIFIER_ROOM) -> str:
    """An identifier for the foot. The end tells messages of one sender apart."""
    if len(identifier) <= room:
        return identifier
    return f"{identifier[: room - 25]}…{identifier[-24:]}"


def _whole_reference(warning: PublishedWarning) -> str:
    """The identifier, only when the foot has no room for all of it."""
    whole = warning.identifier
    return "" if _short(whole) == whole else whole


def _advice_title(warning: PublishedWarning) -> str:
    if warning.message in TRAFFIC or warning.ended or warning.withdrawal:
        return "What this message says"
    if warning.message == "Cancel":
        return "What the warning said"
    return "Impacts and advice"


def _part(warning: PublishedWarning, part: WarningPart) -> dict[str, Any]:
    cancelled = warning.message == "Cancel"
    level = part.colour if part.colour in LEVELS else ""
    traffic = TRAFFIC.get(warning.message)
    plain = cancelled or part.all_clear or traffic is not None
    item: dict[str, Any] = {
        "number": 1,
        "title": part.event,
        "product": part.product,
        "colour": level,
        "likelihood": part.likelihood,
        "impact": part.impact,
    }
    weather_sheet.name_alerts([item])
    if warning.withdrawn(part):
        item |= {
            "card": warning_sheets.withdrawn_headline(part.event),
            "action": warning_sheets.CHECK,
        }
    elif warning.mixed and not warning.borrowed:
        item |= {"card": part.event, "action": warning_sheets.CHECK}
    elif cancelled:
        item |= {"card": f"Cancelled: {part.event}", "action": "No longer in force"}
    elif traffic:
        item |= {"card": f"{traffic}: {part.event}", "action": "Not a warning"}
    elif part.all_clear:
        item |= {"card": f"All clear: {part.event}", "action": ""}
    if warning.status in PRACTICE:
        # A page can be passed on without the first one, which says so at the top.
        item["card"] = f"{warning.status}: {item['card']}"
    if plain:
        item |= {"colour": "", "likelihood": "", "impact": ""}
    issuer = warning.issuer
    facts = [
        ("Issued by", issuer.name if issuer else ""),
        ("Where", "; ".join(part.areas) or "Not given"),
        ("Period", _period(part)),
        ("Severity", "" if plain else part.severity),
        ("Urgency", "" if plain else part.urgency),
        ("Certainty", "" if plain else part.certainty),
        ("Contact", part.contact),
        ("Website", part.web),
        ("Reference", _whole_reference(warning)),
    ]
    if expected := _local(part.expected_from):
        facts.insert(3, ("Expected from", period_end(expected, starting=True)))
    headline = part.headline.strip()
    description = part.description.strip()
    instruction = part.instruction.strip()
    if warning.borrowed and part.all_clear:
        # The All Clear's own words say that the danger has passed.
        headline, description, instruction = "The All Clear is withdrawn.", "", ""
    text = headline + description + instruction
    return {
        "alert": item,
        "symbol": _symbol(part.event),
        "headline": "" if headline == description else headline,
        "description": description,
        "instruction": instruction,
        "facts": [(label, value) for label, value in facts if value],
        "long": len(text) > LONG_ADVICE,
        "map": _map(part, item["colour"]),
        "matrix": None if plain else forecast_pdf._matrix([item]),
        "language": part.language,
    }


def _all_clear(warning: PublishedWarning) -> bool:
    return bool(warning.parts) and all(part.all_clear for part in warning.parts)


def _title(warning: PublishedWarning) -> str:
    if warning.message in TRAFFIC:
        return TRAFFIC[warning.message]
    # " Cancelled" is added to this, and only a borrowed All Clear was cancelled.
    own_cancel = warning.message == "Cancel" and not warning.borrowed
    if _all_clear(warning) and not own_cancel:
        return "Weather All Clear"
    products = {part.product for part in warning.parts if not part.all_clear}
    word = products.pop() if len(products) == 1 else "Warning"
    word = word if word in ("Outlook", "Watch", "Warning", "Advisory") else "Warning"
    # Not weather, and nobody should read them as weather.
    events = " ".join(part.event for part in warning.parts).lower()
    ground = any(name in events for name in ("tsunami", "earthquake", "volcan"))
    return f"{'Hazard' if ground else 'Weather'} {word}"


def _valid(warning: PublishedWarning) -> str:
    """From when the first part takes effect until the last one ends."""
    if not warning.parts:
        return "—"
    starts = [_local(p.effective or warning.sent) for p in warning.parts]
    ends = [_local(p.ends) for p in warning.parts]
    first = min(s for s in starts if s)
    last = None if None in ends else max(e for e in ends if e)
    if last is None:
        return f"From {period_end(first, starting=True)} until further notice"
    return weather_sheet.valid_line(
        {
            "validFrom": first.replace(tzinfo=None).isoformat(),
            "validTo": last.replace(tzinfo=None).isoformat(),
        }
    )


def warning_context(warning: PublishedWarning) -> dict[str, Any]:
    sent = warning.sent.astimezone(GRENADA)
    cancelled = warning.message == "Cancel"
    issued = weather_sheet.issued_line(
        {"issuedAt": sent.replace(tzinfo=None).isoformat()}
    )
    message = {"Update": "Update of an earlier warning", "Cancel": "Cancellation"}
    contact = forecast_pdf.CONTACT
    issuer = warning.issuer
    if warning.withdraws_all_clear and not warning.mixed:
        message["Cancel"] = warning_sheets.WITHDRAWN
    ended_how = "Withdrawn" if warning.withdraws_all_clear else "Cancelled"
    if warning.mixed:
        ended_how = "Issued"
    # Questions about a warning of another service go to that service.
    reach = (
        ()
        if issuer
        else (
            ("Telephone", contact["Phone"]),
            ("Email", contact["Email"]),
            ("Website", contact["Website"]),
        )
    )
    count = max(len(warning.parts), 1)
    return {
        "page": "warning.html.j2",
        "plans": [weather_sheet.Plan(0, count)],
        "title": warning_sheets.WITHDRAWN.title()
        if warning.withdraws_all_clear and not warning.mixed
        else _title(warning) + (" Cancelled" if cancelled else ""),
        # Both in one title would run into the name of the service.
        "subtitle": warning_sheets.WITHDRAWN
        if warning.mixed
        else "Update"
        if warning.message == "Update"
        else "",
        "running_title": warning_sheets.MIXED if warning.mixed else "",
        "issued": issued,
        "valid": f"{ended_how} at {moment(sent)}" if cancelled else _valid(warning),
        "status": PRACTICE.get(
            warning.status, "" if warning.status == "Actual" else warning.status
        ),
        "revision": _short(warning.identifier, BAR_ROOM),
        "advisories": [],
        "days": [],
        "row_height": 10.5,
        "parts": [_part(warning, part) for part in warning.parts],
        "reason": warning.reason.strip(),
        "ended_title": "What changed" if warning.withdrawal else "What was cancelled",
        "reason_title": "Reason"
        if warning.mixed
        else f"Why it was {ended_how.lower()}"
        if cancelled
        else "Note",
        "ended": warning.ended,
        "advice_title": _advice_title(warning),
        "whole_reference": _whole_reference(warning),
        "foot_facts": [
            ("Reference", _short(warning.identifier)),
            (
                "Message",
                (message | TRAFFIC).get(
                    warning.message,
                    "All clear" if _all_clear(warning) else "New warning",
                ),
            ),
            ("Next update", "As required"),
            *reach,
        ],
        # The band has room for about this much of a name; "Details" has all of it.
        "issuer": textwrap.shorten(issuer.name, 90, placeholder="…") if issuer else "",
        "contact": contact,
    }


def draw(warning: PublishedWarning) -> bytes:
    document = forecast_pdf._render_weather_sheet(warning_context(warning))
    return forecast_pdf.archival_pdf(document)
