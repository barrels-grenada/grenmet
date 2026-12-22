"""On-site push agents: pairing, heartbeat and revocation (#1314)."""

import asyncio
from collections import Counter
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.organisations import push_agents
from src.organisations.config import organisations_settings
from src.organisations.models import (
    MembershipRole,
    OrganisationStatus,
    PlatformOrganisation,
    PushAgentDevice,
    PushAgentPairingCode,
)
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

URL = "/api/v1/organisations"
CODES = f"{URL}/admin/push-agents/pairing-codes"
DEVICES = f"{URL}/admin/push-agents"
PAIR = f"{URL}/public/push-agents/pairings"
HEARTBEAT = f"{URL}/public/push-agents/heartbeats"


@pytest.fixture(autouse=True)
def push_agents_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(organisations_settings, "ORG_PUSH_AGENTS_ENABLED", True)


async def _setup(db: AsyncSession) -> tuple[dict[str, str], PlatformOrganisation]:
    superuser = await make_user(db, superuser=True)
    owner = await make_user(db)
    org = await make_org(db, "Airport", members=((owner, MembershipRole.OWNER),))
    return headers_for(superuser), org


async def _code(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    org: PlatformOrganisation,
    **extra: Any,
) -> dict[str, Any]:
    response = await client.post(
        CODES,
        headers=headers,
        json={"organisation_id": org.id, "label": "Terminal 1", **extra},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def _pair(client: httpx.AsyncClient, code: str) -> httpx.Response:
    return await client.post(PAIR, json={"code": code, "agent_version": "0.1.0"})


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _paired(
    client: httpx.AsyncClient, headers: dict[str, str], org: PlatformOrganisation
) -> dict[str, Any]:
    code = (await _code(client, headers, org))["code"]
    response = await _pair(client, code)
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def test_pairing_heartbeat_and_listing_store_only_hashes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    assert created["code"].startswith("bpc_")
    stored_code = await db_async.scalar(
        select(PushAgentPairingCode).where(PushAgentPairingCode.id == created["id"])
    )
    assert stored_code is not None
    assert stored_code.code_hash == push_agents.hash_secret(created["code"])
    assert created["code"] not in str(vars(stored_code))

    paired = await _pair(async_client, created["code"])
    assert paired.status_code == 201
    body = paired.json()
    assert body["organisation_id"] == org.id
    assert body["label"] == "Terminal 1"
    assert body["heartbeat_interval_seconds"] == 300
    token = body["device_token"]
    assert token.startswith("bdt_")
    device = await db_async.get(PushAgentDevice, body["device_id"])
    assert device is not None
    assert device.token_hash == push_agents.hash_secret(token)
    assert token not in str(vars(device))

    beat = await async_client.post(
        HEARTBEAT, headers=_bearer(token), json={"agent_version": "0.2.0"}
    )
    assert beat.status_code == 200, beat.text
    assert beat.json()["device_id"] == body["device_id"]

    listed = await async_client.get(
        DEVICES, headers=headers, params={"organisation_id": org.id}
    )
    assert listed.status_code == 200
    [row] = listed.json()["data"]
    assert row["id"] == body["device_id"]
    assert row["last_heartbeat_at"] is not None
    assert row["agent_version"] == "0.2.0"
    assert row["token_prefix"] == token.split("_")[1]
    assert token not in listed.text


async def test_a_used_code_is_refused_and_makes_no_second_device(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    code = (await _code(async_client, headers, org))["code"]
    assert (await _pair(async_client, code)).status_code == 201
    again = await _pair(async_client, code)
    assert again.status_code == 409
    assert "already been used" in again.json()["detail"]
    count = await db_async.scalar(
        select(func.count())
        .select_from(PushAgentDevice)
        .where(PushAgentDevice.organisation_id == org.id)
    )
    assert count == 1


async def test_two_concurrent_exchanges_of_one_code_make_one_device(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    code = (await _code(async_client, headers, org))["code"]
    first, second = await asyncio.gather(
        _pair(async_client, code), _pair(async_client, code)
    )
    assert sorted([first.status_code, second.status_code]) == [201, 409]


async def test_an_expired_code_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    await db_async.execute(
        update(PushAgentPairingCode)
        .where(PushAgentPairingCode.id == created["id"])
        .values(expires_at=utc_now() - timedelta(seconds=1))
    )
    await db_async.commit()
    response = await _pair(async_client, created["code"])
    assert response.status_code == 410
    assert "expired" in response.json()["detail"]


@pytest.mark.parametrize(
    "code", ["bpc_not-a-real-code", "nonsense", "bpc_", "bpc_" + "x" * 200]
)
async def test_an_unknown_or_malformed_code_is_401(
    async_client: httpx.AsyncClient, db_async: AsyncSession, code: str
) -> None:
    await _setup(db_async)
    response = await async_client.post(PAIR, json={"code": code[:128]})
    assert response.status_code == 401


async def test_code_lifetime_is_bounded(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    for minutes in (4, 2881):
        response = await async_client.post(
            CODES,
            headers=headers,
            json={
                "organisation_id": org.id,
                "label": "T",
                "expires_in_minutes": minutes,
            },
        )
        assert response.status_code == 422
    created = await _code(async_client, headers, org, expires_in_minutes=2880)
    row = await db_async.get(PushAgentPairingCode, created["id"])
    assert row is not None
    assert row.expires_at - row.created_at <= timedelta(hours=48, seconds=5)


async def test_a_revoked_device_is_refused_at_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    token = paired["device_token"]
    revoked = await async_client.post(
        f"{DEVICES}/{paired['device_id']}/revoke", headers=headers
    )
    assert revoked.status_code == 200
    first_revoked_at = revoked.json()["revoked_at"]
    assert first_revoked_at
    beat = await async_client.post(HEARTBEAT, headers=_bearer(token), json={})
    assert beat.status_code == 401
    again = await async_client.post(
        f"{DEVICES}/{paired['device_id']}/revoke", headers=headers
    )
    assert again.status_code == 200
    assert again.json()["revoked_at"] == first_revoked_at
    missing = await async_client.post(f"{DEVICES}/dev_nope/revoke", headers=headers)
    assert missing.status_code == 404


async def test_an_expired_device_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    await db_async.execute(
        update(PushAgentDevice)
        .where(PushAgentDevice.id == paired["device_id"])
        .values(expires_at=utc_now() - timedelta(seconds=1))
    )
    await db_async.commit()
    beat = await async_client.post(
        HEARTBEAT, headers=_bearer(paired["device_token"]), json={}
    )
    assert beat.status_code == 401


async def test_other_credentials_are_not_device_tokens(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    token = paired["device_token"]
    tampered = token[:-2] + ("AA" if not token.endswith("AA") else "BB")
    for presented in (
        {},
        headers,
        _bearer("bk_00000000_wipay-test-api-key-01"),
        _bearer(tampered),
        {"Authorization": token},
    ):
        beat = await async_client.post(HEARTBEAT, headers=presented, json={})
        assert beat.status_code == 401, presented


async def test_a_suspended_organisation_cannot_pair_or_beat(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    code = (await _code(async_client, headers, org))["code"]
    await db_async.execute(
        update(PlatformOrganisation)
        .where(PlatformOrganisation.id == org.id)
        .values(status=OrganisationStatus.SUSPENDED.value)
    )
    await db_async.commit()
    assert (await _pair(async_client, code)).status_code == 403
    unspent = await db_async.scalar(
        select(PushAgentPairingCode.used_at).where(
            PushAgentPairingCode.code_hash == push_agents.hash_secret(code)
        )
    )
    assert unspent is None
    beat = await async_client.post(
        HEARTBEAT, headers=_bearer(paired["device_token"]), json={}
    )
    assert beat.status_code == 403
    refused = await async_client.post(
        CODES, headers=headers, json={"organisation_id": org.id, "label": "T"}
    )
    assert refused.status_code == 403


async def test_unknown_organisation_is_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, _org = await _setup(db_async)
    response = await async_client.post(
        CODES, headers=headers, json={"organisation_id": "org_nope", "label": "T"}
    )
    assert response.status_code == 404


async def test_admin_routes_need_the_keys(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    owner = await make_user(db_async)
    plain = headers_for(owner)
    assert (
        await async_client.post(
            CODES, headers=plain, json={"organisation_id": org.id, "label": "T"}
        )
    ).status_code == 403
    assert (await async_client.get(DEVICES, headers=plain)).status_code == 403
    assert (
        await async_client.post(
            f"{DEVICES}/{paired['device_id']}/revoke", headers=plain
        )
    ).status_code == 403
    assert (await async_client.get(DEVICES)).status_code == 401


async def test_switched_off_hides_pairing_but_revocation_still_works(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    code = (await _code(async_client, headers, org))["code"]
    monkeypatch.setattr(organisations_settings, "ORG_PUSH_AGENTS_ENABLED", False)
    assert (
        await async_client.post(
            CODES, headers=headers, json={"organisation_id": org.id, "label": "T"}
        )
    ).status_code == 404
    assert (await _pair(async_client, code)).status_code == 404
    beat = await async_client.post(
        HEARTBEAT, headers=_bearer(paired["device_token"]), json={}
    )
    assert beat.status_code == 404
    assert (await async_client.get(DEVICES, headers=headers)).status_code == 200
    revoked = await async_client.post(
        f"{DEVICES}/{paired['device_id']}/revoke", headers=headers
    )
    assert revoked.status_code == 200


async def test_pairing_is_rate_limited(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    await _setup(db_async)
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(_counting_hit())
    codes = [
        (await async_client.post(PAIR, json={"code": "bpc_guess"})).status_code
        for _ in range(11)
    ]
    assert codes[:10] == [401] * 10
    assert codes[10] == 429


def _counting_hit() -> Callable[..., bool]:
    """A limiter ``hit`` that counts per bucket and enforces the declared amount."""
    counts: Counter[tuple[object, ...]] = Counter()

    def hit(item: Any, *identifiers: object, **_kwargs: object) -> bool:
        counts[(str(item), *identifiers)] += 1
        allowed: int = item.amount
        return counts[(str(item), *identifiers)] <= allowed

    return hit


async def test_bad_heartbeat_tokens_are_rate_limited_per_address(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    await _setup(db_async)
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(_counting_hit())
    bad = _bearer("bdt_00000000_not-a-real-device-token")
    codes = [
        (await async_client.post(HEARTBEAT, headers=bad, json={})).status_code
        for _ in range(121)
    ]
    assert codes[:120] == [401] * 120
    assert codes[120] == 429


async def test_heartbeat_is_rate_limited_per_device(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Callable[..., None],
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    monkeypatch.setattr(limiter, "enabled", True)
    patch_limiter_hit(_counting_hit())
    token = _bearer(paired["device_token"])
    codes = [
        (await async_client.post(HEARTBEAT, headers=token, json={})).status_code
        for _ in range(7)
    ]
    assert codes[:6] == [200] * 6
    assert codes[6] == 429


async def test_pairing_and_revocation_are_audited_without_secrets(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    paired = (await _pair(async_client, created["code"])).json()
    await async_client.post(HEARTBEAT, headers=_bearer(paired["device_token"]), json={})
    await async_client.post(f"{DEVICES}/{paired['device_id']}/revoke", headers=headers)
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type.in_(
                    (
                        "organisation_push_agent_pairing_code",
                        "organisation_push_agent_device",
                    )
                ),
                AuditEntry.entity_id == org.id,
            )
        )
    ).all()
    seen = {(e.record_type, e.record_id, e.action) for e in entries}
    assert ("organisation_push_agent_pairing_code", created["id"], "create") in seen
    assert ("organisation_push_agent_pairing_code", created["id"], "update") in seen
    assert ("organisation_push_agent_device", paired["device_id"], "create") in seen
    assert ("organisation_push_agent_device", paired["device_id"], "update") in seen
    dump = " ".join(str(e.changes) for e in entries)
    for secret in ("code_hash", "token_hash", "last_heartbeat_at"):
        assert secret not in dump
    assert created["code"] not in dump
    assert paired["device_token"] not in dump


async def _cancel(
    client: httpx.AsyncClient, headers: dict[str, str], code_id: str
) -> httpx.Response:
    return await client.post(f"{CODES}/{code_id}/cancel", headers=headers)


async def _unused(
    client: httpx.AsyncClient, headers: dict[str, str], org: PlatformOrganisation
) -> list[str]:
    response = await client.get(
        CODES, headers=headers, params={"organisation_id": org.id}
    )
    assert response.status_code == 200, response.text
    return [row["id"] for row in response.json()["data"]]


async def test_a_cancelled_code_is_refused_and_leaves_the_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    listed = await async_client.get(CODES, headers=headers)
    assert created["code"] not in listed.text
    assert "code_hash" not in listed.text
    assert await _unused(async_client, headers, org) == [created["id"]]

    first = await _cancel(async_client, headers, created["id"])
    assert first.status_code == 200, first.text
    again = await _cancel(async_client, headers, created["id"])
    assert again.status_code == 200
    assert again.json()["cancelled_at"] == first.json()["cancelled_at"]

    refused = await _pair(async_client, created["code"])
    assert refused.status_code == 410
    assert "cancelled" in refused.json()["detail"]
    assert await _unused(async_client, headers, org) == []
    assert await db_async.scalar(select(func.count(PushAgentDevice.id))) == 0

    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_id == created["id"], AuditEntry.action == "update"
            )
        )
    ).all()
    [entry] = entries
    assert "cancelled_at" in str(entry.changes)
    assert created["code"] not in str(entry.changes)


async def test_used_and_expired_codes_are_not_listed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    used = await _code(async_client, headers, org)
    assert (await _pair(async_client, used["code"])).status_code == 201
    expired = await _code(async_client, headers, org)
    await db_async.execute(
        update(PushAgentPairingCode)
        .where(PushAgentPairingCode.id == expired["id"])
        .values(expires_at=utc_now() - timedelta(minutes=1))
    )
    await db_async.commit()
    assert await _unused(async_client, headers, org) == []
    late = await _cancel(async_client, headers, used["id"])
    assert late.status_code == 409
    assert (await _cancel(async_client, headers, "pair_nope")).status_code == 404


async def test_cancelling_needs_the_pair_key_and_works_while_off(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    plain = headers_for(await make_user(db_async))
    assert (await _cancel(async_client, plain, created["id"])).status_code == 403
    assert (await async_client.get(CODES, headers=plain)).status_code == 403
    assert (await async_client.get(CODES)).status_code == 401
    assert await _unused(async_client, headers, org) == [created["id"]]

    monkeypatch.setattr(organisations_settings, "ORG_PUSH_AGENTS_ENABLED", False)
    assert (await _cancel(async_client, headers, created["id"])).status_code == 200
