"""Payments organisation actions behind their own keys (#3424 B6). RED until built.

Today every organisation payments route is gated by the ADMIN role
(``require_org_app("payments", MembershipRole.ADMIN)``). The decision: each action
gets its own organisation permission key, in the org ADMIN role bundle by default,
granted to members through a role bundle (``src/organisations/role_bundles.py``).
The bundle names and keys below are the proposal in the PR body; the builder
declares them. Until then the bundle assertions fail with a message naming the bundle.
"""

import uuid
from dataclasses import dataclass, field
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants, role_bundles, service
from src.organisations.dependencies import OrgContext
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

INTENT = uuid.UUID(int=1)


@dataclass(frozen=True)
class Action:
    name: str
    method: str
    path: str
    key: str
    bundle: str
    body: dict[str, Any] = field(default_factory=dict)


ACTIONS = (
    Action(
        "create_intent",
        "POST",
        "/api/v1/payments/org/intents",
        "payments.intents.create",
        "payments-intents-create",
        {},
    ),
    Action(
        "list_intents",
        "GET",
        "/api/v1/payments/org/intents",
        "payments.intents.read",
        "payments-intents-read",
    ),
    Action(
        "get_intent",
        "GET",
        f"/api/v1/payments/org/intents/{INTENT}",
        "payments.intents.read",
        "payments-intents-read",
    ),
    Action(
        "get_balance",
        "GET",
        "/api/v1/payments/org/balance",
        "payments.balance.read",
        "payments-balance-read",
    ),
    Action(
        "record_wipay_refund",
        "POST",
        f"/api/v1/payments/org/intents/{INTENT}/wipay-refunds",
        "payments.refund",
        "payments-refund",
        {},
    ),
    Action(
        "record_manual_payment",
        "POST",
        f"/api/v1/payments/org/intents/{INTENT}/manual-payments",
        "payments.manual.record",
        "payments-manual-record",
        {},
    ),
    Action(
        "create_refund",
        "POST",
        f"/api/v1/payments/org/intents/{INTENT}/refunds",
        "payments.refunds.create",
        "payments-refunds-create",
        {},
    ),
    Action(
        "list_merchant_accounts",
        "GET",
        "/api/v1/payments/org/merchant-accounts",
        "payments.merchant.read",
        "payments-merchant-read",
    ),
    Action(
        "save_merchant_account",
        "PUT",
        "/api/v1/payments/org/merchant-accounts/wipay",
        "payments.merchant.manage",
        "payments-merchant-manage",
        {},
    ),
    Action(
        "start_wipay_test_checkout",
        "POST",
        "/api/v1/payments/org/merchant-accounts/wipay/test-checkout",
        "payments.merchant.test_checkout",
        "payments-merchant-test-checkout",
        {},
    ),
)
IDS = [action.name for action in ACTIONS]


async def _org(
    db: AsyncSession, name: str, *, members: list[tuple[Any, MembershipRole]]
):
    return await make_org(db, name, members=tuple(members), apps=("payments",))


async def _setup(db: AsyncSession) -> dict[str, Any]:
    owner, admin, member, other_admin = [await make_user(db) for _ in range(4)]
    org = await _org(
        db,
        f"Payments {uuid.uuid4().hex[:6]}",
        members=[
            (owner, MembershipRole.OWNER),
            (admin, MembershipRole.ADMIN),
            (member, MembershipRole.MEMBER),
        ],
    )
    other = await _org(
        db,
        f"Other {uuid.uuid4().hex[:6]}",
        members=[(other_admin, MembershipRole.ADMIN)],
    )
    await db.commit()
    return {
        "org": org,
        "other": other,
        "owner": owner,
        "admin": admin,
        "member": member,
        "other_admin": other_admin,
    }


async def _grant(
    db: AsyncSession, org: Any, granter: Any, target: Any, bundle: str
) -> None:
    membership = (
        await db.scalars(
            __import__("sqlalchemy")
            .select(Membership)
            .where(
                Membership.organisation_id == org.id, Membership.user_id == target.id
            )
        )
    ).one()
    resolved = await service.resolve_membership(
        db, user_id=granter.id, organisation_id=org.id
    )
    context = OrgContext(
        organisation=resolved.organisation, membership=resolved.membership, user=granter
    )
    assert bundle in role_bundles.ROLE_BUNDLES, (
        f"no role bundle {bundle!r}: the builder declares the payments keys and bundles"
    )
    await grants.grant_role(db, context, membership_id=membership.id, role_key=bundle)
    await db.commit()


async def _send(
    client: httpx.AsyncClient, action: Action, user: Any, organisation_id: str
) -> int:
    response = await client.request(
        action.method,
        action.path,
        json=action.body or None,
        headers=headers_for(user, organisation_id),
    )
    return response.status_code


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_org_admin_still_reaches_the_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["admin"], setup["org"].id)
    assert status not in (401, 403), action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["member"], setup["org"].id)
    assert status == 403, action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_granted_only_this_key_reaches_this_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], action.bundle)
    status = await _send(async_client, action, setup["member"], setup["org"].id)
    assert status not in (401, 403), action.name


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_a_member_granted_only_this_key_is_refused_every_other_action(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], action.bundle)
    for other in ACTIONS:
        if other.key == action.key:
            continue  # the same key (get_intent shares list_intents' key) opens both
        status = await _send(async_client, other, setup["member"], setup["org"].id)
        assert status == 403, f"{other.name} with only {action.key}"


@pytest.mark.parametrize("action", ACTIONS, ids=IDS)
async def test_another_organisations_admin_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: Action
) -> None:
    setup = await _setup(db_async)
    status = await _send(async_client, action, setup["other_admin"], setup["org"].id)
    assert status in (403, 404), action.name
