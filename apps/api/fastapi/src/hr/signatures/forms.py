"""The one frame for every GAA form: preview, signed copy and blank for printing.

Callers pass plain HTML built with these helpers. Every value goes through
``text``/``day``/``moment``, which escape it. ``render`` keeps a form on one A4
page by stepping the text down to 7.5pt; what still does not fit runs on to the
next page. Nothing is cut or hidden.
"""

import base64
from collections.abc import Iterable, Sequence
from datetime import UTC, date, datetime
from html import escape
from pathlib import Path

from src.utils.timezones import GRENADA

_ASSETS = Path(__file__).parent / "assets"
_FONTS = Path(__file__).parent / "fonts"
# (answer size in pt, spacing factor), roomiest first. Labels stay at 7.5pt.
_SIZES = ((9.8, 1.0), (9.0, 0.7), (8.2, 0.45), (7.5, 0.25))

Cell = tuple[str, str, int]
"""A grid field: label (plain text), content (escaped HTML), columns of six."""
SignatureRow = tuple[str, str, str, str]
"""Role (plain), name, signature or decision, date (all three escaped HTML)."""


NOT_HERE = "Not on this copy"
"""Printed where this copy holds no decision."""
_LATER = "Decisions made after this was sent in are kept in Barrels HR."
_LATER_HERE = "<!--later-decisions-->"
WRITE_HERE = '<span class="write-line"></span>'


def plain(code: object) -> str:
    """A stored code in plain words: ON_TIME reads "On time"."""
    return text(code).replace("_", " ").capitalize()


def text(value: object) -> str:
    return "" if value is None or value == "" else escape(str(value))


def _local(value: object) -> datetime | None:
    try:
        parsed = (
            value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
        )
    except ValueError:
        return None
    # Stored timestamps without a zone are UTC.
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)).astimezone(GRENADA)


def day(value: object) -> str:
    """ "1 February 2027"; a timestamp counts on its Grenada day."""
    if value is None or value == "":
        return ""
    parsed: date | None
    if isinstance(value, datetime) or (isinstance(value, str) and "T" in value):
        parsed = _local(value)
    else:
        try:
            parsed = date.fromisoformat(str(value))
        except ValueError:
            parsed = None
    return f"{parsed.day} {parsed:%B %Y}" if parsed else text(value)


def moment(value: object) -> str:
    """ "1 February 2027, 14:05" in Grenada time."""
    if value is None or value == "":
        return ""
    parsed = _local(value)
    return f"{day(parsed)}, {parsed:%H:%M}" if parsed else text(value)


def ticks(options: Iterable[tuple[str, bool]]) -> str:
    return "".join(
        f'<span class="ck"><span class="bx">{"X" if checked else ""}</span> {escape(label)}</span> '
        for label, checked in options
    )


def yes_no(value: object) -> str:
    return ticks((("Yes", value is True), ("No", value is False)))


def fields(*cells: Cell) -> str:
    """A bordered grid. A table, so that a long answer can run on to page two."""
    rows: list[str] = []
    row, used = "", 0
    for label, content, span in cells:
        if used + span > 6:
            rows.append(row)
            row, used = "", 0
        row += (
            f'<td colspan="{span}"><span class="label">{escape(label)}</span>'
            f'<div class="answer">{content}</div></td>'
        )
        used += span
    rows.append(row)
    columns = "<col>" * 6
    return (
        f'<table class="grid"><colgroup>{columns}</colgroup>'
        + "".join(f"<tr>{row}</tr>" for row in rows)
        + "</table>"
    )


def table(
    headings: Sequence[str],
    rows: Sequence[Sequence[str]],
    *,
    widths: Sequence[int] = (),
    blank_rows: int = 0,
) -> str:
    """A ruled table whose headings repeat on every page. Cells are escaped HTML."""
    columns = "".join(f'<col style="width: {width}%">' for width in widths)
    head = "".join(f"<th>{escape(heading)}</th>" for heading in headings)
    body = "".join(
        "<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>" for row in rows
    )
    body += ('<tr class="write">' + "<td></td>" * len(headings) + "</tr>") * blank_rows
    return (
        f'<table class="data"><colgroup>{columns}</colgroup>'
        f"<thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"
    )


