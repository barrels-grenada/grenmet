"""Close and reopen are split out of incidents.incidents.manage (#3424)."""

import uuid
from types import MappingProxyType

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import role_bundles
from src.organisations.models import MembershipRole
from tests.factories import make_user
from tests.incidents.test_incidents_routes import API, _grant
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

OLD = "incidents.incidents.manage"
BASE = {"incidents.incidents.read", "incidents.incidents.write"}


async def test_close_and_reopen_need_their_own_keys(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {
                **role_bundles.ROLE_BUNDLES,
                "test-old-only": frozenset(BASE | {OLD}),
                "test-close-only": frozenset(BASE | {"incidents.incidents.close"}),
                "test-reopen-only": frozenset(BASE | {"incidents.incidents.reopen"}),
            }
        ),
    )
    users = [await make_user(db_async) for _ in range(4)]
    org = await make_org(
        db_async,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=(
            (users[0], MembershipRole.OWNER),
            *((u, MembershipRole.MEMBER) for u in users[1:]),
        ),
        apps=("incidents",),
    )
    people = dict(zip(("responder", "manager", "plain"), users[1:], strict=True))
    for name, bundle in (
        ("responder", "test-old-only"),
        ("manager", "test-close-only"),
        ("plain", "test-reopen-only"),
    ):
        await _grant(db_async, org.id, people[name], bundle)

    # A missing incident is 404 only after the key check, so 403 against 404
    # shows which key each route wants.
    expected = {
        "close": {"responder": 403, "manager": 404, "plain": 403},
        "reopen": {"responder": 403, "manager": 403, "plain": 404},
    }
    for step, per_user in expected.items():
        for name, status in per_user.items():
            response = await async_client.post(
                f"{API}/incidents/INC-MISSING/{step}",
                headers=headers_for(people[name], org.id),
                json={"reason": "check"} if step == "reopen" else None,
            )
            assert response.status_code == status, (step, name, response.text)


async def test_default_bundles_keep_every_holder_of_the_old_key() -> None:
    holders = [k for k, v in role_bundles.ROLE_BUNDLES.items() if OLD in v]
    assert holders == ["incidents-manager"]
    for key in holders:
        keys = role_bundles.ROLE_BUNDLES[key]
        assert {"incidents.incidents.close", "incidents.incidents.reopen"} <= keys
