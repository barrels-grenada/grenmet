"""The PDF of a published warning, in the GMS sheet frame (WeasyPrint).

Frame, fonts and matrix drawing come from the kernel (``src/utils/sheet_frame``).
The colour is only the declared ``awareness_level``: with none, the band is
neutral. Anything that is not an Actual warning says so in large words, and a
Cancel or All Clear never carries a level band. Text is escaped and never cut.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape

from src.hazard_library.levels import parse_awareness
from src.sheet_format import moment
from src.utils import sheet_frame as frame
from src.utils.datetime import utc_now
from src.utils.risk_matrix import IMPACT_FROM_SEVERITY, LIKELIHOOD_FROM_CERTAINTY
from src.utils.timezones import GRENADA

TEMPLATES = Path(__file__).parent / "templates"

# Said at the top of every page of anything that is not an Actual warning.
PRACTICE = {
    "Exercise": "EXERCISE: NOT A REAL WARNING",
    "Test": "TEST MESSAGE: NOT A REAL WARNING",
    "Draft": "DRAFT: NOT A WARNING",
    "System": "SYSTEM MESSAGE: NOT A WARNING",
}
SAY = {"yellow": "Be aware", "orange": "Be prepared", "red": "Take action"}
NAMES = {"green": "Green", "yellow": "Yellow", "orange": "Amber", "red": "Red"}


@cache
def _environment() -> Environment:
    env = Environment(
        loader=FileSystemLoader([TEMPLATES, frame.TEMPLATES]),
        autoescape=select_autoescape(["html", "j2"]),
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.globals["icon"] = frame.icon
    env.globals["tone_for"] = frame.tone_for
    return env


def _local(value: datetime) -> datetime:
    """Grenada time; a stored time without a zone is UTC."""
    aware = value if value.tzinfo else value.replace(tzinfo=UTC)
    return aware.astimezone(GRENADA)


def _period(start: datetime | None, end: datetime | None) -> str:
    until = moment(_local(end)) if end else "further notice"
    if start:
        return f"From {moment(_local(start))} until {until}"
    return f"Until {until}"


def _part(
    block: dict[str, Any], *, sent: datetime, now: datetime, cancelled: bool
) -> dict[str, Any]:
    all_clear = "AllClear" in (block.get("response_types") or ())
    parameters: dict[str, str] = {}
    for parameter in block.get("parameters") or ():
        parameters.setdefault(
            str(parameter.get("value_name")), str(parameter.get("value"))
        )
    declared = parse_awareness(parameters.get("awareness_level", ""))
    colour = "" if cancelled or all_clear or not declared else declared.value
    event = str(block.get("event") or "Alert")
    product = parameters.get("GMS:product", "")
    name = event if product.lower() in event.lower() else f"{event} {product.lower()}"
    if all_clear:
        title = f"All clear: {event}"
    elif cancelled:
        title = f"Cancelled: {name}"
    elif colour:
        title = f"{NAMES[colour]}: {name}"
    else:
        title = name
    start = block.get("onset") or block.get("effective")
    end = block.get("expires")
    ended = ""
    if not (cancelled or all_clear) and end and _local(end) <= _local(now):
        ended = "This part has ended."
    likelihood = LIKELIHOOD_FROM_CERTAINTY.get(str(block.get("certainty")), "")
    impact = IMPACT_FROM_SEVERITY.get(str(block.get("severity")), "")
    rated = not (cancelled or all_clear) and bool(likelihood and impact)
    return {
        "colour": colour,
        "title": title,
        "say": SAY.get(colour, ""),
        "over": all_clear,
        "ended": ended,
        "period_label": "Was for" if cancelled or all_clear else "Warning period",
        "period": _period(start, end) if start or end or not cancelled else "",
        "starts_later": bool(
            start and not (cancelled or all_clear) and _local(start) > _local(sent)
        ),
        "areas": ", ".join(block.get("areas") or ()),
        "headline": block.get("headline") or "",
        "likelihood": likelihood,
        "impact": impact,
        "matrix": frame.matrix_cells([{"likelihood": likelihood, "impact": impact}])
        if rated
        else None,
        "meta": " · ".join(
            f"{label}: {block[key]}"
            for label, key in (
                ("Severity", "severity"),
                ("Urgency", "urgency"),
                ("Certainty", "certainty"),
            )
            if block.get(key)
        ),
        "expect_label": "Message" if cancelled or all_clear else "What to expect",
        "description": block.get("description") or "",
        "instruction": block.get("instruction") or "",
        "contact": block.get("contact") or "",
        "sender_name": block.get("sender_name") or "",
    }


def render_alert_pdf(
    *,
    identifier: str,
    sent: datetime,
    status: str,
    msg_type: str,
    info_blocks: list[dict[str, Any]],
    references: Sequence[tuple[str, datetime]] = (),
    reason: str | None = None,
    now: datetime | None = None,
) -> bytes:
    """Render one published message.

    ``info_blocks`` items use the ``CapInfo`` field names, with ``areas`` as the
    area descriptions. ``references`` are the ``(identifier, sent)`` of the
    messages an Update or Cancel names; ``reason`` is why it was cancelled.
    """
    cancelled = msg_type == "Cancel"
    # An unknown status is never taken for a real warning.
    practice = "" if status == "Actual" else PRACTICE.get(status, PRACTICE["Draft"])
    parts = [
        _part(block, sent=sent, now=now or utc_now(), cancelled=cancelled)
        for block in info_blocks
    ]
    over = ""
    if cancelled:
        over = "Cancelled: this warning is over"
    elif parts and all(part["over"] for part in parts):
        over = "All clear: this warning is over"
    single = parts[0] if len(parts) == 1 else None
    title = {"Cancel": "Warning cancelled", "Update": "Warning update"}.get(
        msg_type, "Weather warning"
    )
    if over and not cancelled:
        title = "All clear"
    if msg_type in ("Ack", "Error"):
        title = "Service message"
    period = single["period"] if single else ""
    if single and single["starts_later"]:
        period += " · Starts later"
    context = {
        "title": title,
        "subtitle": "",
        "issued": f"{moment(_local(sent))} {_local(sent).year}",
        "reference": identifier,
        "practice": practice,
        "over": over,
        "reason": reason if cancelled else "",
        "replaces_label": "Cancels" if cancelled else "Replaces",
        "replaces": [f"{name}, sent {moment(_local(at))}" for name, at in references]
        if msg_type in ("Update", "Cancel")
        else [],
        # One block has its period in the facts line; several keep their own.
        "period_label": single["period_label"] if single else "",
        "period": period,
        "parts": [
            part | {"period": "" if single else part["period"]} for part in parts
        ],
        "sender_name": next((p["sender_name"] for p in parts if p["sender_name"]), ""),
        "product_code": "GMS-CAP",
        "contact": frame.CONTACT,
    }
    page = _environment().get_template("warning.html.j2")
    document = frame.fit(lambda density: page.render(**context, density=density))
    pdf = document.write_pdf()
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    return pdf
