"""The rows of an uploaded hourly sheet, from a CSV or an Excel workbook (.xlsx).

Pure: bytes in, rows out. An Excel cell is read as it is stored, so a value is never
rounded to what the cell shows, which a CSV saved by Excel does. Only what the hourly
sheet needs is read: text, numbers and the stored results of formulas.
"""

import io
import re
import zipfile
from collections import Counter
from collections.abc import Sequence
from typing import Any, Final

from defusedxml import DefusedXmlException
from defusedxml import ElementTree as SafeTree

from . import cl1_import
from .cl1_import import Cl1FormatError

MAX_FILE_BYTES: Final = 5 * 1024 * 1024
#: One part of a workbook when unpacked. A month of the sheet is far below it.
MAX_PART_BYTES: Final = 40 * 1024 * 1024
#: A month has at most 744 hours; the rest leaves room for repeated rows.
MAX_ROWS: Final = 1000

#: The first row of the hourly sheet, in the order of the paper register.
SHEET_HEADER: Final = (
    "YEAR", "MONTH", "DAY", "HOUR (LST)", "Total cloud Amt.", "Wind indicator",
    "DIRECTION", "SPEED", "VISIBILITY", "Weather Indicator", "PRESENT WEATHER",
    "PAST WEATHER", "SEA LEVEL PRESSURE", "Dry Bulb", "Wet Bulb", "Vapour Pressure",
    "Relative humidity", "Dew Point", "Total amt. Nh", "Form of CL", "Form of CM",
    "Form of CH", "Amount", "Form", "Height", "Indicator", "Amount", "Form", "Height",
    "Amount", "Form", "Height", "Amount", "Form", "Height", "REMARKS", "909Spspsp",
)  # fmt: skip

_OLD_EXCEL = b"\xd0\xcf\x11\xe0"
_ZIP = b"PK\x03\x04"
_CELL = re.compile(r"^([A-Z]{1,3})([1-9][0-9]{0,6})$")
_NOT_A_WORKBOOK = (
    "The Excel file cannot be read. Open it in Excel, save it again as "
    '"Excel Workbook (.xlsx)" and choose it again.'
)

Rows = list[tuple[int, list[str]]]


def _plain(name: str) -> str:
    return "".join(c for c in name.upper() if c.isalnum())


def missing_columns(header: Sequence[str]) -> list[str]:
    """The columns of the hourly sheet that a first row does not name."""
    found = Counter(_plain(cell) for cell in header)
    missing: list[str] = []
    for name in SHEET_HEADER:
        if found[_plain(name)] > 0:
            found[_plain(name)] -= 1
        else:
            missing.append(name)
    return missing


def other_names(header: Sequence[str]) -> list[str]:
    """The columns that another name stands on than in the hourly sheet."""
    return [
        f"Column {cl1_import.column_letters(index)} should be {expected!r}, but the "
        f"file calls it {cl1_import.shown(' '.join(found.split()))}."
        for index, (expected, found) in enumerate(
            zip(SHEET_HEADER, header, strict=False)
        )
        if _plain(expected) != _plain(found)
    ]


def _refuse_layout(header: Sequence[str]) -> None:
    """Refuse a file whose columns are not those of the hourly sheet, and name them.

    Every name counts: a column left out moves the values after it into the wrong ones.
    """
    if missing := missing_columns(header):
        raise Cl1FormatError(
            "The file does not have the layout of the hourly sheet, so nothing was "
            f"read. Missing in its first row: {', '.join(missing)}. If a column is "
            "there under another name, give it this one."
        )
    if moved := other_names(header):
        raise Cl1FormatError(
            "The file has the columns of the hourly sheet in another order, so nothing "
            f"was read. {' '.join(moved[:3])}"
        )


def _part(book: zipfile.ZipFile, name: str) -> Any:
    try:
        with book.open(name) as handle:
            data = handle.read(MAX_PART_BYTES + 1)
    except KeyError as exc:
        raise Cl1FormatError(_NOT_A_WORKBOOK) from exc
    if len(data) > MAX_PART_BYTES:
        raise Cl1FormatError("The Excel file is too large for one month of hours.")
    return SafeTree.fromstring(data)


def _local(tag: object) -> str:
    return str(tag).rpartition("}")[2]


