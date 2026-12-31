"""An impossible observation date is refused when a reading is entered.

The form and the import scripts all save through ``entries.create``, and a correction
through ``entries.correct``. Readings here are made up.
"""

import argparse
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from scripts import import_cl1_synop
from src.auth.models import User
from src.eregister import cl1_import, entries, observation_date
from src.eregister.dependencies import get_session
from src.eregister.schemas import RegisterObservationCreate
from src.main import app
from tests import test_eregister_cl1_import as cl1_tests
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
Client = tuple[httpx.AsyncClient, User]

VALIDATE_URL = f"{send_tests.OBS_URL}/validate-synop"
NOW = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
CODE = observation_date.CODE


def _iso(moment: datetime) -> str:
    return moment.isoformat()


async def _saved_count() -> int:
    [row] = await send_tests.register_rows(
        "SELECT count(*) AS n FROM register_observations"
    )
    return int(row["n"])


@asynccontextmanager
async def _register() -> AsyncGenerator[AsyncSession]:
    async with asynccontextmanager(app.dependency_overrides[get_session])() as value:
        yield value


async def _load(
    db_async: AsyncSession, user: User, observed_at: datetime, *, archive: bool
) -> dict[str, Any]:
    """Save the way the archive importer does."""
    async with _register() as register:
        saved, _created = await entries.create(
            register=register,
            app_session=db_async,
            data=RegisterObservationCreate(
                station_id="78958",
                kind="SYNOP",
                observed_at=observed_at,
                body={
                    **send_tests.FULL_ROW,
                    "day": f"{observed_at:%d}",
                    "time_utc": f"{observed_at:%H}",
                },
            ),
            user=user,
            state="historical" if archive else "draft",
        )
    return saved


# --- the rule -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("moment", "archive", "refused"),
    [
        (NOW, False, False),
        (NOW + timedelta(hours=1), False, False),
        (NOW + timedelta(hours=1, seconds=1), False, True),
        (NOW + timedelta(hours=1, seconds=1), True, True),
        (datetime(2000, 1, 1, tzinfo=UTC), False, False),
        (datetime(1999, 12, 31, 23, 59, tzinfo=UTC), False, True),
        (datetime(1999, 12, 31, 23, 59, tzinfo=UTC), True, False),
        (datetime(1984, 1, 1, tzinfo=UTC), True, False),
        (datetime(1983, 12, 31, 23, 59, tzinfo=UTC), True, True),
    ],
)
def test_the_limits_of_a_possible_date(
    moment: datetime, archive: bool, refused: bool
) -> None:
    issues = observation_date.check(moment, now=NOW, archive=archive)
    assert [issue.code for issue in issues] == ([CODE] if refused else [])
    for issue in issues:
        assert (issue.field, issue.severity) == ("day", "error")
        assert f"{moment:%Y-%m-%d %H:%M} UTC" in issue.message


@pytest.mark.parametrize(
    ("ago", "shown"),
    [
        (timedelta(minutes=-30), None),
        (timedelta(hours=19, minutes=59), None),
        # The day before was typed, ten minutes before the hour.
        (timedelta(hours=23, minutes=50), "1 day ago"),
        # 0100 was typed at 22:30 on the last day of the month.
        (timedelta(days=30, hours=22, minutes=30), "31 days ago"),
    ],
)
def test_an_hour_long_past_gets_a_note(ago: timedelta, shown: str | None) -> None:
    notes = observation_date.long_past(NOW - ago, now=NOW)
    if shown is None:
        assert notes == []
        return
    [note] = notes
    assert (note.field, note.severity) == ("day", "warning")
    assert shown in note.message
    assert f"{NOW - ago:%Y-%m-%d %H:%M} UTC" in note.message


# --- the form and the API -------------------------------------------------------


