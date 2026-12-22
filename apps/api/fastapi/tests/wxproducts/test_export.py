"""GMS products export (#2906 slice 3): permission, range, formats, audit."""

import csv
import io
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.config import auth_settings
from src.auth.utils import create_access_token
from src.baseline import product_access
from src.utils import export_stream
from src.wxproducts import export
from tests.factories import make_role_with_permission, make_user
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions

URL = "/api/v1/wxproducts/export"
START = datetime(2026, 10, 1, tzinfo=UTC)
END = datetime(2026, 11, 1, tzinfo=UTC)
CSV_HEADER = [
    "product_id",
    "kind",
    "issued_at",
    "revision",
    "action",
    "published_at",
    "forecaster",
    "fields",
]


def params(**extra: str) -> dict[str, str]:
    return {"start": START.isoformat(), "end": END.isoformat(), **extra}


async def _headers(db: AsyncSession, *keys: str) -> dict[str, str]:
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


async def _seed(sessions, db, *, count: int = 3, name: str = "Duty Forecaster") -> None:
    first, _, last = name.partition(" ")
    user = await make_user(db)
    user.first_name, user.last_name = first, last or "X"
    await db.commit()
    user_id = str(user.id)
    async with sessions() as session:
        for index in range(count):
            product = uuid4()
            await session.execute(
                text(
                    "INSERT INTO authored_products (id, kind, draft, revision)"
                    " VALUES (:id, 'marine-forecast', '{}', 2)"
                ),
                {"id": product},
            )
            legacy = index == 0
            for revision, action, actor_id, actor_name in (
                (1, "draft", "secret-id", "Draft Person"),
                (
                    2,
                    "publish",
                    "legacy-id" if legacy else user_id,
                    "a@example.test" if legacy else None,
                ),
            ):
                await session.execute(
                    text(
                        "INSERT INTO authored_product_revisions"
                        " (product_id, revision, action, content, actor_id, actor_name,"
                        "  change_summary, created_at)"
                        " VALUES (:p, :r, :a, CAST(:c AS jsonb), :i, :n, '',"
                        "  :at)"
                    ),
                    {
                        "p": product,
                        "r": revision,
                        "a": action,
                        "c": json.dumps(
                            {"values": {"issuedAt": "2026-10-05T05:00", "wind": "E 15"}}
                        ),
                        "i": actor_id,
                        "n": actor_name,
                        "at": START + timedelta(days=index + 1),
                    },
                )
        # One publication outside the range.
        late = uuid4()
        await session.execute(
            text(
                "INSERT INTO authored_products (id, kind, draft, revision)"
                " VALUES (:id, 'marine-forecast', '{}', 1)"
            ),
            {"id": late},
        )
        await session.execute(
            text(
                "INSERT INTO authored_product_revisions (product_id, revision, action,"
                " content, actor_id, actor_name, change_summary, created_at)"
                " VALUES (:p, 1, 'publish', '{\"values\": {}}', 'x', 'Late', '', :at)"
            ),
            {"p": late, "at": END + timedelta(days=1)},
        )
        await session.commit()


@pytest.fixture
def batch_sessions(weather_sessions, monkeypatch):
    @asynccontextmanager
    async def one():
        async with weather_sessions() as session:
            yield session

    async def allowed(*_args):
        return ["marine-forecast"]

    monkeypatch.setattr(export, "batch_session", one)
    monkeypatch.setattr(product_access, "allowed_kinds", allowed)
    return weather_sessions


@pytest.mark.usefixtures("batch_sessions")
async def test_no_key_is_refused(async_client, db_async):
    headers = await _headers(db_async)
    response = await async_client.get(URL, params=params(), headers=headers)
    assert response.status_code == 403


@pytest.mark.usefixtures("batch_sessions")
async def test_range_over_366_days_is_422(async_client, db_async):
    headers = await _headers(db_async, "wxproducts.products.export")
    response = await async_client.get(
        URL,
        params={
            "start": START.isoformat(),
            "end": (START + timedelta(days=367)).isoformat(),
        },
        headers=headers,
    )
    assert response.status_code == 422
    reversed_range = await async_client.get(
        URL,
        params={"start": END.isoformat(), "end": START.isoformat()},
        headers=headers,
    )
    assert reversed_range.status_code == 422


async def test_csv_header_and_rows_are_stable(async_client, db_async, batch_sessions):
    await _seed(batch_sessions, db_async)
    headers = await _headers(db_async, "wxproducts.products.export")
    response = await async_client.get(URL, params=params(), headers=headers)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    rows = list(csv.reader(io.StringIO(response.text)))
    assert rows[0] == CSV_HEADER
    assert len(rows) == 1 + 3
    # The first row's name was saved as an email address.
    assert rows[1][rows[0].index("forecaster")] == "GMS forecaster"
    body = response.text
    assert "secret-id" not in body
    assert "a@example.test" not in body
    assert "Draft Person" not in body
    assert "Late" not in body
    assert "Duty Forecaster" in body


async def test_json_has_the_same_rows_as_csv(async_client, db_async, batch_sessions):
    await _seed(batch_sessions, db_async, count=4)
    headers = await _headers(db_async, "wxproducts.products.export")
    as_csv = await async_client.get(URL, params=params(format="csv"), headers=headers)
    as_json = await async_client.get(URL, params=params(format="json"), headers=headers)
    csv_rows = list(csv.reader(io.StringIO(as_csv.text)))[1:]
    json_rows = as_json.json()
    assert len(csv_rows) == len(json_rows) == 4
    assert list(json_rows[0]) == CSV_HEADER
    assert json_rows[0]["fields"]["wind"] == "E 15"


