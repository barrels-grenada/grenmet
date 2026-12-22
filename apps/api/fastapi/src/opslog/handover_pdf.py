"""The shift handover as a PDF: the same content as the screen.

CPU-bound and synchronous: call it through ``run_in_threadpool``. WeasyPrint is
imported lazily so importing this module stays cheap.
"""

from datetime import datetime, timedelta
from html import escape
from pathlib import Path

from .schemas import OpsLogHandoverItem, OpsLogHandoverPublic

_FONT = (
    Path(__file__).parents[1] / "hr/signatures/fonts/NotoSans-Regular.ttf"
).as_uri()

#: Grenada keeps UTC-4 all year; the screen shows the same times.
_LOCAL_OFFSET = timedelta(hours=-4)

_STYLE = f"""
@font-face {{ font-family: Document; src: url('{_FONT}'); }}
@page {{ size: A4; margin: 16mm;
  @bottom-right {{ content: 'Page ' counter(page) ' of ' counter(pages); font: 8pt Document; }} }}
body {{ font: 10pt Document; color: #111827; line-height: 1.4; }}
h1 {{ font-size: 18pt; margin: 0 0 3mm; }}
h2 {{ font-size: 13pt; margin: 6mm 0 2mm; }}
p {{ margin: 0 0 1.5mm; overflow-wrap: anywhere; white-space: pre-wrap; }}
.meta {{ font-size: 9pt; color: #4b5563; }}
.item {{ border-top: 1px solid #bbb; padding-top: 2mm; margin-bottom: 3mm; }}
.update {{ margin-left: 6mm; }}
"""


def _when(value: datetime) -> str:
    local = value.replace(tzinfo=None) + _LOCAL_OFFSET
    return local.strftime("%d %b %Y %H:%M")


def _para(text: str, css: str = "") -> str:
    return f'<p class="{css}">{escape(text)}</p>'


def _item(item: OpsLogHandoverItem) -> str:
    facts = [_when(item.occurred_at), item.author_name or "Automatic entry"]
    facts += [f for f in (item.category, item.location) if f]
    if item.private:
        facts.append("Private")
    parts = [_para(" | ".join(facts), "meta"), _para(item.text)]
    for update in item.updates:
        parts.append(
            _para(
                f"Update {_when(update.created_at)}, "
                f"{update.author_name or 'Unknown'}: {update.text}",
                "update",
            )
        )
    if item.closed_at is not None:
        closer = item.closed_by_name or "Unknown"
        parts.append(_para(f"Closed {_when(item.closed_at)} by {closer}", "meta"))
    return f'<div class="item">{"".join(parts)}</div>'


def _section(title: str, items: list[OpsLogHandoverItem], empty: str) -> str:
    body = "".join(_item(i) for i in items) or _para(empty)
    return f"<h2>{escape(title)} ({len(items)})</h2>{body}"


def render_handover_html(handover: OpsLogHandoverPublic) -> str:
    acknowledged = (
        f"Acknowledged by {handover.acknowledged_by_name or 'Unknown'} "
        f"on {_when(handover.acknowledged_at)}"
        if handover.acknowledged_at is not None
        else "Not acknowledged yet"
    )
    meta = "".join(
        _para(line, "meta")
        for line in (
            f"Shift: {_when(handover.period_from)} to {_when(handover.period_to)}",
            f"Handed over by {handover.created_by_name or 'Unknown'} "
            f"on {_when(handover.created_at)}",
            acknowledged,
            "Times are Grenada time (UTC-4).",
        )
    )
    note = f"<h2>Note</h2>{_para(handover.note)}" if handover.note else ""
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        f"<style>{_STYLE}</style></head><body>"
        f"<h1>Shift handover: {escape(handover.log_name)}</h1>{meta}{note}"
        f"{_section('Open items', handover.open_items, 'No open items.')}"
        f"{_section('Closed in this shift', handover.closed_items, 'Nothing was closed.')}"
        "</body></html>"
    )


def render_handover_pdf(handover: OpsLogHandoverPublic) -> bytes:
    from weasyprint import HTML

    pdf = HTML(string=render_handover_html(handover)).write_pdf()
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    return pdf
