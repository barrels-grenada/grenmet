"""The HTML form of "Download your data": one plain page made from the same sections.

Headings and tables only. Every value is escaped (quotes too, so it is safe inside an
attribute), nothing is a link, and the page has no script, no style sheet and no address
of another host: its policy refuses everything but its own inline style and the photo
that is inside it as data.
"""

import json
from html import escape
from typing import Any

_STYLE = (
    "body{font-family:system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}"
    "table{border-collapse:collapse;margin:0 0 1.5rem;width:100%}"
    "th,td{border:1px solid #bbb;padding:.3rem .5rem;text-align:left;vertical-align:top;"
    "overflow-wrap:anywhere}th{background:#f2f2f2}img{max-width:16rem}"
)
_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"


def _e(value: object) -> str:
    return escape("" if value is None else str(value), quote=True)


def _cell(value: Any) -> str:
    if isinstance(value, list | dict):
        return _e(json.dumps(value, ensure_ascii=False))
    return _e(value)


def _photo(row: dict[str, Any]) -> str:
    data = row.get("file_base64")
    content_type = row.get("content_type") or "image/webp"
    if not data or content_type not in {"image/webp", "image/png", "image/jpeg"}:
        return ""
    return (
        f'<img src="data:{_e(content_type)};base64,{_e(data)}" '
        f'alt="{_e(row.get("alt_text") or "Your profile photo")}">'
    )


def _table(rows: list[dict[str, Any]]) -> str:
    columns: list[str] = []
    for row in rows:
        for column in row:
            if column not in columns and column != "file_base64":
                columns.append(column)
    head = "".join(f"<th>{_e(c.replace('_', ' '))}</th>" for c in columns)
    body = "".join(
        "<tr>" + "".join(f"<td>{_cell(row.get(c))}</td>" for c in columns) + "</tr>"
        for row in rows
    )
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def render(made: dict[str, Any]) -> str:
    """The page for ``personal_export.build_export``'s result."""
    parts = [
        '<!doctype html><html lang="en"><head><meta charset="utf-8">',
        f'<meta http-equiv="Content-Security-Policy" content="{_e(_POLICY)}">',
        "<title>Your data</title>",
        f"<style>{_STYLE}</style></head><body>",
        "<h1>Your data</h1>",
        f"<p>{_e(made.get('about_this_file'))}</p>",
        f"<p>Made at {_e(made.get('made_at'))}.</p>",
    ]
    for section in made.get("sections", []):
        parts.append(f"<h2>{_e(section.get('title'))}</h2>")
        if section.get("note"):
            parts.append(f"<p>{_e(section['note'])}</p>")
        rows = section.get("rows", [])
        for row in rows:
            if row.get("file_base64"):
                parts.append(_photo(row))
        parts.append(_table(rows))
    parts.append("<h2>What is not in this file</h2>")
    parts.append(
        _table(
            [
                {"what": i["what"], "why": i["why"], "whom to ask": i["ask"]}
                for i in made.get("not_included", [])
            ]
        )
    )
    parts.append("</body></html>")
    return "".join(parts)
