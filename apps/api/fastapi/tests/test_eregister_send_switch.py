"""Per-station send switch (#4228): approving records the hour without queuing sends.

Sending stays on by default. During the 78958 parallel run the observers turn it
off so the register does not duplicate reports the existing route still sends.
"""

from collections.abc import AsyncGenerator
from datetime import UTC
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.auth.permissions import DEFAULT_ROLES
from src.eregister import publisher, recorded_only, sends, stations
from src.eregister.models import ERegisterSend
from src.eregister.register import DOMAIN
from src.main import app
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now
from tests import test_eregister_send as send_tests
from tests.factories import assign_role, make_role_with_permission, make_user

send_client = send_tests.send_client
incoming = send_tests.incoming
recipients = send_tests.recipients

KEY = "eregister.stations.sending"
URL = "/api/v1/eregister/stations/78958/sending"
SETTINGS = "/api/v1/eregister/stations/78958/settings"


async def _sends(client: httpx.AsyncClient, observation: str) -> list[dict[str, str]]:
    url = send_tests.qc_url(observation, "sends")
    return (await client.get(url)).json()["sends"]


def test_the_switch_has_its_own_registered_key() -> None:
    assert KEY in {p.key for p in DOMAIN.permissions}
    assert KEY.count(".") == 2
    assert KEY in DEFAULT_ROLES["eregister-qc"][1]
    for role in ("eregister-observer", "eregister-sender"):
        assert KEY not in DEFAULT_ROLES[role][1], role


async def test_sending_is_on_by_default(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    assert (await client.get(SETTINGS)).json()["sends_enabled"] is True


@pytest.mark.usefixtures("incoming", "recipients")
async def test_approving_with_sending_off_records_without_queuing(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, actor = send_client
    off = await client.put(URL, json={"enabled": False})
    assert off.status_code == 200, off.text
    assert off.json()["sends_enabled"] is False
    assert (await client.get(SETTINGS)).json()["sends_enabled"] is False
    observation = await send_tests.save(client)
    accepted = await client.post(send_tests.qc_url(observation, "accept"))
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["state"] == "accepted"
    assert await _sends(client, observation) == []
    entry = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "eregister_station_settings"
            )
        )
    ).one()
    assert entry.actor_user_id == actor.id


@pytest.mark.usefixtures("incoming", "recipients")
async def test_switching_back_on_queues_the_next_approval(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    # These tests save an old hour; here it stands for the next one after the switch.
    monkeypatch.setattr(
        recorded_only, "switched_on_at", AsyncMock(return_value=send_tests.OBSERVED)
    )
    await client.put(URL, json={"enabled": False})
    on = await client.put(URL, json={"enabled": True})
    assert on.json()["sends_enabled"] is True
    observation = await send_tests.save(client)
    await client.post(send_tests.qc_url(observation, "accept"))
    assert {(s["target"], s["status"]) for s in await _sends(client, observation)} == {
        ("wis2", "queued"),
        ("email", "queued"),
    }


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_hand_wis2_send_is_refused_with_the_switch_off(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    """78958 is record only: /publish refuses too, and the refusal is audited."""
    client, _ = send_client
    await client.put(URL, json={"enabled": False})
    observation = await send_tests.save(client, accepted=True)
    refused = await client.post(send_tests.publish_url(observation))
    assert refused.status_code == 409, refused.text
    assert "switched off" in refused.text
    assert [s for s in await _sends(client, observation) if s["target"] == "wis2"] == []
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "eregister_send_refused",
                AuditEntry.entity_id == observation,
            )
        )
    ).all()
    assert len(rows) == 1


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_hand_email_send_is_refused_with_the_switch_off(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    await client.put(URL, json={"enabled": False})
    observation = await send_tests.save(client, accepted=True)
    refused = await client.post(f"/api/v1/eregister/observations/{observation}/email")
    assert refused.status_code == 409, refused.text
    assert "switched off" in refused.text
    assert [
        s for s in await _sends(client, observation) if s["target"] == "email"
    ] == []
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "eregister_send_refused",
                AuditEntry.entity_id == observation,
            )
        )
    ).all()
    assert len(rows) == 1
    await client.put(URL, json={"enabled": True})
    # The hour is from before the switch-on, so a person has to state this.
    again = await client.post(
        f"/api/v1/eregister/observations/{observation}/email",
        json={"old_system_did_not_send": True},
    )
    assert again.status_code in (200, 201, 202), again.text


