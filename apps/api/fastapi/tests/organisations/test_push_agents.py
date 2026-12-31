"""On-site push agents: pairing, heartbeat and revocation (#1314)."""

import asyncio
import logging
import os
from collections import Counter
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from fastapi import Request
from sqlalchemy import Connection, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.config import settings
from src.organisations import push_agents, push_agents_router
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
from tests.database_target import require_owned_database
from tests.factories import make_user
from tests.migration_rehearsal import history_turn
from tests.organisations.support import headers_for, make_org
from tests.utils.lock_waits import wait_until_blocked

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
    "code",
    [
        "bpc_not-a-real-code",
        "bpcs_not-a-real-code",
        "nonsense",
        "bpc_",
        "bpcs_",
        "bpcx_unknown-kind",
        "bpc_" + "x" * 200,
    ],
)
async def test_an_unknown_or_malformed_code_is_401(
    async_client: httpx.AsyncClient, db_async: AsyncSession, code: str
) -> None:
    await _setup(db_async)
    response = await async_client.post(PAIR, json={"code": code[:128]})
    assert response.status_code == 401


async def test_an_older_release_refuses_a_code_with_a_purpose_without_spending_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    def older_looks_like_code(value: str) -> bool:
        return value.startswith("bpc_") and 4 < len(value) <= 128

    headers, org = await _setup(db_async)
    plain = (await _code(async_client, headers, org))["code"]
    bound = (
        await _code(
            async_client, headers, org, purpose="station_readings", binding_id="AWS-1"
        )
    )["code"]
    assert older_looks_like_code(plain)
    assert not older_looks_like_code(bound)
    # After the step forward again it still works, with its station.
    paired = await _pair(async_client, bound)
    assert paired.status_code == 201
    assert paired.json()["binding_id"] == "AWS-1"


async def test_a_code_for_something_else_than_the_agent_needs_stays_unused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    needs = {
        "purpose": "station_readings",
        "organisation_id": org.id,
        "binding_id": "AWS-1",
    }
    bound = {"purpose": "station_readings", "binding_id": "AWS-1"}
    plain = (await _code(async_client, headers, org))["code"]
    station = (await _code(async_client, headers, org, **bound))["code"]
    for code, wanted in (
        (plain, {"purpose": "station_readings"}),
        (station, {**needs, "binding_id": "AWS-2"}),
        (station, {**needs, "organisation_id": "org_other"}),
    ):
        refused = await async_client.post(PAIR, json={"code": code, **wanted})
        assert refused.status_code == 412, refused.text
        assert "not used" in refused.json()["detail"]
    assert await db_async.scalar(select(func.count(PushAgentDevice.id))) == 0
    assert (await _pair(async_client, plain)).status_code == 201
    paired = await async_client.post(PAIR, json={"code": station, **needs})
    assert paired.status_code == 201, paired.text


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


