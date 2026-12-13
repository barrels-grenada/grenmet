"""Reserved intents stay out of the generic routes; granting needs the key (#3424 B6).

A member holding only ``payments.manual.record`` or ``payments.refunds.create`` must
not touch a product's payment (``bookings.deposit``, ``events.order``); and a holder of
``payments.team.manage`` cannot grant a payments key they do not hold themselves.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants
from src.organisations import service as organisation_service
from src.organisations.exceptions import GrantNotHeldError
from src.organisations.models import Membership, MembershipRole
from src.payments import schemas as payment_schemas
from src.payments import service as payments_service
from src.payments.models import Refund
from tests.organisations.support import headers_for
from tests.payments.test_org_action_keys import _grant, _setup

API = "/api/v1/payments/org"


async def _intent(
    client: httpx.AsyncClient, db: AsyncSession, setup, source: str
) -> str:
    created = await client.post(
        f"{API}/intents",
        headers=headers_for(setup["admin"], setup["org"].id),
        json={
            "amount_minor": 5000,
            "source_type": "shop.sale",
            "source_id": "sale-1",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert created.status_code == 201, created.text
    intent_id = created.json()["intent"]["id"]
    await db.execute(
        text("UPDATE payments.intent SET source_type = :s WHERE id = CAST(:i AS uuid)"),
        {"s": source, "i": intent_id},
    )
    await db.commit()
    return intent_id


@pytest.mark.parametrize("source", ["bookings.deposit", "events.order"])
@pytest.mark.parametrize(
    ("bundle", "path", "body"),
    [
        ("payments-manual-record", "manual-payments", {"method": "cash"}),
        ("payments-refunds-create", "refunds", {"reason": "customer asked"}),
    ],
)
async def test_a_generic_key_cannot_reach_a_product_payment(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    source: str,
    bundle: str,
    path: str,
    body: dict[str, Any],
) -> None:
    setup = await _setup(db_async)
    intent_id = await _intent(async_client, db_async, setup, source)
    if path == "refunds":
        # Capture first, so only the reserved source stands between the call and a refund.
        await payments_service.record_manual_payment(
            db_async,
            organisation_id=setup["org"].id,
            intent_id=uuid.UUID(intent_id),
            actor=setup["admin"],
            payload=payment_schemas.ManualPaymentCreate(
                method=payment_schemas.ManualMethod.CASH
            ),
        )
        await db_async.commit()
    await _grant(db_async, setup["org"], setup["owner"], setup["member"], bundle)
    for user in (setup["member"], setup["admin"]):
        response = await async_client.post(
            f"{API}/intents/{intent_id}/{path}",
            headers={
                **headers_for(user, setup["org"].id),
                "Idempotency-Key": uuid.uuid4().hex,
            },
            json=body,
        )
        assert response.status_code == 409, (user.id, response.text)
        assert source in response.json()["detail"]
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(Refund)
            .where(Refund.intent_id == uuid.UUID(intent_id))
        )
        == 0
    )


async def test_a_generic_payment_is_still_reachable(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    intent_id = await _intent(async_client, db_async, setup, "shop.sale")
    response = await async_client.post(
        f"{API}/intents/{intent_id}/manual-payments",
        headers=headers_for(setup["admin"], setup["org"].id),
        json={"method": "cash"},
    )
    assert response.status_code == 201, response.text


async def test_a_team_manager_cannot_grant_a_key_they_lack(
    db_async: AsyncSession,
) -> None:
    setup = await _setup(db_async)
    await _grant(
        db_async, setup["org"], setup["owner"], setup["member"], "payments-team"
    )
    target = setup["other_admin"]
    await organisation_service.add_member(
        db_async,
        organisation_id=setup["org"].id,
        user_id=target.id,
        role=MembershipRole.MEMBER,
    )
    await db_async.commit()
    target_membership = (
        await db_async.execute(
            Membership.__table__.select().where(
                Membership.organisation_id == setup["org"].id,
                Membership.user_id == target.id,
            )
        )
    ).one()
    resolved = await organisation_service.resolve_membership(
        db_async, user_id=setup["member"].id, organisation_id=setup["org"].id
    )
    from src.organisations.dependencies import OrgContext

    context = OrgContext(
        organisation=resolved.organisation,
        membership=resolved.membership,
        user=setup["member"],
    )
    with pytest.raises(GrantNotHeldError):
        await grants.grant_role(
            db_async,
            context,
            membership_id=target_membership.id,
            role_key="payments-refunds-create",
        )
