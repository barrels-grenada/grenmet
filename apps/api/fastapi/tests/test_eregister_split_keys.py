"""eRegister actions split from broad keys have their own keys (#3424, B3-B5).

Each action needs its own key and no longer accepts the key it was split from, so
an organisation can take one action away from a role without the others. The
migration ``eregistersplits20261212`` copies every new key to each role holding a
key it was split from, so nobody gains or loses access on deploy.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.auth.permissions import DEFAULT_ROLES
from src.eregister.register import DOMAIN
from src.main import app
from tests import test_eregister_send as send_tests
from tests.eregister_split_keys import SPLIT_FROM, keys_after_split
from tests.factories import assign_role, make_role_with_permission, make_user


def test_every_default_role_holding_an_old_key_holds_the_new_one() -> None:
    for new, sources in SPLIT_FROM.items():
        for name, (_description, keys) in DEFAULT_ROLES.items():
            if set(sources) & set(keys):
                assert new in keys, (name, new)


def test_the_eregister_roles_hold_the_split_keys() -> None:
    for name in ("eregister-observer", "eregister-sender", "eregister-qc"):
        keys = DEFAULT_ROLES[name][1]
        assert set(keys) == set(keys_after_split(*keys)), name
    assert "eregister.bufr.override" in DEFAULT_ROLES["eregister-qc"][1]
    assert "eregister.bufr.override" not in DEFAULT_ROLES["eregister-sender"][1]
    assert "eregister.observations.email" not in DEFAULT_ROLES["eregister-observer"][1]


def test_new_keys_are_registered_and_copy_risk_and_entitlement() -> None:
    by_key = {p.key: p for p in DOMAIN.permissions}
    for new, sources in SPLIT_FROM.items():
        assert new in by_key, new
        for old in sources:
            assert by_key[new].risk == by_key[old].risk, new
            assert by_key[new].entitlement_key == by_key[old].entitlement_key, new
            assert by_key[new].binding == by_key[old].binding, new


# --- routes ------------------------------------------------------------------

send_client = send_tests.send_client

STATION = "SPLIT-{}"


def _request(key: str) -> tuple[str, str, dict[str, Any] | None]:
    """(method, path, json) for the one action ``key`` guards, on a missing record."""
    missing = uuid.uuid4()
    observation = f"/api/v1/eregister/observations/{missing}"
    requests: dict[str, tuple[str, str, dict[str, Any] | None]] = {
        "eregister.bufr.override": (
            "POST",
            f"{observation}/bufr-override",
            {"reason": "checked against the paper register"},
        ),
        "eregister.stations.manage": (
            "PATCH",
            f"/api/v1/eregister/stations/{STATION.format(missing.hex[:8])}",
            {"name": "Renamed"},
        ),
        "eregister.observations.accept": ("POST", f"{observation}/accept", None),
        "eregister.observations.reject": (
            "POST",
            f"{observation}/reject",
            {"reason": "bad reading"},
        ),
        "eregister.observations.reopen": (
            "POST",
            f"{observation}/reopen",
            {"reason": "recheck it"},
        ),
        "eregister.observations.review": (
            "POST",
            f"{observation}/review",
            {"outcome": "reviewed"},
        ),
        "eregister.observations.correct": (
            "POST",
            f"{observation}/correct",
            {"body": {"source": "eregister-workbook"}},
        ),
        "eregister.observations.email": ("POST", f"{observation}/email", None),
        "eregister.observations.publish": ("POST", f"{observation}/publish", None),
    }
    return requests[key]


async def _holder(db_async: AsyncSession, *keys: str) -> User:
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, *keys)
    await assign_role(db_async, user=person, role=role)
    app.dependency_overrides[get_browser_or_token_user] = lambda: person
    return person


async def _status(client: httpx.AsyncClient, key: str) -> int:
    method, path, body = _request(key)
    response = await client.request(method, path, json=body)
    return response.status_code


@pytest.mark.parametrize("new_key", sorted(SPLIT_FROM))
async def test_the_old_key_alone_is_refused_and_the_new_key_alone_passes(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    new_key: str,
) -> None:
    client, _ = send_client
    for old in SPLIT_FROM[new_key]:
        await _holder(db_async, old)
        assert await _status(client, new_key) == 403, (old, new_key)
    await _holder(db_async, new_key)
    # Past the permission check: refused on the missing record instead.
    assert await _status(client, new_key) != 403, new_key


@pytest.mark.parametrize("new_key", sorted(SPLIT_FROM))
async def test_old_holders_keep_access_after_the_copy(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    new_key: str,
) -> None:
    client, _ = send_client
    for old in SPLIT_FROM[new_key]:
        await _holder(db_async, *keys_after_split(old))
        assert await _status(client, new_key) != 403, (old, new_key)


async def test_a_single_new_key_allows_only_its_own_action(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    await _holder(db_async, "eregister.observations.accept")
    for other in SPLIT_FROM:
        if other != "eregister.observations.accept":
            assert await _status(client, other) == 403, other
    # Nor the register itself: reading needs observe, qc or send.
    assert (await client.get("/api/v1/eregister/observations")).status_code == 403


async def test_adding_a_station_needs_the_stations_key(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    station = {"station_id": "SPLIT-ADD", "source_kind": "automatic"}
    settings = {
        "total_correction_hpa": None,
        "qfe_offset_hpa": None,
        "sea_level_offset_hpa": None,
        "qnh_offset_hpa": None,
    }
    await _holder(db_async, "eregister.qc")
    assert (
        await client.post("/api/v1/eregister/stations", json=station)
    ).status_code == 403
    assert (
        await client.put("/api/v1/eregister/stations/78958/settings", json=settings)
    ).status_code == 403
    await _holder(db_async, "eregister.stations.manage")
    added = await client.post("/api/v1/eregister/stations", json=station)
    assert added.status_code == 201, added.text
    assert (
        await client.put("/api/v1/eregister/stations/SPLIT-ADD/settings", json=settings)
    ).status_code != 403


async def test_review_day_needs_its_own_key(
    send_client: tuple[httpx.AsyncClient, User], db_async: AsyncSession
) -> None:
    client, _ = send_client
    body = {"station_id": "78958", "date": "2026-03-30", "outcome": "reviewed"}
    url = "/api/v1/eregister/observations/review-day"
    # Observer, sender, qc and the per-record review key alone are all refused.
    for key in (
        "eregister.observe",
        "eregister.send",
        "eregister.qc",
        "eregister.observations.review",
    ):
        await _holder(db_async, key)
        assert (await client.post(url, json=body)).status_code == 403, key
    await _holder(db_async, "eregister.days.review")
    assert (await client.post(url, json=body)).status_code == 200


def test_only_the_qc_role_holds_the_day_review_key() -> None:
    holders = [
        name
        for name, (_, keys) in DEFAULT_ROLES.items()
        if "eregister.days.review" in keys
    ]
    assert holders == ["eregister-qc"]
