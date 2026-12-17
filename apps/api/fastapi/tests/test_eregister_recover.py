"""Check and recover one missing hour (#1309, second slice)."""

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.database import async_session_factory
from src.eregister import missing_hours, recover
from src.eregister.models import ERegisterSend
from src.main import app
from tests import test_eregister_send as send_tests
from tests.factories import make_role_with_permission, make_user

send_client = send_tests.send_client
incoming = send_tests.incoming

Client = tuple[httpx.AsyncClient, User]
URL = "/api/v1/eregister/org/missing-hours/recover"
KEY = "eregister.missing_hours.recover"
HOUR = send_tests.OBSERVED


def body(hour: datetime = HOUR, station: str = "78958") -> dict[str, str]:
    return {"station_id": station, "hour": hour.isoformat()}


async def sends_count(db: AsyncSession) -> int:
    return int(await db.scalar(select(func.count()).select_from(ERegisterSend)) or 0)


async def audit_outcomes(db: AsyncSession) -> list[str]:
    db.expire_all()
    rows = await db.scalars(
        select(AuditEntry)
        .where(AuditEntry.entity_type == recover.AUDIT_ENTITY)
        .order_by(AuditEntry.created_at)
    )
    return [
        str(change["new"])
        for entry in rows
        for change in entry.changes
        if change["field"] == "outcome"
    ]


@pytest.mark.usefixtures("incoming")
async def test_an_accepted_hour_is_queued_once_and_a_repeat_changes_nothing(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)

    first = await client.post(URL, json=body())
    assert first.status_code == 200, first.text
    data = first.json()
    assert data["outcome"] == "queued"
    assert data["observation_id"] == observation
    assert data["send_id"]
    assert first.headers["cache-control"] == "private, no-store"
    assert await sends_count(db_async) == 1

    again = await client.post(URL, json=body())
    assert again.status_code == 200, again.text
    assert again.json()["outcome"] == "already_sent"
    assert await sends_count(db_async) == 1
    assert await audit_outcomes(db_async) == ["queued", "already_sent"]


@pytest.mark.usefixtures("incoming")
async def test_an_hour_with_no_record_finds_nothing_and_is_audited(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    response = await client.post(URL, json=body(HOUR + timedelta(hours=1)))
    assert response.status_code == 200, response.text
    assert response.json()["outcome"] == "nothing_found"
    assert response.json()["send_id"] is None
    assert await sends_count(db_async) == 0
    assert await audit_outcomes(db_async) == ["nothing_found"]


@pytest.mark.usefixtures("incoming")
async def test_a_draft_is_not_recovered(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    await send_tests.save(client)
    response = await client.post(URL, json=body())
    assert response.status_code == 200, response.text
    assert response.json()["outcome"] == "not_accepted"
    assert response.json()["observation_state"] in {"draft", "qc_pending"}
    assert await sends_count(db_async) == 0


@pytest.mark.usefixtures("incoming")
async def test_a_second_check_of_the_station_is_busy_until_the_first_ends(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    await send_tests.save(client, accepted=True)
    async with async_session_factory() as holder:
        await recover.take_station_lock(holder, "78958")
        busy = await client.post(URL, json=body())
        assert busy.status_code == 409, busy.text
        assert "already running" in busy.json()["detail"]
        # Another station is not held up.
        other = await client.post(URL, json=body(station="99999"))
        assert other.status_code == 404
        await holder.rollback()
    assert await sends_count(db_async) == 0
    free = await client.post(URL, json=body())
    assert free.status_code == 200, free.text
    assert free.json()["outcome"] == "queued"


async def test_the_hour_and_station_are_checked(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    future = (datetime.now(UTC) + timedelta(hours=3)).replace(
        minute=0, second=0, microsecond=0
    )
    for payload, status in (
        (body(HOUR + timedelta(minutes=30)), 422),
        (body(future), 422),
        (body(station="99999"), 404),
        ({"station_id": "78958"}, 422),
        ({"station_id": "bad id", "hour": HOUR.isoformat()}, 422),
    ):
        response = await client.post(URL, json=payload)
        assert response.status_code == status, (payload, response.text)
    assert await sends_count(db_async) == 0


async def test_an_hour_older_than_31_days_is_refused(
    send_client: Client,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#4285: recover reaches back no further than the missing-hours window."""
    client, _ = send_client
    await send_tests.save(client, accepted=True)
    monkeypatch.setattr(
        missing_hours, "_now", lambda: HOUR + timedelta(days=31, minutes=1)
    )
    refused = await client.post(URL, json=body())
    assert refused.status_code == 422, refused.text
    assert await sends_count(db_async) == 0
    assert await audit_outcomes(db_async) == []


async def test_the_action_needs_its_own_key(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    for keys in (
        (),
        ("eregister.missing_hours.read", "eregister.observations.publish"),
    ):
        app.dependency_overrides.pop(get_browser_or_token_user, None)
        user = await make_user(db_async)
        if keys:
            role, _ = await make_role_with_permission(db_async, *keys)
            user.roles = [role]
            await db_async.commit()
        token = create_access_token(
            user.id,
            expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        )
        response = await client.post(
            URL, json=body(), headers={"Authorization": f"Bearer {token}"}
        )
        assert response.status_code == 403
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert (await client.post(URL, json=body())).status_code == 401
