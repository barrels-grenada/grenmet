"""Register export (#2906 slice 3): permission, range, formats, audit."""

import csv
import io
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.utils import create_access_token
from src.eregister import export
from src.eregister.dependencies import get_session
from src.main import app
from src.rate_limit import limiter
from src.utils import export_stream
from tests import test_eregister_send as send_tests
from tests.factories import make_role_with_permission, make_user
from tests.test_eregister_send import register_exec

send_client = send_tests.send_client

URL = "/api/v1/eregister/export"
START = datetime(2026, 10, 1, tzinfo=UTC)
END = datetime(2026, 11, 1, tzinfo=UTC)
CSV_HEADER = [
    "id",
    "station_id",
    "station_name",
    "kind",
    "observed_at",
    "state",
    "reviewed_at",
    "fields",
]


def params(**extra: str) -> dict[str, str]:
    return {"start": START.isoformat(), "end": END.isoformat(), **extra}


@pytest.fixture
def batches(monkeypatch):
    @asynccontextmanager
    async def one():
        async with asynccontextmanager(app.dependency_overrides[get_session])() as s:
            yield s

    monkeypatch.setattr(export, "batch_session", one)


async def _seed(
    count: int = 3, station: str = "78958", body: dict | None = None
) -> None:
    for index in range(count):
        await register_exec(
            "INSERT INTO register_observations (id, station_id, kind, observed_at,"
            " body, state, actor_id) VALUES (:id, :station, 'SYNOP', :at,"
            " CAST(:body AS jsonb), 'accepted', 'secret-id')",
            id=uuid4(),
            station=station,
            at=START + timedelta(hours=index + 1),
            body=json.dumps(body or {"air_temp": "30.0", "observer_initials": "AB"}),
        )
    await register_exec(
        "INSERT INTO register_observations (id, station_id, kind, observed_at, body,"
        " state, actor_id) VALUES (:id, :station, 'SYNOP', :at, CAST('{}' AS jsonb),"
        " 'accepted', 'x')",
        id=uuid4(),
        station=station,
        at=END + timedelta(hours=1),
    )


async def _seed_other_states() -> None:
    for offset, state in enumerate(
        ("draft", "qc_pending", "rejected", "superseded", "historical")
    ):
        await register_exec(
            "INSERT INTO register_observations (id, station_id, kind, observed_at,"
            " body, state, actor_id) VALUES (:id, '78958', 'SYNOP', :at,"
            " CAST('{}' AS jsonb), CAST(:state AS register_state), 'x')",
            id=uuid4(),
            at=START + timedelta(days=2, minutes=offset),
            state=state,
        )


async def _as_holder(db: AsyncSession, *keys: str) -> dict[str, str]:
    """Drop the superuser override; sign in as a user holding only ``keys``."""
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


async def _audit_rows(db: AsyncSession) -> list[AuditEntry]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.entity_type == "gms_export",
                    AuditEntry.entity_id == "eregister",
                    AuditEntry.action == "export",
                )
            )
        ).all()
    )


@pytest.mark.usefixtures("batches")
async def test_no_key_is_refused(send_client, db_async):
    client, _ = send_client
    headers = await _as_holder(db_async, "eregister.observe")
    response = await client.get(URL, params=params(), headers=headers)
    assert response.status_code == 403
    assert await _audit_rows(db_async) == []


@pytest.mark.usefixtures("batches")
async def test_range_over_366_days_is_422(send_client, db_async):
    client, _ = send_client
    headers = await _as_holder(db_async, "eregister.observations.export")
    response = await client.get(
        URL,
        params={
            "start": START.isoformat(),
            "end": (START + timedelta(days=367)).isoformat(),
        },
        headers=headers,
    )
    assert response.status_code == 422


@pytest.mark.usefixtures("batches")
async def test_csv_and_json_agree_and_drop_personal_entries(send_client, db_async):
    client, _ = send_client
    await _seed(3)
    headers = await _as_holder(db_async, "eregister.observations.export")
    as_csv = await client.get(URL, params=params(), headers=headers)
    as_json = await client.get(URL, params=params(format="json"), headers=headers)
    assert as_csv.status_code == as_json.status_code == 200
    rows = list(csv.reader(io.StringIO(as_csv.text)))
    assert rows[0] == CSV_HEADER
    assert len(rows) - 1 == len(as_json.json()) == 3
    assert "secret-id" not in as_csv.text + as_json.text
    assert "observer_initials" not in as_csv.text + as_json.text
    assert as_json.json()[0]["fields"] == {"air_temp": "30.0"}


@pytest.mark.usefixtures("batches")
async def test_station_filter_and_one_audit_row_per_export(send_client, db_async):
    client, _ = send_client
    await _seed(2, station="78958")
    await _seed(1, station="78954")
    headers = await _as_holder(db_async, "eregister.observations.export")
    response = await client.get(
        URL, params=params(format="json", station_id="78954"), headers=headers
    )
    assert len(response.json()) == 1
    rows = await _audit_rows(db_async)
    assert len(rows) == 1
    fields = {c["field"]: c["new"] for c in rows[0].changes}
    assert fields["rows"] == 1
    assert fields["station_id"] == "78954"
    assert rows[0].actor_user_id is not None