@pytest.mark.parametrize("year", ["2062", "1926", "0206", "0001"])
async def test_a_mistyped_year_is_refused_with_the_date_in_the_message(
    send_client: Client, year: str
) -> None:
    client, _ = send_client
    observed_at = f"{year}-03-30T12:00:00Z"
    response = await client.post(
        send_tests.OBS_URL, json=send_tests.record(observed_at=observed_at)
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert [(i["field"], i["code"]) for i in detail["issues"]] == [("day", CODE)]
    assert f"{year}-03-30 12:00 UTC" in detail["message"]
    assert await _saved_count() == 0


@pytest.mark.parametrize(
    "observed_at", ["0001-01-01T00:00:00+04:00", "9999-12-31T23:00:00-04:00"]
)
async def test_the_ends_of_the_calendar_are_refused_not_server_errors(
    send_client: Client, observed_at: str
) -> None:
    client, _ = send_client
    saved = await client.post(
        send_tests.OBS_URL, json=send_tests.record(observed_at=observed_at)
    )
    assert saved.status_code == 422, saved.text
    checked = await client.post(
        VALIDATE_URL,
        json={"workbook": send_tests.FULL_ROW, "observed_at": observed_at},
    )
    assert checked.status_code == 200, checked.text
    assert checked.json()["valid"] is False


@pytest.mark.parametrize("kind", ["METAR", "SPECI"])
async def test_every_kind_of_report_is_checked(send_client: Client, kind: str) -> None:
    client, _ = send_client
    for observed_at in (_iso(datetime.now(UTC) + timedelta(hours=2)), "1926-03-30T12Z"):
        response = await client.post(
            send_tests.OBS_URL,
            json=send_tests.record(kind=kind, observed_at=observed_at, body={}),
        )
        assert response.status_code == 422, response.text
    assert await _saved_count() == 0


async def test_a_report_keyed_just_before_the_hour_is_saved(
    send_client: Client,
) -> None:
    """The form dates a report up to an hour ahead; the API takes the same."""
    client, _ = send_client
    soon = _iso(datetime.now(UTC) + timedelta(minutes=50))
    response = await client.post(
        send_tests.OBS_URL,
        json=send_tests.record(kind="METAR", observed_at=soon, body={}),
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize("year", ["2062", "1990", "1926", "0001"])
async def test_the_check_before_saving_says_the_same(
    send_client: Client, year: str
) -> None:
    client, _ = send_client
    response = await client.post(
        VALIDATE_URL,
        json={
            "workbook": send_tests.FULL_ROW,
            "observed_at": f"{year}-03-30T12:00:00Z",
        },
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["valid"] is False
    assert CODE in [issue["code"] for issue in result["issues"]]


@pytest.mark.parametrize(
    ("days", "correction", "noted"),
    [(30, False, True), (30, True, False), (0, False, False)],
)
async def test_the_check_before_saving_notes_an_hour_long_past(
    send_client: Client, days: int, correction: bool, noted: bool
) -> None:
    """A note and no refusal: a missed hour is keyed late from paper."""
    client, _ = send_client
    moment = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    moment -= timedelta(days=days)
    response = await client.post(
        VALIDATE_URL,
        json={
            "workbook": {
                **send_tests.FULL_ROW,
                "day": f"{moment:%d}",
                "time_utc": f"{moment:%H}",
            },
            "observed_at": _iso(moment),
            "is_correction": correction,
        },
    )
    assert response.status_code == 200, response.text
    found = {i["code"]: i["severity"] for i in response.json()["issues"]}
    assert found.get(observation_date.LONG_PAST) == ("warning" if noted else None)


@pytest.mark.parametrize(
    ("hours", "note"),
    [
        (0, None),
        (19, None),
        (20, "Entered 1 day after its hour"),
        (31 * 24, "Entered 31 days after its hour"),
    ],
)
async def test_the_review_list_notes_an_entry_made_long_after_its_hour(
    send_client: Client, hours: int, note: str | None
) -> None:
    """By the time it was entered, so the note does not come while an entry waits."""
    client, _ = send_client
    observation = await send_tests.save(client)

    async def noted() -> list[str]:
        answer = await client.get(send_tests.OBS_URL, params={"kind": "SYNOP"})
        assert answer.status_code == 200, answer.text
        [row] = [o for o in answer.json()["observations"] if o["id"] == observation]
        return [
            issue["message"]
            for issue in row["issues"]
            if (issue["field"], issue["code"], issue["severity"])
            == ("day", observation_date.LONG_PAST, "warning")
        ]

    await send_tests.register_exec(
        "UPDATE register_observations SET created_at = :entered",
        entered=send_tests.OBSERVED + timedelta(hours=hours),
    )
    found = await noted()
    assert [message.split(",")[0] for message in found] == ([note] if note else [])

    # Nobody decides about the date of an approved entry or of a correction here.
    await send_tests.set_state(observation, "accepted")
    assert await noted() == []
    corrected = await client.post(
        send_tests.qc_url(observation, "correct"),
        json={"body": {**send_tests.FULL_ROW, "source": "eregister-workbook"}},
    )
    assert corrected.status_code == 201, corrected.text
    observation = corrected.json()["id"]
    assert await noted() == []


async def test_the_check_before_saving_still_takes_a_time_without_a_zone(
    send_client: Client,
) -> None:
    client, _ = send_client
    for year, refused in (("2026", False), ("2062", True)):
        response = await client.post(
            VALIDATE_URL,
            json={
                "workbook": send_tests.FULL_ROW,
                "observed_at": f"{year}-03-30T12:00:00",
            },
        )
        assert response.status_code == 200, response.text
        codes = [issue["code"] for issue in response.json()["issues"]]
        assert (CODE in codes) is refused


# --- archive loads and corrections ----------------------------------------------


async def test_an_archive_load_takes_an_older_year_and_an_entry_does_not(
    send_client: Client, db_async: AsyncSession
) -> None:
    _client, user = send_client
    old = datetime(1990, 3, 30, 12, tzinfo=UTC)
    with pytest.raises(HTTPException, match="1990-03-30 12:00 UTC"):
        await _load(db_async, user, old, archive=False)
    assert (await _load(db_async, user, old, archive=True))["state"] == "historical"


@pytest.mark.parametrize("year", [1926, 2062])
async def test_an_archive_load_still_refuses_an_impossible_year(
    send_client: Client, db_async: AsyncSession, year: int
) -> None:
    _client, user = send_client
    with pytest.raises(HTTPException, match=str(year)):
        await _load(db_async, user, datetime(year, 3, 30, 12, tzinfo=UTC), archive=True)
    assert await _saved_count() == 0


@pytest.mark.parametrize(("year", "refused"), [(1990, False), (1926, True)])
async def test_the_check_before_a_correction_uses_the_archive_limit(
    send_client: Client, year: int, refused: bool
) -> None:
    client, _ = send_client
    response = await client.post(
        VALIDATE_URL,
        json={
            "workbook": send_tests.FULL_ROW,
            "observed_at": f"{year}-03-30T12:00:00Z",
            "is_correction": True,
        },
    )
    assert response.status_code == 200, response.text
    codes = [issue["code"] for issue in response.json()["issues"]]
    assert (CODE in codes) is refused


def test_the_refusal_of_an_early_hour_says_when_it_can_be_saved() -> None:
    """The form dates an hour up to 12 hours early, so the date itself can be right."""
    hour = datetime(2027, 1, 1, tzinfo=UTC)
    [early] = observation_date.check(hour, now=datetime(2026, 12, 31, 20, tzinfo=UTC))
    assert "It can be saved from 2026-12-31 23:00 UTC" in early.message
    assert (
        observation_date.check(hour, now=datetime(2026, 12, 31, 23, tzinfo=UTC)) == []
    )
    [old] = observation_date.check(
        datetime(1990, 1, 1, tzinfo=UTC), now=datetime(2026, 12, 31, tzinfo=UTC)
    )
    assert "It can be saved from" not in old.message


@pytest.mark.parametrize(
    ("historical", "status"), [(True, "ready"), (False, "blocked")]
)
async def test_the_import_script_passes_the_archive_choice_to_the_preview(
    monkeypatch: pytest.MonkeyPatch, historical: bool, status: str
) -> None:
    seen: list[cl1_import.HourReport] = []
    monkeypatch.setattr(import_cl1_synop.database, "create_session", lambda: None)
    monkeypatch.setattr(import_cl1_synop, "summary", seen.extend)
    await import_cl1_synop.run(
        argparse.Namespace(
            utc_offset_hours=4, historical=historical, report=None, apply=False
        ),
        [(2, cl1_tests.cells(c0=1990))],
    )
    assert [report.status for report in seen] == [status]


async def test_an_old_archive_record_can_still_be_corrected(
    send_client: Client, db_async: AsyncSession
) -> None:
    """A correction keeps the date, and the archive limit applies to it."""
    client, user = send_client
    saved = await _load(
        db_async, user, datetime(1990, 3, 30, 12, tzinfo=UTC), archive=True
    )
    # By a second person, who approves it (``test_eregister_old_hours``).
    corrected = await client.post(
        "/api/v1/eregister/org/old-hours/corrections",
        json={
            "observation_id": str(saved["id"]),
            "updated_at": saved["updated_at"].isoformat(),
            "workbook": {**send_tests.FULL_ROW, "air_temp": "0290"},
            "reason": "typo",
        },
    )
    assert corrected.status_code == 204, corrected.text


async def test_correcting_a_reading_with_an_impossible_date_says_to_enter_it_again(
    send_client: Client, db_async: AsyncSession
) -> None:
    """A correction keeps the date, so it would save an impossible one again."""
    client, user = send_client
    saved = await _load(
        db_async, user, datetime(2026, 3, 30, 12, tzinfo=UTC), archive=False
    )
    async with _register() as register:
        await register.execute(
            text("UPDATE register_observations SET observed_at = :at"),
            {"at": datetime(2062, 3, 30, 12, tzinfo=UTC)},
        )
        await register.commit()
    refused = await client.post(
        send_tests.qc_url(str(saved["id"]), "correct"),
        json={"body": send_tests.FULL_ROW, "reason": "typo"},
    )
    assert refused.status_code == 422, refused.text
    assert observation_date.ENTER_AGAIN in refused.json()["detail"]["message"]
    assert await _saved_count() == 1


@pytest.mark.parametrize(
    ("year", "archive", "status"),
    [
        (2026, False, "ready"),
        (2062, False, "blocked"),
        (2062, True, "blocked"),
        (1990, False, "blocked"),
        (1990, True, "ready"),
    ],
)
def test_the_sheet_preview_blocks_a_row_with_an_impossible_year(
    year: int, archive: bool, status: str
) -> None:
    """The year comes from the sheet, so this is where a mistyped one would enter."""
    (report,) = cl1_import.check_sheet(
        [(2, cl1_tests.cells(c0=year))], cl1_tests.AMOUNTS, archive=archive
    )
    assert report.status == status
    codes = [issue.code for issue in report.errors]
    assert codes == ([CODE] if status == "blocked" else [])
    assert all("Check the year" in issue.message for issue in report.errors)
