"""The rows of an uploaded hourly sheet, from a CSV or an Excel workbook (.xlsx).

Pure: bytes in, rows out. An Excel cell is read as it is stored, so a value is never
rounded to what the cell shows, which a CSV saved by Excel does. Only what the hourly
sheet needs is read: text, numbers and the stored results of formulas.

A small file can unpack to far more than the memory of the server, so every limit is
applied while the file is read, and nothing is kept that the hourly sheet does not have.
"""

import io
import re
import struct
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from typing import Final

from defusedxml import DefusedXmlException
from defusedxml import ElementTree as SafeTree

from . import cl1_import
from .cl1_import import Cl1FormatError

MAX_FILE_BYTES: Final = 5 * 1024 * 1024
#: All that is unpacked of one workbook. A month of the sheet takes one or two MB.
MAX_UNPACKED_BYTES: Final = 20 * 1024 * 1024
MAX_XML_ELEMENTS: Final = 2_000_000
MAX_SHEETS: Final = 100
MAX_STRINGS: Final = 100_000
#: A month has at most 744 hours; the rest leaves room for repeated rows.
MAX_ROWS: Final = 1000
#: The hourly sheet has 37; what stands a little beyond them is named to the person.
MAX_COLUMNS: Final = 64
#: The most that Excel itself allows, in rows and in the characters of a cell.
EXCEL_ROWS: Final = 1_048_576
MAX_CELL_LENGTH: Final = 32_767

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
_CHUNK_BYTES = 64 * 1024
_COMPRESSIONS = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)  # all that Excel writes
_TOO_LARGE = "The Excel file is too large for one month of hours."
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


class _Held:
    """The rows of one sheet that hold anything, within the limits.

    A sheet whose first row does not have the columns of the hourly sheet is not read
    any further: only that row is kept, to say what it lacks.
    """

    def __init__(self) -> None:
        self.rows: Rows = []
        self.hourly = False

    def add(self, number: int, cells: Mapping[int, str], width: int) -> bool:
        """Keep a row of ``width`` cells. False when the rest need not be read."""
        held = {column: text for column, text in cells.items() if text.strip()}
        if not held:
            return True
        if any(len(text) > MAX_CELL_LENGTH for text in held.values()):
            raise Cl1FormatError(f"Sheet row {number} has a cell that is far too long.")
        row = [cells.get(column, "") for column in range(min(width, MAX_COLUMNS))]
        if not self.rows:
            self.hourly = not missing_columns(row)
        if self.hourly:
            if (beyond := max(held)) >= MAX_COLUMNS:
                last = cl1_import.column_letters(cl1_import.MIN_COLUMNS - 1)
                raise Cl1FormatError(
                    f"Values beyond the last column ({last}): row {number} in column "
                    f"{cl1_import.column_letters(beyond)}."
                )
            if len(self.rows) > MAX_ROWS:  # the first row holds the names
                raise Cl1FormatError(
                    f"The file has more than {MAX_ROWS} rows with values. Save each "
                    "month as its own file."
                )
        self.rows.append((number, row))
        return self.hourly


class _RestNotNeededError(Exception):
    """The rest of this sheet is not needed."""


def _local(tag: str) -> str:
    return tag.rpartition("}")[2]


class _TextTarget:
    """Collects the text of the elements that a subclass asks for."""

    def __init__(self) -> None:
        self._parts: list[str] | None = None
        self._phonetic = 0  # a reading guide that some texts carry is not the text

    def _collect(self) -> None:
        self._parts = []

    def _collected(self) -> str:
        text, self._parts = "".join(self._parts or ()), None
        return text

    def data(self, text: str) -> None:
        if self._parts is not None:
            self._parts.append(text)


class _Strings(_TextTarget):
    """The texts that the cells of all sheets share."""

    def __init__(self) -> None:
        super().__init__()
        self.found: list[str] = []
        self._item = ""

    def start(self, tag: str, _attributes: Mapping[str, str]) -> None:
        match _local(tag):
            case "si":
                self._item = ""
            case "rPh":
                self._phonetic += 1
            case "t" if not self._phonetic:
                self._collect()

    def end(self, tag: str) -> None:
        match _local(tag):
            case "si":
                if len(self.found) >= MAX_STRINGS:
                    raise Cl1FormatError(_TOO_LARGE)
                self.found.append(self._item)
            case "rPh":
                self._phonetic -= 1
            case "t" if not self._phonetic:
                self._item += self._collected()


def _column(letters: str) -> int:
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - ord("A") + 1
    return number - 1


