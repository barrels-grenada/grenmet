"""Date text shared by the weather sheets (#3001): local time, no zone maths."""

from datetime import datetime


def local(value: str) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except ValueError:
        return None


def when(value: str, *, with_date: bool = True) -> str:
    parsed = local(value)
    if parsed is None:
        return value or "—"
    return parsed.strftime("%H:%M, %a %-d %b %Y" if with_date else "%H:%M")


def span_text(start: str, end: str) -> str:
    a, b = local(start), local(end)
    if not (a and b):
        return "—"
    return f"{a:%H:%M %a %-d %b} to {b:%H:%M %a %-d %b}"