def signed_row(
    role: str,
    name: object,
    image: bytes | None,
    signed_at: object,
    *,
    blank: bool,
) -> SignatureRow:
    """The row of the person who signs on submission."""
    if blank:
        return (role, "", "", "")
    if not image:
        return (role, text(name), "Draft, not signed", "")
    mark = (
        f'<img class="signature" alt="{escape(role)} signature" '
        f'src="data:image/png;base64,{base64.b64encode(image).decode()}">'
        "<br>Signed in Barrels HR"
    )
    return (role, text(name), mark, moment(signed_at))


def other_row(
    role: str, name: object = "", *, blank: bool, decision: str = "", when: object = ""
) -> SignatureRow:
    """Somebody who has not signed this copy. Only a stored decision is shown."""
    if blank:
        return (role, "", "", "")
    return (role, text(name), decision or NOT_HERE, day(when))


def signatures(*rows: SignatureRow) -> str:
    later = _LATER_HERE if any(row[2] == NOT_HERE for row in rows) else ""
    ruled = table(
        ("Role", "Name", "Signature or decision", "Date (Grenada)"),
        [(escape(role), name, mark, when) for role, name, mark, when in rows],
        widths=(28, 24, 28, 20),
    ).replace('class="data"', 'class="data sign"')
    return ruled + later


def note(statement: str) -> str:
    return f'<p class="note">{escape(statement)}</p>'


def _style(size: float, space: float, landscape: bool, footer: tuple[str, str]) -> str:
    page = "A4 landscape" if landscape else "A4"
    box = "font: 7.5pt Document; color: #4b5563; vertical-align: top; padding-top: 2mm; border-top: 0.25mm solid #9ca3af"
    regular, semibold, bold = (
        (_FONTS / f"NotoSans-{name}.ttf").as_uri()
        for name in ("Regular", "SemiBold", "Bold")
    )
    return f"""
    @font-face {{ font-family: Document; src: url('{regular}'); }}
    @font-face {{ font-family: Document; font-weight: 600; src: url('{semibold}'); }}
    @font-face {{ font-family: Document; font-weight: 700; src: url('{bold}'); }}
    @page {{ size: {page}; margin: 9mm 14mm 14mm;
        @bottom-left {{ content: '{footer[0]}'; width: 30%; {box} }}
        @bottom-center {{ content: '{footer[1]}'; width: 40%; text-align: center; {box} }}
        @bottom-right {{ content: 'Page ' counter(page) ' of ' counter(pages); width: 30%; text-align: right; {box} }} }}
    body {{ font-family: Document; font-size: {size}pt; line-height: 1.25; color: #111827; margin: 0; overflow-wrap: anywhere; }}
    p {{ margin: {1.5 * space}mm 0 0; }}
    header {{ border-bottom: 0.7mm solid #1b2a4a; text-align: center; font-size: 7.5pt; color: #374151; }}
    header table {{ width: 100%; border-collapse: collapse; }} header td {{ padding: 0 0 {2 * space}mm; }}
    header td.logo {{ width: 22mm; }} header img {{ width: 20mm; height: {13 + 5 * space}mm; object-fit: contain; }}
    header strong {{ display: block; font-size: 11pt; color: #1b2a4a; }}
    h1 {{ font-size: {10.5 + 3 * space}pt; color: #1b2a4a; margin: {space}mm 0 0; }}
    .meta {{ font-size: 7.5pt; color: #374151; }} .meta span {{ margin-right: 8mm; }}
    .write-line {{ display: inline-block; width: 45mm; height: 4mm; border-bottom: 0.25mm solid #111827; }}
    .draft {{ font-size: 11pt; font-weight: 700; text-align: center; border: 0.5mm solid #111827; }}
    h2 {{ break-after: avoid; font-size: 8.5pt; color: #fff; background: #1b2a4a; padding: {0.4 + 0.6 * space}mm 2.4mm; margin: {0.5 + 4 * space}mm 0 0; }}
    table {{ border-collapse: collapse; width: 100%; table-layout: fixed; }}
    .grid td, .data td, .data th {{ border: 0.25mm solid #9ca3af; text-align: left; vertical-align: top; padding: {0.4 + 0.8 * space}mm 2mm; }}
    .grid col {{ width: 16.66%; }} .grid td {{ height: {6 + 5 * space}mm; }}
    .label, th {{ display: block; font-size: 7.5pt; font-weight: 400; color: #4b5563; }}
    th {{ display: table-cell; background: #f3f4f6; }}
    thead {{ display: table-header-group; }} .data tr {{ break-inside: avoid; }}
    .answer {{ font-weight: 600; white-space: pre-wrap; }}
    .sign td {{ height: {4 + 4 * space}mm; }} .sign td:first-child {{ font-weight: 600; }}
    .write td {{ height: 7mm; }}
    .ck {{ display: inline-block; margin-right: 6mm; font-weight: 400; }}
    .bx {{ display: inline-block; width: 3.2mm; height: 3.2mm; border: 0.3mm solid #1b2a4a; font-size: 7.5pt; font-weight: 700; line-height: 3.2mm; text-align: center; vertical-align: middle; }}
    .signature {{ max-width: 32mm; max-height: {6 + 3 * space}mm; vertical-align: middle; }}
    .note {{ font-size: 7.5pt; color: #374151; }}
    ul {{ margin: {1.5 * space}mm 0 0; padding-left: 4mm; font-size: {max(7.5, size - 1)}pt; }}
    li {{ margin-bottom: {0.8 * space}mm; }}
    """