class _Cells(_TextTarget):
    """The cells of one sheet, given to ``held`` row by row."""

    def __init__(self, strings: Sequence[str], held: _Held) -> None:
        super().__init__()
        self._strings = strings
        self._held = held
        self._in_data = False
        self._row = 0
        self._cells: dict[int, str] = {}
        self._at = -1
        self._kind = "n"
        self._formula = False
        self._value: str | None = None

    def start(self, tag: str, attributes: Mapping[str, str]) -> None:
        name = _local(tag)
        if name == "sheetData":
            self._in_data = True
        if not self._in_data:
            return
        match name:
            case "row":
                self._row = int(attributes.get("r") or self._row + 1)
                if not 0 < self._row <= EXCEL_ROWS:
                    raise Cl1FormatError(_NOT_A_WORKBOOK)
                self._cells, self._at = {}, -1
            case "c":
                found = _CELL.match(attributes.get("r") or "")
                self._at = _column(found.group(1)) if found else self._at + 1
                self._kind = attributes.get("t", "n")
                self._formula, self._value = False, None
            case "f":
                self._formula = True
            case "rPh":
                self._phonetic += 1
            case "v":
                self._collect()
            case "t" if not self._phonetic:
                self._collect()

    def end(self, tag: str) -> None:
        name = _local(tag)
        if not self._in_data:
            return
        match name:
            case "sheetData":
                self._in_data = False
            case "rPh":
                self._phonetic -= 1
            case "v":
                self._value = (self._value or "") + self._collected()
            case "t" if not self._phonetic:
                self._value = (self._value or "") + self._collected()
            case "c":
                if text := self._text():
                    self._cells[self._at] = text
            case "row":
                width = max(max(self._cells, default=0) + 1, cl1_import.MIN_COLUMNS)
                if not self._held.add(self._row, self._cells, width):
                    raise _RestNotNeededError

    def _text(self) -> str:
        value = self._value or ""
        if self._formula and not value and (self._value is None or self._kind != "str"):
            return cl1_import.NO_RESULT
        if self._kind == "s" and value:
            index = int(value)
            if index < 0:
                raise Cl1FormatError(_NOT_A_WORKBOOK)
            return self._strings[index]
        return value


class _Counted:
    """Counts the elements on their way to ``target``."""

    def __init__(self, target: _Strings | _Cells, count: Callable[[], None]) -> None:
        self._target = target
        self._count = count
        self.end = target.end
        self.data = target.data

    def start(self, tag: str, attributes: Mapping[str, str]) -> None:
        self._count()
        self._target.start(tag, attributes)


class _Workbook:
    """The parts of a workbook, read piece by piece within one limit for them all."""

    def __init__(self, book: zipfile.ZipFile) -> None:
        self._book = book
        self._bytes = 0
        self._elements = 0

    def _count(self) -> None:
        self._elements += 1
        if self._elements > MAX_XML_ELEMENTS:
            raise Cl1FormatError(_TOO_LARGE)

    def read(self, name: str, target: _Strings | _Cells) -> None:
        if self._book.getinfo(name).compress_type not in _COMPRESSIONS:
            raise Cl1FormatError(_NOT_A_WORKBOOK)
        parser = SafeTree.XMLParser(target=_Counted(target, self._count))
        with self._book.open(name) as handle:
            while chunk := handle.read(_CHUNK_BYTES):
                self._bytes += len(chunk)
                if self._bytes > MAX_UNPACKED_BYTES:
                    raise Cl1FormatError(_TOO_LARGE)
                parser.feed(chunk)
        parser.close()


def _sheets(book: zipfile.ZipFile) -> list[_Held]:
    """Every sheet that holds anything; hidden sheets count as well."""
    parts = set(book.namelist())
    names = sorted(n for n in parts if re.fullmatch(r"xl/worksheets/[^/]+\.xml", n))
    if len(names) > MAX_SHEETS:
        raise Cl1FormatError(_TOO_LARGE)
    workbook, strings = _Workbook(book), _Strings()
    if "xl/sharedStrings.xml" in parts:
        workbook.read("xl/sharedStrings.xml", strings)
    sheets: list[_Held] = []
    for name in names:
        held = _Held()
        with suppress(_RestNotNeededError):
            workbook.read(name, _Cells(strings.found, held))
        if held.rows:
            sheets.append(held)
    return sheets


def _workbook_rows(content: bytes) -> Rows:
    """The one sheet of the workbook that holds hours."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as book:
            sheets = _sheets(book)
    except Cl1FormatError:
        raise
    except (
        zipfile.BadZipFile,
        zlib.error,  # a damaged part
        struct.error,
        SafeTree.ParseError,
        DefusedXmlException,
        NotImplementedError,
        RuntimeError,  # a file with a password
        EOFError,
        OSError,
        IndexError,
        ValueError,
    ) as exc:
        raise Cl1FormatError(_NOT_A_WORKBOOK) from exc
    if not sheets:
        raise Cl1FormatError("The file is empty.")
    hourly = [sheet for sheet in sheets if sheet.hourly]
    if len(hourly) > 1:
        raise Cl1FormatError(
            f"The workbook has {len(hourly)} sheets with hours. Save each month as its "
            "own file."
        )
    return (hourly or sheets)[0].rows


def _csv_rows(content: bytes) -> Rows:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise Cl1FormatError(
            "The file is not UTF-8 text. Upload the Excel file itself, or save it in "
            'Excel as "CSV UTF-8 (Comma delimited)".'
        ) from exc
    held = _Held()
    for number, cells in cl1_import.csv_lines(text):
        if not held.add(number, dict(enumerate(cells)), len(cells)):
            break
    return held.rows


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
    return cl1_import.data_rows(rows)
