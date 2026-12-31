"""The rows of the hourly sheet as text, before any value is read (``cl1_import``).

Only the standard library: the process that reads an uploaded file loads this and
``sheet_file``, and nothing that knows the settings or the databases of the API.
"""

import csv
import io
from collections.abc import Iterator, Sequence

MIN_COLUMNS = 37
#: What stands for the cell of a formula whose result the file does not hold.
NO_RESULT = "#NO RESULT"
HEADER_START = ("YEAR", "MONTH", "DAY", "HOUR")
NAMED_ROWS = 5  # how many rows a refused file names
SHOWN_CELL = 40  # how much of a cell a message repeats


class Cl1FormatError(ValueError):
    """The file is not the hourly sheet (wrong header or too few columns)."""


def shown(cell: str) -> str:
    """A cell for a message, cut short when it is far too long for one."""
    return repr(cell if len(cell) <= SHOWN_CELL else f"{cell[:SHOWN_CELL]}…")


def column_letters(column: int) -> str:
    """The name of a column in Excel: A to Z, then AA, AB and so on."""
    letters, left = "", column + 1
    while left:
        left, last = divmod(left - 1, 26)
        letters = chr(ord("A") + last) + letters
    return letters


def _first_beyond(cells: Sequence[str]) -> int | None:
    """The first column after the last one of the sheet that holds anything."""
    beyond = (c for c in range(MIN_COLUMNS, len(cells)) if cells[c].strip())
    return next(beyond, None)


def _refuse_rows(problem: str, rows: Sequence[str]) -> None:
    """Refuse the file and name the first of ``rows``, when there are any."""
    if not rows:
        return
    more = len(rows) - NAMED_ROWS
    raise Cl1FormatError(
        f"{problem}: {', '.join(rows[:NAMED_ROWS])}"
        f"{f' and {more} more rows' if more > 0 else ''}."
    )


def csv_lines(text: str) -> Iterator[tuple[int, list[str]]]:
    """Every row of a CSV as (row number, cells). A file that was cut off is refused."""
    # Strict: a file that ends inside a quoted cell is an error, not an empty value.
    reader = csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True)
    number = 0
    try:
        for number, cells in enumerate(reader, start=1):
            yield number, cells
    except csv.Error as exc:
        raise Cl1FormatError(f"Sheet row {number + 1} cannot be read: {exc}.") from exc


def read_sheet(text: str) -> list[tuple[int, list[str]]]:
    """Data rows as (sheet row number, cells). Row 1 is the header and is checked."""
    return data_rows(list(csv_lines(text)))


def data_rows(rows: Sequence[tuple[int, list[str]]]) -> list[tuple[int, list[str]]]:
    """The rows that hold anything, after the header, which is checked.

    A short row and a value beyond the last column refuse the whole file: either can
    put a value in the wrong place.
    """
    if not rows:
        raise Cl1FormatError("The file is empty.")
    top, first = rows[0]
    header = tuple(
        cell.strip().upper().split()[0] if cell.strip() else "" for cell in first[:4]
    )
    if header != HEADER_START or len(first) < MIN_COLUMNS:
        raise Cl1FormatError(
            "Not the hourly sheet: expected YEAR, MONTH, DAY, HOUR (LST) and "
            f"{MIN_COLUMNS} columns in the first row."
        )
    held = [
        (number, cells)
        for number, cells in rows[1:]
        if any(cell.strip() for cell in cells)
    ]
    _refuse_rows(
        f"Too few columns, {MIN_COLUMNS} expected",
        [
            f"row {number} has {len(cells)}"
            for number, cells in held
            if len(cells) < MIN_COLUMNS
        ],
    )
    # The column only: what stands there may be a name. The first row counts too: a
    # column put into the sheet shows there when no row is wider for it.
    _refuse_rows(
        f"Values beyond the last column ({column_letters(MIN_COLUMNS - 1)})",
        [
            f"row {number} in column {column_letters(column)}"
            for number, cells in [(top, first), *held]
            if (column := _first_beyond(cells)) is not None
        ],
    )
    return held