async def test_equipment_migration_round_trip(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    unbound_code = await _code(async_client, headers, org)
    unbound_device = await _paired(async_client, headers, org)
    binding = {"purpose": "station_readings", "binding_id": "station-1"}
    bound_code = await _code(async_client, headers, org, **binding)
    issued = await _code(async_client, headers, org, **binding)
    paired = await _pair(async_client, issued["code"])
    assert paired.status_code == 201, paired.text
    require_owned_database(settings.POSTGRES_DB, os.environ)

    def round_trip(connection: Connection) -> None:
        revision = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(
            "orgpushpurpose20261223"
        )
        assert revision is not None
        # Keep the prepared statement's result type stable across schema changes.
        code = text(
            "SELECT to_jsonb(c) FROM org.push_agent_pairing_code c WHERE id = :id"
        ).bindparams(id=unbound_code["id"])
        device = text(
            "SELECT to_jsonb(d) FROM org.push_agent_device d WHERE id = :id"
        ).bindparams(id=unbound_device["device_id"])
        empty_binding = {"purpose": None, "binding_id": None}
        added = {
            code: {**empty_binding, "cancelled_at": None},
            device: {
                **empty_binding,
                "last_upload_at": None,
                "pending_count": None,
                "oldest_pending_at": None,
            },
        }
        before = {q: connection.execute(q).scalar_one() for q in added}
        with Operations.context(MigrationContext.configure(connection)):
            revision.module.downgrade()
            for query, fields in added.items():
                old = connection.execute(query).scalar_one()
                assert old.keys().isdisjoint(fields)
                assert old | fields == before[query]
            revision.module.upgrade()
            for query in added:
                assert connection.execute(query).scalar_one() == before[query]

    with history_turn():
        await (await db_async.connection()).run_sync(round_trip)
        await db_async.commit()

    assert (await _pair(async_client, bound_code["code"])).status_code == 410
    upload = await async_client.post(
        "/api/v1/eregister/public/station-readings/station-1",
        headers=_bearer(paired.json()["device_token"]),
    )
    assert upload.status_code == 401

    assert (await _pair(async_client, unbound_code["code"])).status_code == 201
    beat = await async_client.post(
        HEARTBEAT, headers=_bearer(unbound_device["device_token"]), json={}
    )
    assert beat.status_code == 200


async def test_only_the_issuer_sets_the_device_binding(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger=push_agents.__name__)
    headers, org = await _setup(db_async)
    binding = {"purpose": "station_readings", "binding_id": "station-1"}
    for invalid in (
        {"purpose": "station_readings"},
        {"binding_id": "station-1"},
        {**binding, "purpose": "unknown"},
        {**binding, "binding_id": " "},
        {**binding, "binding_id": "invalid\x00id"},
        {**binding, "binding_id": "station 1"},
        {**binding, "binding_id": "../station"},
        {**binding, "binding_id": "s" * 65},
    ):
        response = await async_client.post(
            CODES,
            headers=headers,
            json={"organisation_id": org.id, "label": "Device", **invalid},
        )
        assert response.status_code == 422

    created = await _code(async_client, headers, org, **binding)
    code = created["code"]
    # A device cannot ask for another binding: only the issuer sets it.
    other = {"purpose": "station_readings", "binding_id": "station-2"}
    refused = await async_client.post(PAIR, json={"code": code, **other})
    assert refused.status_code == 412
    paired = await _pair(async_client, code)
    assert paired.status_code == 201
    assert (await _pair(async_client, code)).status_code == 409
    beat = await async_client.post(
        HEARTBEAT,
        headers=_bearer(paired.json()["device_token"]),
        json=other,
    )
    assert beat.status_code == 200
    listed = await async_client.get(DEVICES, headers=headers)
    [device] = listed.json()["data"]
    for row in (created, paired.json(), device):
        assert row["purpose"] == binding["purpose"]
        assert row["binding_id"] == binding["binding_id"]
    used = await async_client.post(f"{CODES}/{created['id']}/cancel", headers=headers)
    assert used.status_code == 409
    assert code not in used.text
    for record in caplog.records:
        for secret in (code, paired.json()["device_token"]):
            assert secret not in str(vars(record))
            assert push_agents.hash_secret(secret) not in str(vars(record))


async def test_only_open_codes_are_listed_without_secrets(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    await _paired(async_client, headers, org)
    expired = await _code(async_client, headers, org)
    await db_async.execute(
        update(PushAgentPairingCode)
        .where(PushAgentPairingCode.id == expired["id"])
        .values(expires_at=utc_now() - timedelta(minutes=1))
    )
    await db_async.commit()
    await _code(async_client, headers, await make_org(db_async, "Other"))
    issuer = await make_user(db_async, superuser=True)
    created = await _code(
        async_client,
        headers_for(issuer),
        org,
        purpose="station_readings",
        binding_id="station-1",
    )
    legacy = await _code(async_client, headers, org)
    params = {"organisation_id": org.id, "page": 2, "size": 1}
    response = await async_client.get(CODES, headers=headers, params=params)
    assert response.status_code == 200
    page = response.json()
    assert (page["count"], page["page"], page["size"]) == (2, 2, 1)
    [row] = page["data"]
    assert row["id"] == created["id"]
    assert row["label"] == created["label"]
    assert row["purpose"] == "station_readings"
    assert row["binding_id"] == "station-1"
    assert row["created_by_user_id"] == str(issuer.id)
    assert row["expires_at"] == created["expires_at"]
    assert "code" not in row
    assert "code_hash" not in row
    assert created["code"] not in response.text
    assert push_agents.hash_secret(created["code"]) not in response.text
    assert (await _pair(async_client, legacy["code"])).status_code == 201


async def test_cancel_once_is_audited_and_prevents_pairing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger=push_agents.__name__)
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    admin = await make_user(db_async, superuser=True)
    cancel = f"{CODES}/{created['id']}/cancel"
    first = await async_client.post(cancel, headers=headers_for(admin))
    assert first.status_code == 200
    assert first.json()["cancelled_at"]
    again = await async_client.post(cancel, headers=headers)
    assert again.status_code == 200
    assert again.json() == first.json()
    assert (await async_client.get(CODES, headers=headers)).json()["count"] == 0
    refused = await _pair(async_client, created["code"])
    assert refused.status_code == 410
    # The release before this one refuses a code only when it is used or expired.
    row = await db_async.get(
        PushAgentPairingCode, created["id"], populate_existing=True
    )
    assert row is not None
    assert row.used_at is None
    assert row.expires_at == row.cancelled_at <= utc_now()
    missing = await async_client.post(f"{CODES}/unknown/cancel", headers=headers)
    assert missing.status_code == 404

    [entry] = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "organisation_push_agent_pairing_code",
                AuditEntry.record_id == created["id"],
                AuditEntry.action == "update",
            )
        )
    ).all()
    assert entry.actor_user_id == admin.id
    assert {change["field"] for change in entry.changes} == {
        "cancelled_at",
        "expires_at",
    }
    logs = " ".join(str(vars(record)) for record in caplog.records)
    for result in (first.text, refused.text, str(entry.changes), logs):
        assert created["code"] not in result
        assert push_agents.hash_secret(created["code"]) not in result


