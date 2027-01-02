"""Old hours: typed or loaded from a sheet, approved by a second person, never sent."""

import asyncio
import fcntl
import io
import os
import sys
import time
import tracemalloc
import zipfile
from asyncio.subprocess import Process
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4
from xml.sax.saxutils import escape

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.eregister import (
    cl1_import,
    observation_date,
    old_hours,
    sheet_file,
    sheet_process,
    sheet_rows,
)
from src.eregister.models import ERegisterSend
from src.eregister.sheet_rows import Cl1FormatError
from src.main import app
from tests import test_eregister_send as send_tests
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.test_eregister_cl1_import import HEADER, as_csv, cells
from tests.test_eregister_send import FULL_ROW, OBS_URL, as_staff, register_rows, save

send_client = send_tests.send_client

URL = "/api/v1/eregister/org/old-hours"
CHECK = f"{URL}/sheet/check"
AT = datetime(1998, 6, 30, 12, tzinfo=UTC)
DAY = "1998-06-30"
type Client = tuple[httpx.AsyncClient, User]


def old_row(**changes: object) -> list[str]:
    """A row of 1 October 1998, 12:00 local time."""
    return cells(**{"c0": 1998, **changes})


def xlsx(*sheets: Sequence[Sequence[str]]) -> bytes:
    """A small workbook: numbers as numbers, text inline and shared."""
    shared: list[str] = []
    buffer = io.BytesIO()
    main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    with zipfile.ZipFile(buffer, "w") as book:
        for number, rows in enumerate(sheets, start=1):
            lines = []
            for r, row in enumerate(rows, start=1):
                written = ""
                for c, value in enumerate(row):
                    ref = f"{sheet_rows.column_letters(c)}{r}"
                    if value == "":
                        continue
                    try:
                        float(value)
                    except ValueError:
                        shared.append(value)
                        written += f'<c r="{ref}" t="s"><v>{len(shared) - 1}</v></c>'
                    else:
                        written += f'<c r="{ref}"><v>{value}</v></c>'
                lines.append(f'<row r="{r}">{written}</row>')
            book.writestr(
                f"xl/worksheets/sheet{number}.xml",
                f"<worksheet {main}><sheetData>{''.join(lines)}</sheetData></worksheet>",
            )
        strings = "".join(f"<si><t>{escape(text)}</t></si>" for text in shared)
        book.writestr("xl/sharedStrings.xml", f"<sst {main}>{strings}</sst>")
    return buffer.getvalue()


async def enter(client: httpx.AsyncClient, at: datetime = AT, **changes: str) -> Any:
    workbook = {**FULL_ROW, "day": f"{at:%d}", "time_utc": f"{at:%H}", **changes}
    return await client.post(
        URL, json={"observed_at": at.isoformat(), "workbook": workbook}
    )


async def upload(
    client: httpx.AsyncClient, content: bytes | str, url: str = CHECK
) -> Any:
    data = content.encode() if isinstance(content, str) else content
    return await client.post(url, files={"file": ("october.csv", data)})


async def waiting(client: httpx.AsyncClient, day: str = DAY) -> list[dict[str, Any]]:
    response = await client.get(URL, params={"day": day})
    assert response.status_code == 200, response.text
    return response.json()["hours"]


# --- reading the file ---------------------------------------------------------


def test_an_excel_file_reads_like_the_csv() -> None:
    rows = [HEADER, old_row(), old_row(c3=13, c35="")]
    from_excel = sheet_file.read(xlsx(rows))
    from_csv = sheet_file.read(as_csv(*rows[1:]).encode())
    assert from_excel == from_csv


def test_the_sheet_with_the_hours_is_found_beside_others() -> None:
    held = sheet_file.read(xlsx([["Notes", "of the month"]], [HEADER, old_row()]))
    assert [number for number, _ in held] == [2]


def test_two_sheets_with_hours_are_refused() -> None:
    with pytest.raises(Cl1FormatError, match="2 sheets with hours"):
        sheet_file.read(xlsx([HEADER, old_row()], [HEADER, old_row(c1=11)]))


def test_another_layout_names_the_missing_columns() -> None:
    header = [name for name in HEADER if name not in ("Wet Bulb", "VISIBILITY")]
    with pytest.raises(Cl1FormatError, match=r"first row: VISIBILITY, Wet Bulb\. If"):
        sheet_file.read(xlsx([header, old_row()[:35]]))


def test_columns_in_another_order_are_named() -> None:
    header = [HEADER[1], HEADER[0], *HEADER[2:]]
    with pytest.raises(Cl1FormatError, match=r"another order.*Column A should be"):
        sheet_file.read(xlsx([header, old_row()]))