def _children(node: Any, name: str) -> list[Any]:
    return [child for child in node if _local(child.tag) == name]


def _joined(node: Any) -> str:
    """The text of a string, without the phonetic guide that some carry."""
    parts: list[str] = []
    for child in node:
        if _local(child.tag) == "t":
            parts.append(child.text or "")
        elif _local(child.tag) == "r":
            parts.extend(t.text or "" for t in _children(child, "t"))
    return "".join(parts)


def _column(letters: str) -> int:
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - ord("A") + 1
    return number - 1


def _cell_text(cell: Any, strings: Sequence[str]) -> str:
    kind = cell.get("t", "n")
    if kind == "inlineStr":
        return "".join(_joined(node) for node in _children(cell, "is"))
    text = "".join(node.text or "" for node in _children(cell, "v"))
    if kind == "s" and text:
        return strings[int(text)]
    return text


def _sheet_rows(root: Any, strings: Sequence[str]) -> Rows:
    rows: Rows = []
    last = 0
    for data in _children(root, "sheetData"):
        for row in _children(data, "row"):
            last = int(row.get("r") or last + 1)
            cells: dict[int, str] = {}
            at = -1
            for cell in _children(row, "c"):
                found = _CELL.match(cell.get("r") or "")
                at = _column(found.group(1)) if found else at + 1
                if text := _cell_text(cell, strings):
                    cells[at] = text
            if cells:
                width = max(max(cells) + 1, cl1_import.MIN_COLUMNS)
                rows.append((last, [cells.get(c, "") for c in range(width)]))
    return rows


def _workbook_rows(content: bytes) -> Rows:
    """The one sheet of the workbook that holds hours; hidden sheets count as well."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as book:
            names = sorted(
                name
                for name in book.namelist()
                if re.fullmatch(r"xl/worksheets/[^/]+\.xml", name)
            )
            strings = (
                [_joined(item) for item in _part(book, "xl/sharedStrings.xml")]
                if "xl/sharedStrings.xml" in book.namelist()
                else []
            )
            sheets = [
                rows
                for name in names
                if (rows := _sheet_rows(_part(book, name), strings))
            ]
    except (
        zipfile.BadZipFile,
        SafeTree.ParseError,
        DefusedXmlException,
        NotImplementedError,  # a compression this Python has no code for
        RuntimeError,  # a file with a password
        EOFError,
        OSError,
        IndexError,
        ValueError,
    ) as exc:
        if isinstance(exc, Cl1FormatError):
            raise
        raise Cl1FormatError(_NOT_A_WORKBOOK) from exc
    if not sheets:
        raise Cl1FormatError("The file is empty.")
    hourly = [rows for rows in sheets if not missing_columns(rows[0][1])]
    if len(hourly) > 1:
        raise Cl1FormatError(
            f"The workbook has {len(hourly)} sheets with hours. Save each month as its "
            "own file."
        )
    return hourly[0] if hourly else sheets[0]


def _csv_rows(content: bytes) -> Rows:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise Cl1FormatError(
            "The file is not UTF-8 text. Upload the Excel file itself, or save it in "
            'Excel as "CSV UTF-8 (Comma delimited)".'
        ) from exc
    return cl1_import.csv_rows(text)


def read(content: bytes) -> Rows:
    """The rows that hold anything, by sheet row number."""
    if len(content) > MAX_FILE_BYTES:
        raise Cl1FormatError("The file is too large. One month of hours is under 5 MB.")
    if content.startswith(_OLD_EXCEL):
        raise Cl1FormatError(
            "This is an older Excel file (.xls), or one with a password. Save it in "
            'Excel as "Excel Workbook (.xlsx)" without a password.'
        )
    rows = _workbook_rows(content) if content.startswith(_ZIP) else _csv_rows(content)
    if any("\x00" in cell for _, cells in rows for cell in cells):
        raise Cl1FormatError("The file holds characters that no sheet has.")
    if not rows:
        raise Cl1FormatError("The file is empty.")
    _refuse_layout(rows[0][1])
    held = cl1_import.data_rows(rows)
    if len(held) > MAX_ROWS:
        raise Cl1FormatError(
            f"The file has {len(held)} rows with values. Save each month as its own "
            "file."
        )
    return held
