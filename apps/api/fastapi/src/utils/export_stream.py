"""Shared pieces of a streamed data export (#2906): range check, CSV and JSON lines.

An export route reads its rows in batches (keyset on the table's own key, each batch
on a session of its own, see ``src/streaming.py``) and hands the batches to
``encode``. Both formats carry the same rows and the same columns, in the same order.
"""

import csv
import io
import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from datetime import datetime, timedelta
from enum import Enum
from typing import Any

from src.exceptions import AppValidationError

#: The longest range one export may cover.
MAX_RANGE_DAYS = 366
#: Rows one export may hold; a longer range is refused with 413.
MAX_ROWS = 200_000
#: Rows read per batch.
BATCH_SIZE = 500


class ExportFormat(str, Enum):
    CSV = "csv"
    JSON = "json"


MEDIA_TYPES = {
    ExportFormat.CSV: "text/csv; charset=utf-8",
    ExportFormat.JSON: "application/json",
}


class ExportTooLargeError(Exception):
    """The stream passed ``MAX_ROWS``: the file is cut short and never finished."""


_EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")


def scrub_personal(value: Any, blank_keys: Sequence[str] = ("forecaster",)) -> Any:
    """A copy of ``value`` with the personal entries removed, at any depth.

    A key in ``blank_keys`` is blanked, and anything email-shaped inside a string is
    cut out, so a name that fell back to an address never leaves in a field."""
    if isinstance(value, dict):
        return {
            key: "" if key in blank_keys else scrub_personal(item, blank_keys)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [scrub_personal(item, blank_keys) for item in value]
    if isinstance(value, str):
        return _EMAIL.sub("", value)
    return value


def check_range(start: datetime, end: datetime) -> None:
    """Refuse a range that is empty, reversed, naive or longer than 366 days."""
    if start.tzinfo is None or end.tzinfo is None:
        raise AppValidationError("start and end must carry a time zone")
    if end <= start:
        raise AppValidationError("end must be after start")
    if end - start > timedelta(days=MAX_RANGE_DAYS):
        raise AppValidationError(f"The range may be at most {MAX_RANGE_DAYS} days")


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        return json.dumps(value, separators=(",", ":"), default=str)
    if isinstance(value, datetime):
        return value.isoformat()
    text = str(value)
    # A spreadsheet runs a cell that starts with one of these as a formula.
    if text[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


def _csv_line(values: Sequence[str]) -> bytes:
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\r\n").writerow(values)
    return buffer.getvalue().encode()


async def encode(
    batches: AsyncIterator[list[dict[str, Any]]],
    *,
    columns: Sequence[str],
    export_format: ExportFormat,
    on_complete: Callable[[int], Awaitable[None]] | None = None,
    max_rows: int = MAX_ROWS,
) -> AsyncIterator[bytes]:
    """Yield the body: a header and one line per row (CSV), or one JSON array.

    More than ``max_rows`` rows stop the stream with ``ExportTooLargeError`` (rows
    that arrived after the count was taken); ``on_complete(rows)`` runs only after
    the last row, so a cut file never reports completion."""
    sent = 0
    if export_format is ExportFormat.CSV:
        yield _csv_line(list(columns))
        async for batch in batches:
            sent += len(batch)
            if sent > max_rows:
                raise ExportTooLargeError
            yield b"".join(_csv_line([_cell(r.get(c)) for c in columns]) for r in batch)
        if on_complete:
            await on_complete(sent)
        return
    yield b"["
    first = True
    async for batch in batches:
        sent += len(batch)
        if sent > max_rows:
            raise ExportTooLargeError
        for row in batch:
            item = json.dumps({c: _jsonable(row.get(c)) for c in columns}, default=str)
            yield (b"" if first else b",") + item.encode()
            first = False
    yield b"]"
    if on_complete:
        await on_complete(sent)


def _jsonable(value: Any) -> Any:
    return value.isoformat() if isinstance(value, datetime) else value