async def _actions(db, action):
    return list(
        (
            await db.scalars(
                select(AuditEntry)
                .where(
                    AuditEntry.entity_type == "gms_export",
                    AuditEntry.entity_id == "eregister",
                    AuditEntry.action == action,
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


@pytest.mark.usefixtures("batches")
async def test_only_accepted_observations_leave(send_client, db_async):
    client, _ = send_client
    await _seed(2)
    await _seed_other_states()
    headers = await _as_holder(db_async, "eregister.observations.export")
    rows = (await client.get(URL, params=params(format="json"), headers=headers)).json()
    assert len(rows) == 2
    assert {r["state"] for r in rows} == {"accepted"}


@pytest.mark.usefixtures("batches")
async def test_free_text_and_email_shaped_entries_are_dropped(send_client, db_async):
    client, _ = send_client
    await _seed(
        1,
        body={
            "air_temp": "30.0",
            "notes": "FREE NOTE",
            "s3_remarks": "FREE REMARK",
            "s3_special_phenomena": "FREE SPECIAL",
            "s5_national": "FREE NATIONAL",
            "other": "contact me@example.test",
        },
    )
    headers = await _as_holder(db_async, "eregister.observations.export")
    text = (await client.get(URL, params=params(format="json"), headers=headers)).text
    assert "FREE" not in text
    assert "@" not in text
    assert "air_temp" in text


@pytest.mark.usefixtures("batches")
async def test_start_and_finish_rows_share_one_export(send_client, db_async):
    client, _ = send_client
    await _seed(2)
    headers = await _as_holder(db_async, "eregister.observations.export")
    await client.get(URL, params=params(), headers=headers)
    (start,) = await _actions(db_async, "export")
    (done,) = await _actions(db_async, "export_done")
    assert start.record_id == done.record_id
    assert {c["field"]: c["new"] for c in done.changes}["rows_sent"] == 2


@pytest.mark.usefixtures("batches")
async def test_too_many_rows_is_413(send_client, db_async, monkeypatch):
    client, _ = send_client
    await _seed(3)
    monkeypatch.setattr(export_stream, "MAX_ROWS", 2)
    headers = await _as_holder(db_async, "eregister.observations.export")
    response = await client.get(URL, params=params(), headers=headers)
    assert response.status_code == 413
    assert await _actions(db_async, "export") == []


@pytest.mark.usefixtures("send_client")
@pytest.mark.usefixtures("batches")
async def test_the_cap_holds_inside_the_stream():
    await _seed(3)
    done: list[int] = []

    async def finished(rows: int) -> None:
        done.append(rows)

    body = export_stream.encode(
        export._batches(START, END, None),
        columns=export.COLUMNS,
        export_format=export_stream.ExportFormat.JSON,
        on_complete=finished,
        max_rows=2,
    )
    with pytest.raises(export_stream.ExportTooLargeError):
        _ = [chunk async for chunk in body]
    assert done == []


@pytest.mark.usefixtures("send_client")
@pytest.mark.usefixtures("batches")
async def test_a_failed_batch_never_reports_completion(monkeypatch):
    await _seed(1)
    done: list[int] = []

    async def finished(rows: int) -> None:
        done.append(rows)

    @asynccontextmanager
    async def broken():
        raise RuntimeError("database gone")
        yield

    monkeypatch.setattr(export, "batch_session", broken)
    with pytest.raises(RuntimeError):
        _ = [
            c
            async for c in export.stream(
                START, END, None, export_stream.ExportFormat.CSV, on_complete=finished
            )
        ]
    assert done == []


@pytest.mark.usefixtures("batches")
async def test_a_spreadsheet_formula_in_a_cell_is_neutralised(send_client, db_async):
    client, _ = send_client
    await _seed(1)
    await register_exec("UPDATE register_observations SET station_name = '=SUM(1)'")
    headers = await _as_holder(db_async, "eregister.observations.export")
    text = (await client.get(URL, params=params(), headers=headers)).text
    cells = list(csv.reader(io.StringIO(text)))[1]
    assert "'=SUM(1)" in cells
    assert "=SUM(1)" not in cells


@pytest.mark.usefixtures("batches")
async def test_the_export_is_rate_limited(send_client, db_async, monkeypatch):
    client, _ = send_client
    headers = await _as_holder(db_async, "eregister.observations.export")
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    codes = [
        (await client.get(URL, params=params(), headers=headers)).status_code
        for _ in range(7)
    ]
    assert 429 in codes


def test_gms_lead_holds_the_export_key():
    from src.auth.permissions import LATE_BUNDLE_KEYS

    assert ("gms-lead", "eregister.observations.export") in LATE_BUNDLE_KEYS


@pytest.mark.usefixtures("batches")
async def test_personal_entries_nested_under_workbook_are_dropped(
    send_client, db_async
):
    client, _ = send_client
    await _seed(
        1,
        body={
            "air_temp": "30.0",
            "workbook": {
                "pressure": "1012.0",
                "observer_initials": "NESTEDINITIALS",
                "s3_remarks": "NESTEDREMARK",
                "notes": "NESTEDNOTE",
                "metar_text": "NESTEDMETAR",
                "inner": [{"s5_national": "NESTEDLIST", "ok": "1"}],
                "observerInitials": "NESTEDCAMEL",
                "OBSERVER_INITIALS": "NESTEDUPPER",
                "s3-remarks": "NESTEDDASH",
                "Metar_Text": "NESTEDMIXED",
            },
        },
    )
    headers = await _as_holder(db_async, "eregister.observations.export")
    for fmt in ("json", "csv"):
        text = (await client.get(URL, params=params(format=fmt), headers=headers)).text
        assert "NESTED" not in text
        assert "observer_initials" not in text.lower()
        assert "observerinitials" not in text.lower()
        assert "1012.0" in text