@pytest.mark.usefixtures("incoming", "recipients")
async def test_a_hand_wis2_send_works_again_when_the_switch_is_back_on(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    await client.put(URL, json={"enabled": False})
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 409
    await client.put(URL, json={"enabled": True})
    queued = await client.post(
        send_tests.publish_url(observation), json={"old_system_did_not_send": True}
    )
    assert queued.status_code in (200, 201, 202), queued.text


async def test_changing_the_switch_needs_its_own_key(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "eregister.stations.manage")
    await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    assert (await client.put(URL, json={"enabled": False})).status_code == 403
    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, KEY)
    await assign_role(db_async, user=holder, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: holder
    assert (await client.put(URL, json={"enabled": False})).status_code == 200


async def test_an_unknown_station_is_404(
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
    response = await client.put(
        "/api/v1/eregister/stations/NOPE/sending", json={"enabled": False}
    )
    assert response.status_code == 404


async def _audit_fails(*_args: object, **_kwargs: object) -> None:
    raise RuntimeError("audit store unavailable")


async def test_a_failed_audit_leaves_the_sending_switch_unchanged(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Audit first: no register change may exist without its audit row (#4263)."""
    client, _ = send_client
    monkeypatch.setattr(stations, "record_sending_change", _audit_fails)
    with pytest.raises(RuntimeError, match="audit store"):
        await client.put(URL, json={"enabled": False})
    assert (await client.get(SETTINGS)).json()["sends_enabled"] is True


async def test_a_failed_audit_leaves_the_station_amounts_unchanged(
    send_client: tuple[httpx.AsyncClient, User], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = send_client
    before = (await client.get(SETTINGS)).json()
    monkeypatch.setattr(stations, "record_change", _audit_fails)
    body = {
        "total_correction_hpa": 9.9,
        "qfe_offset_hpa": 1.1,
        "sea_level_offset_hpa": 2.2,
        "qnh_offset_hpa": 3.3,
    }
    with pytest.raises(RuntimeError, match="audit store"):
        await client.put(SETTINGS, json=body)
    after = (await client.get(SETTINGS)).json()
    assert after["total_correction_hpa"] == before["total_correction_hpa"]


@pytest.fixture
async def register(
    send_client: tuple[httpx.AsyncClient, User], fresh_weather_engine: Engine
) -> AsyncGenerator[AsyncSession]:
    """A second register session, to flip the switch behind the API's back."""
    del send_client  # only for the migrated register database it sets up
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )
    async with AsyncSession(engine, expire_on_commit=False) as value:
        yield value
    await engine.dispose()


async def _switch_off_directly(register: AsyncSession) -> None:
    await register.execute(
        text("UPDATE observations.stations SET sends_enabled = false")
    )
    await register.commit()


@pytest.mark.usefixtures("recipients")
async def test_a_queued_file_is_not_sent_after_the_switch_goes_off(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    assert (await client.put(URL, json={"enabled": False})).status_code == 200
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert (row.status, row.refused_by_policy) == ("failed", True)
    assert "content" not in row.detail
    handled = await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    assert handled == 0
    assert not send_tests.found(incoming, "*.csv")
    audited = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "eregister_send_refused")
        )
    ).all()
    assert len(audited) == 1


@pytest.mark.usefixtures("recipients")
async def test_the_publisher_rechecks_the_switch_before_sending(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    register: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    await _switch_off_directly(register)
    handled = await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings, register=register
    )
    assert handled == 1
    assert not send_tests.found(incoming, "*.csv")
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert (row.status, row.refused_by_policy) == ("failed", True)


@pytest.mark.usefixtures("recipients")
async def test_a_held_file_is_not_released_after_the_switch_goes_off(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    register: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await sends.hold_after_correction(
        db_async,
        station_id=row.station_id,
        observed_at=row.observed_at.replace(tzinfo=UTC),
        superseded_id=row.observation_id,
    )
    await _switch_off_directly(register)
    await sends.release_held_wis2(
        db_async,
        station_id=row.station_id,
        observed_at=row.observed_at.replace(tzinfo=UTC),
        original_id=row.observation_id,
        register=register,
    )
    await db_async.refresh(row)
    assert (row.status, row.refused_by_policy) == ("failed", True)
    assert (
        await publisher.process_due_publications(
            session=db_async, config=sends.wis2box_settings, register=register
        )
        == 0
    )
    assert not send_tests.found(incoming, "*.csv")


@pytest.mark.usefixtures("recipients")
async def test_an_outbox_email_is_not_delivered_after_the_switch_goes_off(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 202
    assert (await client.put(URL, json={"enabled": False})).status_code == 200
    mails = (await db_async.scalars(select(OutboundEmail))).all()
    assert mails
    for mail in mails:
        await db_async.refresh(mail)
        assert mail.status == "skipped"
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert (row.status, row.refused_by_policy) == ("failed", True)


@pytest.mark.usefixtures("recipients")
async def test_turning_off_again_cancels_mail_the_first_time_left_waiting(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def cut_off(*_args: object, **_kwargs: object) -> int:
        return 0

    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 202
    with monkeypatch.context() as patch:
        patch.setattr(sends, "retire_for_switch_off", cut_off)
        assert (await client.put(URL, json={"enabled": False})).status_code == 200
    mail = (await db_async.scalars(select(OutboundEmail))).first()
    assert mail is not None
    await db_async.refresh(mail)
    assert mail.status != "skipped"

    assert (await client.put(URL, json={"enabled": False})).status_code == 200
    await db_async.refresh(mail)
    assert mail.status == "skipped"


@pytest.mark.usefixtures("recipients")
async def test_the_publisher_fails_closed_without_a_register(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202
    monkeypatch.setattr(publisher.register_database, "create_session", lambda: None)
    run = await publisher.run_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    assert (run.handled, run.failed) == (1, 1)
    assert not send_tests.found(incoming, "*.csv")
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert row.status == "queued"
    assert row.next_retry_at is not None
    assert row.last_error == "Could not read the station sending switch"


@pytest.mark.usefixtures("recipients")
async def test_the_publisher_fails_closed_when_the_switch_cannot_be_read(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    register: AsyncSession,
    incoming: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    assert (await client.post(send_tests.publish_url(observation))).status_code == 202

    async def unreadable(*_args: object, **_kwargs: object) -> bool:
        raise OperationalError("select", {}, OSError("register down"))

    monkeypatch.setattr(stations, "sends_enabled", unreadable)
    run = await publisher.run_due_publications(
        session=db_async, config=sends.wis2box_settings, register=register
    )
    assert (run.handled, run.failed) == (1, 1)
    assert not send_tests.found(incoming, "*.csv")
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert row.status == "queued"


@pytest.mark.usefixtures("recipients")
async def test_mail_already_sent_is_not_marked_refused_by_the_sweep(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 202
    for mail in (await db_async.scalars(select(OutboundEmail))).all():
        mail.status = "sent"
        mail.sent_at = utc_now()
    await db_async.commit()
    assert (await client.put(URL, json={"enabled": False})).status_code == 200
    row = (await db_async.scalars(select(ERegisterSend))).one()
    await db_async.refresh(row)
    assert (row.status, row.refused_by_policy) == ("sent", False)
    audited = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "eregister_send_refused")
        )
    ).all()
    assert audited == []


@pytest.mark.usefixtures("incoming", "recipients")
async def test_the_failed_send_sweep_does_not_alert_for_sends_switched_off(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    """Sends retired by the switch are record only by design, not faults (#4288)."""
    from src.eregister import gms_sweeps
    from src.notifications.models import Notification

    client, actor = send_client
    observation = await send_tests.save(client, accepted=True)
    url = f"/api/v1/eregister/observations/{observation}/email"
    assert (await client.post(url)).status_code == 202
    assert (await client.put(URL, json={"enabled": False})).status_code == 200
    rows = (await db_async.scalars(select(ERegisterSend))).all()
    assert rows
    assert {(row.status, row.refused_by_policy) for row in rows} == {("failed", True)}

    assert await gms_sweeps.send_failed(db_async) == 0
    assert (await db_async.scalars(select(Notification))).all() == []
    del actor
