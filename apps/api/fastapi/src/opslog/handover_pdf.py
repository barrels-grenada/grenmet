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
.warn {{ border: 1px solid #111827; padding: 2mm; }}
"""


def _when(value: datetime) -> str:
    local = value.replace(tzinfo=None) + _LOCAL_OFFSET
    return local.strftime("%d %b %Y %H:%M")


def _para(text: str, css: str = "") -> str:
    return f'<p class="{css}">{escape(text)}</p>'


#: What the PDF prints of one entry or update, so long ones do not run to pages.
MAX_PRINTED_CHARS = 1500


def _cut(text: str) -> str:
    if len(text) <= MAX_PRINTED_CHARS:
        return text
    return f"{text[:MAX_PRINTED_CHARS]} [cut here; the log has the rest]"


def _item(item: OpsLogHandoverItem) -> str:
    author = "Automatic entry" if item.automatic else item.author_name or "Unknown"
    facts = [_when(item.occurred_at), author]
    facts += [f for f in (item.category, item.location) if f]
    if item.private:
        facts.append("Private")
    parts = [_para(" | ".join(facts), "meta"), _para(_cut(item.text))]
    if item.edited_since:
        parts.append(_para("Edited since this handover was made.", "meta"))
    if item.updates_omitted:
        parts.append(
            _para(f"{item.updates_omitted} earlier updates are in the log.", "meta")
        )
    for update in item.updates:
        parts.append(
            _para(
                f"Update {_when(update.created_at)}, "
                f"{update.author_name or 'Unknown'}: {_cut(update.text)}",
                "update",
            )
        )
    if item.closed_at is not None:
        closer = item.closed_by_name or "Unknown"
        parts.append(_para(f"Closed {_when(item.closed_at)} by {closer}", "meta"))
    return f'<div class="item">{"".join(parts)}</div>'


def _section(
    title: str,
    items: list[OpsLogHandoverItem],
    total: int,
    omitted: int,
    empty: str,
) -> str:
    cut = (
        _para(f"Too many to list: {omitted} more are in the log, not here.", "warn")
        if omitted
        else ""
    )
    body = "".join(_item(i) for i in items) or _para(empty)
    return f"<h2>{escape(title)} ({total})</h2>{cut}{body}"


def _warnings(handover: OpsLogHandoverPublic) -> list[str]:
    lines = []
    previous = handover.previous_period_to
    if previous is not None:
        gap = handover.period_from - previous
        if gap > timedelta(minutes=1):
            lines.append(
                f"Gap: the shift before ended {_when(previous)}; nothing covers "
                "the time between."
            )
        elif -gap > timedelta(minutes=1):
            lines.append(f"Overlap: the shift before ended {_when(previous)}.")
    missed = handover.acknowledger_missed_private
    if missed:
        lines.append(
            f"The person who acknowledged did not see {missed} private item(s)."
        )
    elif handover.created_by_me and not handover.acknowledged_at:
        private = handover.private_item_count
        if private:
            lines.append(
                f"{private} private item(s) won't be shown to people without "
                "access. Tell them in person."
            )
    return lines


def render_handover_html(handover: OpsLogHandoverPublic) -> str:
    withdrawn = (
        f"WITHDRAWN on {_when(handover.withdrawn_at)}"
        if handover.withdrawn_at is not None
        else None
    )
    acknowledged = withdrawn or (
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
    note = "".join(_para(w, "warn") for w in _warnings(handover)) + note
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        f"<style>{_STYLE}</style></head><body>"
        f"<h1>Shift handover: {escape(handover.log_name)}</h1>{meta}{note}"
        + _section(
            "Open items",
            handover.open_items,
            handover.open_count,
            handover.open_omitted,
            "No open items.",
        )
        + _section(
            "Closed in this shift",
            handover.closed_items,
            handover.closed_count,
            handover.closed_omitted,
            "Nothing was closed.",
        )
        + "</body></html>"
    )


def render_handover_pdf(handover: OpsLogHandoverPublic) -> bytes:
    from weasyprint import HTML

    pdf = HTML(string=render_handover_html(handover)).write_pdf()
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    return pdf
