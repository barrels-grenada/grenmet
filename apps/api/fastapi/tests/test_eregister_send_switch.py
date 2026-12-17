"""Per-station send switch (#4228): approving records the hour without queuing sends.

Sending stays on by default. During the 78958 parallel run the observers turn it
off so the register does not duplicate reports the existing route still sends.
"""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.auth.permissions import DEFAULT_ROLES
from src.eregister import stations
from src.eregister.register import DOMAIN
from src.main import app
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
    send_client: tuple[httpx.AsyncClient, User],
) -> None:
    client, _ = send_client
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
    again = await client.post(f"/api/v1/eregister/observations/{observation}/email")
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
    queued = await client.post(send_tests.publish_url(observation))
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