def test_two_columns_that_changed_places_are_refused() -> None:
    header = [*HEADER[:13], "Wet Bulb", "Dry Bulb", *HEADER[15:]]
    with pytest.raises(Cl1FormatError, match="Column N should be 'Dry Bulb'"):
        sheet_file.read(xlsx([header, old_row()]))


def _entity_bomb() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr(
            "xl/worksheets/sheet1.xml",
            '<!DOCTYPE x [<!ENTITY a "aaaa">]><worksheet><sheetData>&a;'
            "</sheetData></worksheet>",
        )
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b"", "empty"),
        (b"\xff\xfe\x00", "not UTF-8"),
        (b"PK\x03\x04 broken", "cannot be read"),
        (b"\xd0\xcf\x11\xe0 old", "older Excel file"),
        (_entity_bomb(), "cannot be read"),
        (b"a" * (sheet_file.MAX_FILE_BYTES + 1), "too large"),
    ],
)
def test_a_file_that_cannot_be_used_is_refused(content: bytes, message: str) -> None:
    with pytest.raises(Cl1FormatError, match=message):
        sheet_file.read(content)


def raw_book(*cells_: str, strings: str = "", sheets: int = 1) -> bytes:
    """A workbook with the names of the hourly sheet and ``cells_`` as its row 2."""
    names = "".join(
        f'<c t="inlineStr"><is><t>{escape(name)}</t></is></c>' for name in HEADER
    )
    sheet = (
        f"<worksheet><sheetData><row>{names}</row><row>{''.join(cells_)}</row>"
        "</sheetData></worksheet>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as book:
        if strings:
            book.writestr("xl/sharedStrings.xml", f"<sst>{strings}</sst>")
        for number in range(sheets):
            book.writestr(f"xl/worksheets/sheet{number}.xml", sheet)
    return buffer.getvalue()


def cells_of(row: Sequence[str]) -> list[str]:
    return [f'<c t="inlineStr"><is><t>{value}</t></is></c>' for value in row]


def _peak(content: bytes, message: str) -> int:
    """The most memory, in bytes, that refusing ``content`` takes.

    The lowest of three tries: tracemalloc also counts what other threads and the test
    tools allocate meanwhile, and only the cost of the reading itself comes back in
    every try.
    """
    return min(_peak_once(content, message) for _ in range(3))


def _peak_once(content: bytes, message: str) -> int:
    tracemalloc.start()
    try:
        with pytest.raises(Cl1FormatError, match=message):
            sheet_file.read(content)
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


MEGABYTE = 1024 * 1024


def test_a_cell_far_to_the_right_never_widens_the_rows() -> None:
    far = "".join(
        f'<row r="{n}"><c r="ZZZ{n}"><v>1</v></c></row>' for n in range(3, 900)
    )
    content = raw_book(*cells_of(old_row()), f"</row>{far}<row>")
    assert len(content) < 20_000
    assert _peak(content, r"last column \(AK\): row 3 in column ZZZ") < 5 * MEGABYTE


def test_a_wide_sheet_beside_the_hours_is_passed_over() -> None:
    wide = [[""] * 200 + ["1"]] * 3
    held = sheet_file.read(xlsx(wide, [HEADER, old_row()]))
    assert [number for number, _ in held] == [2]


def test_the_limit_of_what_is_unpacked_covers_all_parts_together() -> None:
    padding = " " * (sheet_file.MAX_UNPACKED_BYTES // 3)
    content = raw_book(*cells_of(old_row()), padding, sheets=4)
    assert len(content) < 200_000
    # Each part unpacks to a third of the limit, and none is ever held as a whole.
    assert _peak(content, "too large") < sheet_file.MAX_UNPACKED_BYTES // 4


@pytest.mark.parametrize(
    ("limit", "value"),
    [("MAX_XML_ELEMENTS", 50), ("MAX_SHEETS", 1), ("MAX_STRINGS", 2)],
)
def test_every_part_of_a_workbook_has_a_limit(
    monkeypatch: pytest.MonkeyPatch, limit: str, value: int
) -> None:
    monkeypatch.setattr(sheet_file, limit, value)
    content = raw_book(*cells_of(old_row()), strings="<si><t>a</t></si>" * 3, sheets=2)
    with pytest.raises(Cl1FormatError, match="too large"):
        sheet_file.read(content)


def test_blank_lines_and_too_many_rows_of_a_csv_are_never_kept() -> None:
    sheet = as_csv(old_row())
    blank = (sheet + "\n" * 2_000_000).encode()
    tracemalloc.start()
    assert len(sheet_file.read(blank)) == 1
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert peak < 30 * MEGABYTE
    many = (as_csv(old_row()) + "1\n" * 1_000_000).encode()
    assert _peak(many, "more than 1000 rows") < 20 * MEGABYTE


def test_a_month_of_the_most_rows_is_read() -> None:
    rows = [old_row()] * sheet_file.MAX_ROWS
    assert len(sheet_file.read(as_csv(*rows).encode())) == sheet_file.MAX_ROWS
    with pytest.raises(Cl1FormatError, match="more than 1000 rows"):
        sheet_file.read(as_csv(*rows, old_row()).encode())


def test_a_damaged_part_is_refused() -> None:
    content = bytearray(raw_book(*cells_of(old_row())))
    start = content.index(b"sheet0.xml") + len(b"sheet0.xml")
    content[start : start + 40] = b"\xff" * 40
    with pytest.raises(Cl1FormatError, match="cannot be read"):
        sheet_file.read(bytes(content))


def test_a_text_that_the_workbook_does_not_hold_is_refused() -> None:
    row = cells_of(old_row())
    for index in ("-1", "7"):
        content = raw_book(
            *row[:-1], f'<c t="s"><v>{index}</v></c>', strings="<si><t>a</t></si>"
        )
        with pytest.raises(Cl1FormatError, match="cannot be read"):
            sheet_file.read(content)


@pytest.mark.parametrize(
    ("cell", "status"),
    [
        ("<c><f>N2*10</f></c>", "blocked"),
        ("<c><f>N2*10</f><v></v></c>", "blocked"),
        ('<c t="str"><f>N2*10</f><v></v></c>', "ready"),  # its result is an empty text
        ("<c><f>N2*10</f><v>268</v></c>", "ready"),
    ],
)
def test_a_formula_without_a_result_is_a_problem_and_not_an_empty_cell(
    cell: str, status: str
) -> None:
    row = cells_of(old_row())
    row[cl1_import.WET_BULB] = cell
    (report,) = old_hours.check_rows(sheet_file.read(raw_book(*row)), None).reports
    assert report.status == status, report.issues
    codes = [issue.code for issue in report.issues]
    assert ("formula_without_result" in codes) == (status == "blocked")
    if status == "blocked":
        assert "column O has no result" in report.issues[0].message


def test_an_unknown_encoding_is_refused() -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr(
            "xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="x-none"?><a/>'
        )
    with pytest.raises(Cl1FormatError, match="cannot be read"):
        sheet_file.read(buffer.getvalue())


# --- the process that reads an uploaded file --------------------------------------


def book_of(sheet: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as book:
        book.writestr("xl/worksheets/sheet1.xml", sheet)
    return buffer.getvalue()


def _long_namespace() -> bytes:
    tags = "".join(f"<n{n}/>" for n in range(3000))
    return book_of(f'<worksheet xmlns="{"u" * MEGABYTE}">{tags}</worksheet>')


def _many_texts_in_a_cell() -> bytes:
    texts = "<t>aaaaaaaa</t>" * 900_000
    return raw_book(f'<c t="inlineStr"><is>{texts}</is></c>')


def _many_attributes() -> bytes:
    attributes = " ".join(f'a{n}=""' for n in range(1_500_000))
    return book_of(f"<worksheet {attributes}/>")


def _deep_nesting() -> bytes:
    return book_of("<a>" * 1_900_000)


def _only_commas() -> bytes:
    return b"," * (sheet_file.MAX_FILE_BYTES - 1)


@pytest.mark.parametrize(
    "make",
    [
        _long_namespace,
        _many_texts_in_a_cell,
        _many_attributes,
        _deep_nesting,
        _only_commas,
    ],
)
async def test_a_crafted_file_costs_the_api_nothing(
    send_client: Client, make: Callable[[], bytes]
) -> None:
    client, _ = send_client
    content = make()
    await upload(client, "a,b")  # what the first request loads is not counted
    tracemalloc.start()
    started = time.monotonic()
    response = await upload(client, content)
    seconds = time.monotonic() - started
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    assert response.status_code == 422, response.text
    assert seconds < sheet_process.TIMEOUT_SECONDS
    # The upload itself is held a few times on its way through the test client.
    assert peak < 5 * len(content) + 5 * MEGABYTE


@pytest.fixture(autouse=True)
def own_reader_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The lock is one for the container: tests that run side by side would wait."""
    lock = tmp_path / "reader.lock"
    lock.touch()
    monkeypatch.setattr(sheet_process, "_LOCK_FILE", lock)


@pytest.fixture
def started_processes(monkeypatch: pytest.MonkeyPatch) -> list[Process]:
    """Every process that the reader starts, to look at it afterwards."""
    started: list[Process] = []
    start = asyncio.create_subprocess_exec

    async def kept(*args: Any, **kwargs: Any) -> Process:
        started.append(await start(*args, **kwargs))
        return started[-1]

    monkeypatch.setattr(asyncio, "create_subprocess_exec", kept)
    return started


def _is_gone(process: Process) -> bool:
    try:
        os.kill(process.pid, 0)
    except ProcessLookupError:
        return process.returncode is not None
    return False


async def test_the_process_reads_a_month_as_the_reader_does(
    started_processes: list[Process],
) -> None:
    month = [HEADER, *(old_row(c2=d, c3=h) for d in range(1, 32) for h in range(24))]
    content = xlsx(month)
    assert await sheet_process.read(content) == sheet_file.read(content)
    (process,) = started_processes
    assert process.returncode == 0
    assert _is_gone(process)


async def test_the_process_is_gone_after_the_time_is_up_or_the_request_is_cancelled(
    monkeypatch: pytest.MonkeyPatch, started_processes: list[Process]
) -> None:
    slow = _many_attributes()
    with pytest.raises(TimeoutError):
        async with asyncio.timeout(0.5):  # cancels the reading
            await sheet_process.read(slow)
    monkeypatch.setattr(sheet_process, "TIMEOUT_SECONDS", 0.05)
    with pytest.raises(Cl1FormatError, match="too large"):
        await sheet_process.read(slow)
    assert [_is_gone(process) for process in started_processes] == [True, True]


async def test_one_file_is_read_at_a_time(
    send_client: Client,
    monkeypatch: pytest.MonkeyPatch,
    started_processes: list[Process],
) -> None:
    client, _ = send_client
    sheet = as_csv(old_row())
    both = await asyncio.gather(upload(client, sheet), upload(client, sheet))
    assert [answer.status_code for answer in both] == [200, 200]
    monkeypatch.setattr(sheet_process, "WAIT_SECONDS", 0)
    held = os.open(sheet_process._LOCK_FILE, os.O_RDONLY)
    try:
        # Another worker process of the API holds the lock.
        fcntl.flock(held, fcntl.LOCK_EX)
        busy = await upload(client, sheet)
    finally:
        os.close(held)
    assert busy.status_code == 503
    assert "Another file is being read" in busy.json()["detail"]
    assert len(started_processes) == 2


async def test_only_one_upload_waits_and_the_next_is_refused_at_once(
    send_client: Client,
) -> None:
    client, _ = send_client
    sheet = as_csv(old_row())
    held = os.open(sheet_process._LOCK_FILE, os.O_RDONLY)
    try:
        fcntl.flock(held, fcntl.LOCK_EX)
        uploads = [asyncio.create_task(upload(client, sheet)) for _ in range(2)]
        started = time.monotonic()
        refused, waits = await asyncio.wait(
            uploads, return_when=asyncio.FIRST_COMPLETED
        )
        assert time.monotonic() - started < sheet_process.WAIT_SECONDS / 4
        assert [task.result().status_code for task in refused] == [503]
        assert (await upload(client, sheet)).status_code == 503
    finally:
        os.close(held)
    # The one that waited is read as soon as the lock is free, and leaves room again.
    assert [(await task).status_code for task in waits] == [200]
    assert (await upload(client, sheet)).status_code == 200


async def test_the_process_gets_nothing_of_the_settings_of_the_api() -> None:
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        "import sys, src.eregister.sheet_process;"
        "print(*[m for m in sys.modules if m.startswith('src')])",
        stdout=asyncio.subprocess.PIPE,
        env={},
    )
    loaded = (await process.communicate())[0].decode().split()
    assert set(loaded) == {
        "src",
        "src.eregister",
        *(f"src.eregister.sheet_{name}" for name in ("file", "process", "rows")),
    }


# --- typing one hour ------------------------------------------------------------


async def test_a_typed_hour_waits_then_a_second_person_approves_it(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, first = send_client
    assert (await enter(client)).status_code == 204
    # Waiting: nothing of it is in the register, so not in the daily queue either.
    assert await register_rows("SELECT 1 FROM register_observations") == []
    (hour,) = await waiting(client)
    assert (hour["origin"], hour["own"]) == ("typed", True)
    assert hour["coded"].startswith("AAXX 30124 78958")

    own = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert own.json()["approved"] == 0
    assert "another person" in own.json()["not_approved"][0]["reason"]

    second = await as_staff(db_async, "eregister.observe")
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json() == {"approved": 1, "not_approved": []}
    (row,) = await register_rows("SELECT * FROM register_observations")
    assert row["state"] == "historical"
    assert row["observed_at"] == AT
    assert (row["actor_id"], row["reviewed_by"]) == (str(first.id), str(second.id))
    assert row["body"]["source"] == old_hours.SOURCE
    assert row["body"]["notes"] == old_hours.TYPED_NOTE
    assert await waiting(client) == []
    # Never sent: not on approval, and not by hand.
    assert (await db_async.scalars(select(ERegisterSend))).all() == []
    actions = (
        await db_async.scalars(
            select(AuditEntry.action).where(AuditEntry.entity_id == str(row["id"]))
        )
    ).all()
    assert actions == ["approve_old_hour"]
    app.dependency_overrides[get_browser_or_token_user] = lambda: first
    for action in ("email", "publish"):
        assert (await client.post(f"{OBS_URL}/{row['id']}/{action}")).status_code == 409


async def test_the_approver_sees_the_values_that_approval_stores(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    typed = {
        "visibility_km": "20",
        "visibility": "",
        "wet_bulb": "250",
        "dew_point": "0240",
    }
    assert (await enter(client, notes="Page is torn", **typed)).status_code == 204
    (hour,) = await waiting(client)
    calculated = {c["field"]: c["entered"] for c in hour["calculated"]}
    assert calculated["visibility"] is None
    assert calculated["dew_point"] == "0240"
    assert hour["workbook"]["visibility"] == "70"
    assert "Page is torn" in hour["workbook"]["notes"]

    await as_staff(db_async)
    await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    (row,) = await register_rows("SELECT body FROM register_observations")
    shown = {name: value for name, value in hour["workbook"].items() if value}
    stored = {name: row["body"].get(name) for name in shown}
    assert shown == stored


async def test_the_approver_sees_the_warnings_of_the_sheet(send_client: Client) -> None:
    client, _ = send_client
    row = old_row(c35="x" * (cl1_import.MAX_REMARK_LENGTH + 1))
    await upload(client, as_csv(row), f"{URL}/sheet")
    (hour,) = await waiting(client, "1998-10-01")
    codes = [issue["code"] for issue in hour["issues"]]
    assert "remark_cut" in codes
    assert len(codes) == len(set(codes))


async def test_the_database_refuses_an_approval_by_the_same_person(
    send_client: Client,
) -> None:
    client, _ = send_client
    await enter(client)
    with pytest.raises(IntegrityError, match="old_hours_second_person"):
        await send_tests.register_exec(
            "UPDATE old_hours SET state = 'approved', decided_by = entered_by"
        )


async def test_a_typed_hour_never_gets_todays_pressure_amounts(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    blank = {"barometer_reading": "1012.0", "station_pressure": "", "msl_pressure": ""}
    assert (await enter(client, **blank)).status_code == 204
    (hour,) = await waiting(client)
    await as_staff(db_async)
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json()["approved"] == 1, done.text
    (row,) = await register_rows("SELECT body FROM register_observations")
    assert not row["body"].get("station_pressure")
    assert not row["body"].get("msl_pressure")


async def test_an_hour_that_is_held_is_never_overwritten(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    # From 2000 on the register itself takes the hour too.
    at = datetime(2001, 6, 30, 12, tzinfo=UTC)
    assert (await enter(client, at)).status_code == 204
    again = await enter(client, at, wind_speed="20")
    assert again.status_code == 409
    assert "already waiting" in again.json()["detail"]
    (hour,) = await waiting(client, "2001-06-30")
    # Somebody enters the hour in the register before it is approved.
    before = await save(client, observed_at=at.isoformat())
    await as_staff(db_async)
    late = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert late.json()["approved"] == 0
    assert "already exists" in late.json()["not_approved"][0]["reason"]
    assert [h["id"] for h in await waiting(client, "2001-06-30")] == [hour["id"]]
    rows = await register_rows("SELECT id, state::text FROM register_observations")
    assert [(str(r["id"]), r["state"]) for r in rows] == [(before, "draft")]
    held = await enter(client, at)
    assert held.status_code == 409
    assert "correct that one" in held.json()["detail"]


@pytest.mark.parametrize(
    ("at", "code"),
    [
        (datetime.now(UTC).replace(minute=0, second=0, microsecond=0), "not_old"),
        (datetime(1983, 6, 30, 12, tzinfo=UTC), "impossible_date"),
    ],
)
async def test_a_recent_or_impossible_hour_is_refused(
    send_client: Client, at: datetime, code: str
) -> None:
    client, _ = send_client
    response = await enter(client, at)
    assert response.status_code == 422
    assert code in [i["code"] for i in response.json()["detail"]["issues"]]


async def test_a_typed_hour_with_an_error_is_refused(send_client: Client) -> None:
    client, _ = send_client
    wrong_day = await enter(client, day="29")
    assert wrong_day.status_code == 422
    half = await enter(client, AT + timedelta(minutes=30))
    assert half.status_code == 422
    nul = await enter(client, s3_remarks="a\x00b")
    assert nul.status_code == 422
    assert await waiting(client) == []


async def test_an_hour_is_taken_back_by_its_person_or_refused_with_the_key(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, first = send_client
    await enter(client)
    (hour,) = await waiting(client)
    refuse, url = (f"{URL}/{hour['id']}/{verb}" for verb in ("refuse", "take-back"))
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "eregister.observe")
    await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    for path in (refuse, url):
        assert (await client.post(path, json={"reason": "wrong"})).status_code == 403
    app.dependency_overrides[get_browser_or_token_user] = lambda: first
    assert (await client.post(url, json={"reason": "wrong"})).status_code == 204
    assert (await client.post(url, json={"reason": "wrong"})).status_code == 404
    assert (await enter(client)).status_code == 204
    (hour,) = await waiting(client)
    role, _ = await make_role_with_permission(db_async, "eregister.observations.reject")
    await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    refuse = f"{URL}/{hour['id']}/refuse"
    assert (await client.post(refuse, json={"reason": "wrong"})).status_code == 204
    assert (await enter(client)).status_code == 204


# --- the daily register takes no old hours -------------------------------------------


@pytest.mark.real_daily_start
async def test_an_old_hour_cannot_go_in_the_daily_register(
    send_client: Client,
) -> None:
    client, _ = send_client
    record = {"station_id": "78958", "body": FULL_ROW}
    for at in (send_tests.OBSERVED, send_tests.OBSERVED + timedelta(minutes=30)):
        sent = {**record, "kind": "SYNOP", "observed_at": at.isoformat()}
        refused = await client.post(OBS_URL, json=sent)
        assert refused.status_code == 422, refused.text
        (issue,) = refused.json()["detail"]["issues"]
        assert issue["code"] == "needs_second_person"
        assert "Old observations" in issue["message"]
    assert await register_rows("SELECT 1 FROM register_observations") == []


@pytest.mark.real_daily_start
async def test_a_draft_that_the_register_has_can_still_be_finished(
    send_client: Client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    with monkeypatch.context() as before:
        before.setattr(observation_date, "DAILY_FROM", observation_date.EARLIEST_ENTRY)
        draft = await save(client)
    again = await client.post(
        OBS_URL,
        json={
            "station_id": "78958",
            "kind": "SYNOP",
            "observed_at": send_tests.OBSERVED.isoformat(),
            "body": {**FULL_ROW, "wind_speed": "20"},
        },
    )
    assert (again.status_code, again.json()["id"]) == (200, draft)


@pytest.mark.parametrize(
    ("at", "now", "refused"),
    [
        ((2026, 12, 31, 23), (2027, 1, 8), True),
        ((2027, 1, 1, 0), (2027, 3, 1), False),  # entered late, but a daily hour
        ((2026, 12, 25, 1), (2027, 1, 1), False),  # too young for the old hours
        ((2026, 12, 25, 0), (2027, 1, 1), True),
    ],
)
@pytest.mark.real_daily_start
def test_every_hour_has_one_place(
    at: tuple[int, int, int, int], now: tuple[int, int, int], refused: bool
) -> None:
    year, month, day, hour = at
    observed, today = (
        datetime(year, month, day, hour, tzinfo=UTC),
        datetime(*now, tzinfo=UTC),
    )
    assert bool(observation_date.before_daily(observed, now=today)) is refused


# --- a correction of an archive record ----------------------------------------------


async def archived(client: httpx.AsyncClient, db_async: AsyncSession) -> dict[str, Any]:
    """An old hour that two people put in the register."""
    assert (await enter(client)).status_code == 204
    (hour,) = await waiting(client)
    await as_staff(db_async)
    await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    return await record_of(client, "historical")


async def record_of(client: httpx.AsyncClient, state: str) -> dict[str, Any]:
    listed = await client.get(OBS_URL, params={"state": state})
    (record,) = listed.json()["observations"]
    return record


async def correct(
    client: httpx.AsyncClient, record: dict[str, Any], **changes: Any
) -> httpx.Response:
    body = {k: v for k, v in record["body"].items() if k not in ("source",)}
    sent = {
        "observation_id": record["id"],
        "updated_at": record["updated_at"],
        "workbook": {**body, "wind_speed": "20"},
        "reason": "Misread the paper",
        **changes,
    }
    return await client.post(f"{URL}/corrections", json=sent)


async def test_a_correction_of_an_archive_record_waits_for_a_second_person(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    corrector = await as_staff(db_async)
    assert (await correct(client, record)).status_code == 204
    # The record stays as it is, and so stays public, until somebody else approves.
    assert await record_of(client, "historical") == record
    (hour,) = await waiting(client)
    assert hour["own"] is True
    assert hour["correction"] == {
        "observation_id": record["id"],
        "reason": "Misread the paper",
        "changes": [
            {
                "field": "wind_speed",
                "before": record["body"]["wind_speed"],
                "after": "20",
            }
        ],
    }
    own = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert own.json()["approved"] == 0
    assert await record_of(client, "historical") == record

    approver = await as_staff(db_async)
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json() == {"approved": 1, "not_approved": []}
    new, old = await register_rows(
        "SELECT * FROM register_observations ORDER BY created_at DESC"
    )
    assert (new["state"], old["state"]) == ("historical", "superseded")
    assert new["body"]["wind_speed"] == "20"
    assert str(new["supersedes_id"]) == str(old["id"]) == record["id"]
    assert (new["actor_id"], new["reviewed_by"]) == (
        str(corrector.id),
        str(approver.id),
    )
    assert old["qc_notes"] == "Misread the paper"
    assert (await db_async.scalars(select(ERegisterSend))).all() == []
    actions = await db_async.scalars(
        select(AuditEntry.action).where(AuditEntry.entity_id == str(new["id"]))
    )
    assert sorted(actions) == ["approve_old_hour", "correct"]


async def test_nobody_corrects_an_archive_record_alone(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    assert record["allowed_actions"] == []
    alone = await client.post(
        f"{OBS_URL}/{record['id']}/correct",
        json={"body": {**record["body"], "wind_speed": "20"}, "reason": "typo"},
    )
    assert alone.status_code == 409
    assert "second person" in alone.json()["detail"]
    assert await record_of(client, "historical") == record


async def test_a_refused_correction_leaves_the_record_and_can_be_sent_again(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    assert (await correct(client, record)).status_code == 204
    twice = await correct(client, record)
    assert twice.status_code == 409
    assert "already waiting" in twice.json()["detail"]
    (hour,) = await waiting(client)
    await as_staff(db_async)
    refused = await client.post(
        f"{URL}/{hour['id']}/refuse", json={"reason": "The paper says 10"}
    )
    assert refused.status_code == 204
    assert await record_of(client, "historical") == record
    assert (await correct(client, record)).status_code == 204


async def test_a_correction_of_values_that_changed_since_is_not_approved(
    send_client: Client, db_async: AsyncSession
) -> None:
    """The importer may refresh its own archive row in place while a correction waits."""
    client, _ = send_client
    record = await archived(client, db_async)
    assert (await correct(client, record)).status_code == 204
    (hour,) = await waiting(client)
    await as_staff(db_async)
    await send_tests.register_exec(
        "UPDATE register_observations SET updated_at = now(),"
        " body = jsonb_set(body, '{air_temp}', '\"0250\"')"
    )
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json()["approved"] == 0
    assert "changed after" in done.json()["not_approved"][0]["reason"]
    kept = await record_of(client, "historical")
    assert (kept["id"], kept["body"]["air_temp"]) == (record["id"], "0250")
    assert [h["id"] for h in await waiting(client)] == [hour["id"]]


async def test_a_review_of_the_record_does_not_undo_a_waiting_correction(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    assert (await correct(client, record)).status_code == 204
    (hour,) = await waiting(client)
    await as_staff(db_async)
    await send_tests.register_exec(
        "UPDATE register_observations SET updated_at = now(), review_outcome = 'reviewed'"
    )
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json()["approved"] == 1, done.text


async def test_a_correction_that_cannot_stand_is_refused(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    body = record["body"]
    answers = {
        "same": await correct(client, record, workbook=body),
        "error": await correct(client, record, workbook={**body, "day": "29"}),
        "reason": await correct(client, record, reason=" "),
        "nul": await correct(client, record, reason="a\x00bc"),
        "stale": await correct(client, record, updated_at="1998-07-01T00:00:00Z"),
        "gone": await correct(client, record, observation_id=str(uuid4())),
    }
    assert {name: answer.status_code for name, answer in answers.items()} == {
        "same": 422,
        "error": 422,
        "reason": 422,
        "nul": 422,
        "stale": 409,
        "gone": 404,
    }
    draft = await save(client)
    recent = await record_of(client, "draft")
    assert recent["id"] == draft
    assert (await correct(client, recent)).status_code == 409
    assert await waiting(client) == []


async def test_a_correction_shows_a_value_that_is_taken_out(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    record = await archived(client, db_async)
    workbook = {**record["body"], "s3_remarks": "Typed on the wrong line"}
    assert (await correct(client, record, workbook=workbook)).status_code == 204
    (hour,) = await waiting(client)
    await as_staff(db_async)
    await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    second = await record_of(client, "historical")
    without = {k: v for k, v in second["body"].items() if k != "s3_remarks"}
    assert (await correct(client, second, workbook=without)).status_code == 204
    (hour,) = await waiting(client)
    assert hour["correction"]["changes"] == [
        {"field": "s3_remarks", "before": "Typed on the wrong line", "after": None}
    ]


# --- a sheet ----------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
async def test_a_sheet_is_checked_then_loaded_then_approved(
    send_client: Client, db_async: AsyncSession, kind: str
) -> None:
    client, _ = send_client
    rows = [
        old_row(),
        old_row(c3=13, c7="10.4"),
        old_row(c3=14, c12=0, c13=0),
        old_row(c3=15),
    ]
    content = as_csv(*rows).encode() if kind == "csv" else xlsx([HEADER, *rows])
    # 15:00 local is 19 UTC: that hour is in the register already.
    at = datetime(1998, 10, 1, 19, tzinfo=UTC)
    await register_insert(client, at)

    checked = await upload(client, content)
    assert checked.status_code == 200, checked.text
    report = checked.json()
    assert (report["month"], report["ready"], report["saved"]) == ("1998-10", 1, False)
    assert {h["row"]: h["status"] for h in report["hours"]} == {
        2: "ready",
        3: "problem",
        4: "not_observed",
        5: "in_register",
    }
    assert sum(gap["hours"] for gap in report["gaps"]) == 744 - 4
    assert await waiting(client, "1998-10-01") == []

    loaded = (await upload(client, content, f"{URL}/sheet")).json()
    assert (loaded["ready"], loaded["saved"]) == (1, True)
    again = (await upload(client, content, f"{URL}/sheet")).json()
    assert again["ready"] == 0
    assert again["hours"][0]["status"] == "waiting"
    (hour,) = await waiting(client, "1998-10-01")
    assert (hour["file_name"], hour["sheet_row"]) == ("october.csv", 2)

    await as_staff(db_async)
    done = await client.post(f"{URL}/approve", json={"ids": [hour["id"]]})
    assert done.json()["approved"] == 1
    listed = await client.get(OBS_URL, params={"state": "historical"})
    (record,) = listed.json()["observations"]
    assert record["body"]["notes"].startswith("Imported from the hourly sheet, row 2")
    assert (await db_async.scalars(select(ERegisterSend))).all() == []


async def register_insert(client: httpx.AsyncClient, at: datetime) -> None:
    """An hour in the register. The date is older than a new reading may be."""
    made = await save(client)
    await send_tests.register_exec(
        "UPDATE register_observations SET observed_at = :at WHERE id = :id",
        at=at,
        id=made,
    )


async def test_a_sheet_of_this_week_is_not_loaded(send_client: Client) -> None:
    client, _ = send_client
    now = datetime.now(UTC) - timedelta(hours=5)
    row = cells(c0=now.year, c1=now.month, c2=now.day, c3=now.hour)
    (hour,) = (await upload(client, as_csv(row))).json()["hours"]
    assert hour["status"] == "problem"
    assert "not_old" in [issue["code"] for issue in hour["issues"]]


async def test_a_file_of_another_layout_says_which_columns_are_missing(
    send_client: Client,
) -> None:
    client, _ = send_client
    for url in (CHECK, f"{URL}/sheet"):
        response = await upload(client, "Date,Rain\n1998-10-01,4\n", url)
        assert response.status_code == 422
        assert "Missing in its first row: YEAR, MONTH, DAY" in response.json()["detail"]


async def test_a_whole_month_loads_and_lists_by_day(send_client: Client) -> None:
    client, _ = send_client
    month = [old_row(c2=d, c3=h) for d in range(1, 32) for h in range(24)]
    loaded = await upload(client, as_csv(*month), f"{URL}/sheet")
    assert loaded.json()["ready"] == 744, loaded.text[:500]
    days = (await client.get(URL)).json()["days"]
    assert len(days) == 31
    assert days[0] == {"day": "1998-10-01", "waiting": 24, "own": 24}
    assert len(await waiting(client, "1998-10-31")) == 24


async def test_only_register_staff_may_use_old_hours(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    stranger = await make_user(db_async)
    app.dependency_overrides[get_browser_or_token_user] = lambda: stranger
    answers = [
        await client.get(URL),
        await enter(client),
        await upload(client, as_csv(old_row())),
        await upload(client, as_csv(old_row()), f"{URL}/sheet"),
        await client.post(f"{URL}/approve", json={"ids": [str(stranger.id)]}),
        await client.post(f"{URL}/{stranger.id}/refuse", json={"reason": "wrong"}),
        await client.post(f"{URL}/{stranger.id}/take-back", json={"reason": "wrong"}),
        await client.post(f"{URL}/corrections", json={}),
    ]
    assert [answer.status_code for answer in answers] == [403] * 8