async def _audit(db, action):
    return list(
        (
            await db.scalars(
                select(AuditEntry)
                .where(
                    AuditEntry.entity_type == "gms_export",
                    AuditEntry.action == action,
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def test_each_export_writes_a_start_and_a_finish_row(
    async_client, db_async, batch_sessions
):
    await _seed(batch_sessions, db_async)
    headers = await _headers(db_async, "wxproducts.products.export")
    starts = len(await _audit(db_async, "export"))
    response = await async_client.get(URL, params=params(), headers=headers)
    assert response.status_code == 200
    started = await _audit(db_async, "export")
    finished = await _audit(db_async, "export_done")
    assert len(started) == starts + 1
    assert len(finished) == 1
    assert started[-1].entity_id == "wxproducts"
    assert started[-1].actor_user_id is not None
    assert {c["field"]: c["new"] for c in started[-1].changes}["rows"] == 3
    assert started[-1].record_id == finished[0].record_id
    assert {c["field"]: c["new"] for c in finished[0].changes}["rows_sent"] == 3
    # A refused export leaves none.
    await async_client.get(URL, params=params(), headers=await _headers(db_async))
    assert len(await _audit(db_async, "export")) == starts + 1


async def test_a_kind_the_person_may_not_author_is_left_out(
    async_client, db_async, batch_sessions, monkeypatch
):
    await _seed(batch_sessions, db_async)

    async def other(*_args):
        return ["outlook"]

    monkeypatch.setattr(product_access, "allowed_kinds", other)
    headers = await _headers(db_async, "wxproducts.products.export")
    response = await async_client.get(
        URL, params=params(format="json"), headers=headers
    )
    assert response.status_code == 200
    assert response.json() == []


async def test_forecaster_and_email_shaped_text_inside_fields_are_blanked(
    async_client, db_async, batch_sessions
):
    async with batch_sessions() as session:
        product = uuid4()
        await session.execute(
            text(
                "INSERT INTO authored_products (id, kind, draft, revision)"
                " VALUES (:id, 'marine-forecast', '{}', 1)"
            ),
            {"id": product},
        )
        content = {
            "values": {
                "issuedAt": "2026-10-05T05:00",
                "forecaster": "Forecaster Name",
                "remarks": "ask who@example.test now",
                "nested": [{"forecaster": "Other", "note": "x@y.example"}],
                "wind": "=1+1",
            }
        }
        await session.execute(
            text(
                "INSERT INTO authored_product_revisions (product_id, revision, action,"
                " content, actor_id, actor_name, change_summary, created_at)"
                " VALUES (:p, 1, 'publish', CAST(:c AS jsonb), 'x', 'Duty', '', :at)"
            ),
            {"p": product, "c": json.dumps(content), "at": START + timedelta(days=1)},
        )
        await session.commit()
    headers = await _headers(db_async, "wxproducts.products.export")
    as_json = await async_client.get(URL, params=params(format="json"), headers=headers)
    as_csv = await async_client.get(URL, params=params(), headers=headers)
    for body in (as_json.text, as_csv.text):
        assert "Forecaster Name" not in body
        assert "Other" not in body
        assert "@" not in body
    fields = as_json.json()[0]["fields"]
    assert fields["forecaster"] == ""
    assert fields["remarks"] == "ask  now"
    assert fields["nested"][0]["forecaster"] == ""
    assert fields["wind"] == "=1+1"


async def test_a_spreadsheet_formula_in_a_cell_is_neutralised(
    async_client, db_async, batch_sessions
):
    await _seed(batch_sessions, db_async, count=2, name="=HYPERLINK(1)")
    headers = await _headers(db_async, "wxproducts.products.export")
    response = await async_client.get(URL, params=params(), headers=headers)
    cells = [c for row in csv.reader(io.StringIO(response.text)) for c in row]
    assert "'=HYPERLINK(1) X" in cells
    assert "=HYPERLINK(1) X" not in cells


async def test_too_many_rows_is_413_and_audits_nothing(
    async_client, db_async, batch_sessions, monkeypatch
):
    await _seed(batch_sessions, db_async)
    monkeypatch.setattr(export_stream, "MAX_ROWS", 2)
    headers = await _headers(db_async, "wxproducts.products.export")
    starts = len(await _audit(db_async, "export"))
    response = await async_client.get(URL, params=params(), headers=headers)
    assert response.status_code == 413
    assert len(await _audit(db_async, "export")) == starts


async def test_the_cap_holds_inside_the_stream(db_async, batch_sessions):
    kinds = ["marine-forecast"]
    await _seed(batch_sessions, db_async, count=3)
    done: list[int] = []

    async def finished(rows: int) -> None:
        done.append(rows)

    body = export_stream.encode(
        export._batches(START, END, kinds),
        columns=export.COLUMNS,
        export_format=export_stream.ExportFormat.CSV,
        on_complete=finished,
        max_rows=2,
    )
    with pytest.raises(export_stream.ExportTooLargeError):
        _ = [chunk async for chunk in body]
    assert done == []


async def test_a_failed_batch_never_reports_completion(
    db_async, batch_sessions, monkeypatch
):
    await _seed(batch_sessions, db_async)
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
            chunk
            async for chunk in export.stream(
                START,
                END,
                ["marine-forecast"],
                export_stream.ExportFormat.JSON,
                on_complete=finished,
            )
        ]
    assert done == []


def test_gms_lead_holds_the_export_keys():
    from src.auth.permissions import LATE_BUNDLE_KEYS

    assert ("gms-lead", "wxproducts.products.export") in LATE_BUNDLE_KEYS