def render(
    *,
    title: str,
    form_name: str,
    state: str,
    meta: Sequence[tuple[str, str]],
    sections: Sequence[tuple[str, str]],
    organisation: str = "",
    draft: bool = False,
    landscape: bool = False,
) -> bytes:
    """``state`` is the footer's plain statement; ``meta`` and ``sections`` hold
    escaped values. ``title``, ``form_name`` and ``state`` are fixed wording."""
    from weasyprint import HTML

    airport = (_ASSETS / "mbia.png").as_uri()
    crest = (_ASSETS / "grenada-coat-of-arms.png").as_uri()
    subtitle = (
        f"<div>{escape(organisation)}</div>"
        if organisation not in ("", "Grenada Airports Authority")
        else ""
    )
    head = f"""<header><table><tr>
    <td class="logo"><img alt="Maurice Bishop International Airport" src="{airport}"></td>
    <td><strong>GRENADA AIRPORTS AUTHORITY</strong>
    <div>Maurice Bishop International Airport · St. George’s, Grenada, West Indies · (Established 1985)</div>
    {subtitle}<h1>{escape(title.upper())}</h1></td>
    <td class="logo"><img alt="Grenada coat of arms" src="{crest}"></td></tr></table></header>"""
    line = "".join(
        f"<span>{escape(label)}: {value or WRITE_HERE}</span> " for label, value in meta
    )
    banner = '<p class="draft">Draft, not signed</p>' if draft else ""
    body = "".join(
        f"<h2>{number}. {escape(heading)}</h2>{content}"
        for number, (heading, content) in enumerate(sections, 1)
    )
    # Said once, under the last table that has an open row.
    before, found, after = body.rpartition(_LATER_HERE)
    if found:
        body = before.replace(_LATER_HERE, "") + note(_LATER) + after
    for size, space in _SIZES:
        style = _style(size, space, landscape, (form_name, state))
        document = HTML(
            string=f'<!doctype html><html lang="en"><head><meta charset="utf-8">'
            f"<title>{escape(title)}</title><style>{style}</style></head><body>"
            f'{head}<p class="meta">{line}</p>{banner}{body}</body></html>',
            base_url=str(_ASSETS),
        ).render()
        if len(document.pages) == 1:
            break
    pdf = document.write_pdf()
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    return pdf
