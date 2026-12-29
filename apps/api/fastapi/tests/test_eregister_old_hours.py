"""Old hours: typed or loaded from a sheet, approved by a second person, never sent."""

import io
import zipfile
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from xml.sax.saxutils import escape

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.eregister import old_hours, sheet_file
from src.eregister.cl1_import import Cl1FormatError
from src.eregister.models import ERegisterSend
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
                    ref = f"{sheet_file.cl1_import.column_letters(c)}{r}"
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


def test_a_part_that_unpacks_too_large_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sheet_file, "MAX_PART_BYTES", 100)
    with pytest.raises(Cl1FormatError, match="too large"):
        sheet_file.read(xlsx([HEADER, old_row()]))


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
    ]
    assert [answer.status_code for answer in answers] == [403] * 7
