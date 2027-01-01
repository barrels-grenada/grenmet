"""The PDF of a published CAP message.

``render_warning_pdf`` asks for the sheet in the look of the weather PDFs
(``src/warning_sheets.py``) and falls back to the plain page of ``render_alert_pdf``, so
a fault in the drawing never leaves a warning without its PDF.

Every PDF in the API goes through WeasyPrint (see ``src/hr/signatures`` for the
shared font). WeasyPrint is imported lazily so importing this module stays cheap.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import asdict, replace
from datetime import datetime
from html import escape
from pathlib import Path
from typing import Any

from src import warning_sheets
from src.cap.images import InfoBlock, warning_map
from src.cap.picture import when
from src.warning_sheets import PublishedWarning

logger = logging.getLogger(__name__)

_FONT = (
    Path(__file__).parents[1] / "hr" / "signatures" / "fonts" / "NotoSans-Regular.ttf"
)

_STYLE = f"""
@font-face {{ font-family: Document; src: url('{_FONT.as_uri()}'); }}
@page {{ size: A4; margin: 16mm; }}
body {{ font-family: Document, sans-serif; font-size: 10pt; line-height: 1.4; color: #111827; }}
h1 {{ font-size: 18pt; margin: 0 0 3mm; }}
h2 {{ font-size: 13pt; margin: 6mm 0 1mm; }}
p {{ margin: 0 0 1.5mm; overflow-wrap: anywhere; white-space: pre-wrap; }}
.meta {{ font-size: 9pt; color: #4b5563; }}
.instruction {{ font-style: italic; }}
"""


def render_warning_pdf(
    warning: PublishedWarning, blocks: Sequence[InfoBlock] = ()
) -> bytes:
    """The sheet with a map for each part, or the plain page when it cannot be drawn.

    ``blocks`` are the areas of the parts, in the same order.
    """
    try:
        maps = [warning_map(block) for block in blocks]
        parts = tuple(
            replace(part, map=area)
            for part, area in zip(
                warning.parts, maps or [None] * len(warning.parts), strict=True
            )
        )
        sheet = warning_sheets.draw(replace(warning, parts=parts))
        if sheet is not None:
            return sheet
    except Exception as exc:
        logger.exception(
            "Warning sheet failed; writing the plain PDF",
            extra={"error_type": type(exc).__name__},
        )
    title = "CAP Cancellation" if warning.message == "Cancel" else "CAP Alert"
    title = warning.withdrawal or title
    if warning.status != "Actual":
        title = f"{warning.status.upper()}: {title}"
    return render_alert_pdf(
        identifier=warning.identifier,
        sent=warning.sent,
        info_blocks=[
            {
                "headline": warning_sheets.withdrawn_headline(part.event),
                "description": warning_sheets.CHECK,
            }
            if warning.borrowed and part.all_clear
            else {**asdict(part), "headline": f"Cancelled: {part.event}"}
            if warning.borrowed and warning.mixed
            else asdict(part)
            for part in warning.parts
        ],
        title=title,
        reason=warning.reason,
    )


def render_alert_pdf(
    *,
    identifier: str,
    sent: datetime,
    info_blocks: list[dict[str, Any]],
    title: str = "CAP Alert",
    reason: str = "",
) -> bytes:
    """Render an alert summary PDF. ``info_blocks`` items use keys:
    headline, event, severity, urgency, certainty, description, instruction."""
    from weasyprint import HTML

    sections: list[str] = []
    for block in info_blocks:
        headline = block.get("headline") or block.get("event") or "Alert"
        parts = [f"<h2>{escape(str(headline))}</h2>"]
        meta = " | ".join(
            f"{label}: {block[key]}"
            for label, key in (
                ("Severity", "severity"),
                ("Urgency", "urgency"),
                ("Certainty", "certainty"),
            )
            if block.get(key)
        )
        if meta:
            parts.append(f'<p class="meta">{escape(meta)}</p>')
        if (expected := block.get("expected_from")) and (start := block.get("starts")):
            parts.append(
                f'<p class="meta">Warning valid from: {when(start)}. '
                f"Expected from: {when(expected)} (Grenada time).</p>"
            )
        if block.get("description"):
            parts.append(f"<p>{escape(str(block['description']))}</p>")
        if block.get("instruction"):
            parts.append(
                f'<p class="instruction">Instruction: {escape(str(block["instruction"]))}</p>'
            )
        sections.append("".join(parts))

    html = (
        '<!doctype html><html><head><meta charset="utf-8">'
        f"<style>{_STYLE}</style></head><body>"
        f"<h1>{escape(title)}</h1>"
        f'<p class="meta">Identifier: {escape(identifier)}</p>'
        f'<p class="meta">Sent: {escape(sent.isoformat())}</p>'
        f"{f'<p>Reason: {escape(reason)}</p>' if reason else ''}"
        f"{''.join(sections)}</body></html>"
    )
    pdf = HTML(string=html).write_pdf()
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    return pdf