async def test_cancelling_an_expired_code_keeps_its_own_expiry(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    expired = utc_now() - timedelta(minutes=1)
    await db_async.execute(
        update(PushAgentPairingCode)
        .where(PushAgentPairingCode.id == created["id"])
        .values(expires_at=expired)
    )
    await db_async.commit()
    response = await async_client.post(
        f"{CODES}/{created['id']}/cancel", headers=headers
    )
    assert response.status_code == 200
    row = await db_async.get(
        PushAgentPairingCode, created["id"], populate_existing=True
    )
    assert row is not None
    assert row.cancelled_at is not None
    assert row.expires_at == expired


async def test_pair_and_cancel_wait_on_the_same_code_and_only_one_wins(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    code_id = created["id"]
    # Each request has its own session. Hold both at the code row before racing.
    await db_async.get(PushAgentPairingCode, code_id, with_for_update=True)
    async with asyncio.TaskGroup() as tasks:
        pair = tasks.create_task(_pair(async_client, created["code"]))
        cancel = tasks.create_task(
            async_client.post(f"{CODES}/{code_id}/cancel", headers=headers)
        )
        await wait_until_blocked(count=2)
        await db_async.commit()
    outcome = (pair.result().status_code, cancel.result().status_code)
    assert outcome in {(201, 409), (410, 200)}
    row = await db_async.get(PushAgentPairingCode, code_id, populate_existing=True)
    assert row is not None
    assert (row.used_at is not None) == (outcome[0] == 201)
    assert (row.cancelled_at is not None) == (outcome[1] == 200)
    devices = await db_async.scalar(
        select(func.count()).where(PushAgentDevice.pairing_code_id == code_id)
    )
    assert devices == (1 if row.used_at else 0)


async def test_code_list_and_cancel_require_permission_and_feature(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers, org = await _setup(db_async)
    created = await _code(async_client, headers, org)
    cancel = f"{CODES}/{created['id']}/cancel"
    plain = headers_for(await make_user(db_async))
    assert (await async_client.get(CODES, headers=plain)).status_code == 403
    assert (await async_client.post(cancel, headers=plain)).status_code == 403
    monkeypatch.setattr(organisations_settings, "ORG_PUSH_AGENTS_ENABLED", False)
    assert (await async_client.get(CODES, headers=headers)).status_code == 404
    assert (await async_client.post(cancel, headers=headers)).status_code == 404


async def test_unbound_device_reports_backlog_and_omitted_fields_stay_put(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    assert paired["purpose"] is None
    assert paired["binding_id"] is None
    token = _bearer(paired["device_token"])
    [before] = (await async_client.get(DEVICES, headers=headers)).json()["data"]
    assert before["pending_count"] is None
    assert before["oldest_pending_at"] is None
    for body in (
        {"pending_count": 1_000_000, "oldest_pending_at": "2025-01-01T10:00:00-04:00"},
        {},
    ):
        beat = await async_client.post(HEARTBEAT, headers=token, json=body)
        assert beat.status_code == 200
    [row] = (await async_client.get(DEVICES, headers=headers)).json()["data"]
    assert row["purpose"] is None
    assert row["binding_id"] is None
    assert row["pending_count"] == 1_000_000
    assert row["oldest_pending_at"] == "2025-01-01T14:00:00Z"
    assert row["last_upload_at"] is None
    cleared = await async_client.post(
        HEARTBEAT, headers=token, json={"pending_count": 0, "oldest_pending_at": None}
    )
    assert cleared.status_code == 200
    [row] = (await async_client.get(DEVICES, headers=headers)).json()["data"]
    assert row["pending_count"] == 0
    assert row["oldest_pending_at"] is None


@pytest.fixture
def held_heartbeat(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[asyncio.Event, asyncio.Event]:
    """Holds the first heartbeat up in its device limit, after its token was accepted.

    The first event says that it waits there, the second lets it go on."""
    waiting, go_on = asyncio.Event(), asyncio.Event()
    within_limit = push_agents_router._within_limit

    async def hold(request: Request, device_id: str | None) -> bool:
        if device_id is not None and not waiting.is_set():
            waiting.set()
            await go_on.wait()
        return await within_limit(request, device_id)

    monkeypatch.setattr(push_agents_router, "_within_limit", hold)
    return waiting, go_on


async def test_an_older_heartbeat_that_is_held_up_is_accepted_and_changes_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    held_heartbeat: tuple[asyncio.Event, asyncio.Event],
) -> None:
    waiting, go_on = held_heartbeat
    headers, org = await _setup(db_async)
    token = _bearer((await _paired(async_client, headers, org))["device_token"])
    old = {
        "pending_count": 9,
        "oldest_pending_at": "2025-01-01T12:00:00Z",
        "agent_version": "0.2.0",
    }
    new = {"pending_count": 2, "agent_version": "0.3.0"}
    async with asyncio.timeout(20), asyncio.TaskGroup() as tasks:
        older = tasks.create_task(async_client.post(HEARTBEAT, headers=token, json=old))
        await waiting.wait()
        older_arrived_before = utc_now()
        newer = await async_client.post(HEARTBEAT, headers=token, json=new)
        go_on_at = utc_now()
        go_on.set()
    assert newer.status_code == 200, newer.text
    assert older.result().status_code == 200, older.result().text
    listed = await async_client.get(
        DEVICES, headers=headers, params={"organisation_id": org.id}
    )
    [row] = listed.json()["data"]
    assert row["pending_count"] == 2
    assert row["oldest_pending_at"] is None
    assert row["agent_version"] == "0.3.0"
    stored = await db_async.scalar(select(PushAgentDevice.last_heartbeat_at))
    assert stored is not None
    assert older_arrived_before <= stored <= go_on_at


async def test_a_heartbeat_whose_device_expires_while_it_is_held_up_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    held_heartbeat: tuple[asyncio.Event, asyncio.Event],
) -> None:
    waiting, go_on = held_heartbeat
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    async with asyncio.timeout(20), asyncio.TaskGroup() as tasks:
        beat = tasks.create_task(
            async_client.post(
                HEARTBEAT, headers=_bearer(paired["device_token"]), json={}
            )
        )
        await waiting.wait()
        # After it arrived, before it is stored.
        await db_async.execute(
            update(PushAgentDevice)
            .where(PushAgentDevice.id == paired["device_id"])
            .values(expires_at=utc_now())
        )
        await db_async.commit()
        go_on.set()
    assert beat.result().status_code == 401
    stored = await db_async.scalar(select(PushAgentDevice.last_heartbeat_at))
    assert stored is None


async def test_heartbeat_validates_backlog_and_ignores_upload_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers, org = await _setup(db_async)
    paired = await _paired(async_client, headers, org)
    token = _bearer(paired["device_token"])
    for invalid in (
        {"pending_count": -1},
        {"pending_count": 1_000_001},
        {"pending_count": True},
        {"oldest_pending_at": 1},
        {"oldest_pending_at": "2025-01-01T12:00:00"},
        {"oldest_pending_at": "2025-01-01T1200001234567Z"},
        {"oldest_pending_at": "2025-01-01T12:00:00-03:60"},
        {"oldest_pending_at": "0001-01-01T12:00:00Z"},
        {"oldest_pending_at": "1999-12-31T23:59:59Z"},
        {"oldest_pending_at": (utc_now() + timedelta(minutes=11)).isoformat() + "Z"},
    ):
        response = await async_client.post(HEARTBEAT, headers=token, json=invalid)
        assert response.status_code == 422
        assert paired["device_token"] not in response.text
    edge = (utc_now() + timedelta(minutes=10)).isoformat() + "Z"
    response = await async_client.post(
        HEARTBEAT,
        headers=token,
        json={"oldest_pending_at": edge, "last_upload_at": "2025-01-01T12:00:00Z"},
    )
    assert response.status_code == 200
    # The body stays open to unknown fields; only an accepted upload sets this time.
    stored = await db_async.scalar(select(PushAgentDevice.last_upload_at))
    assert stored is None
