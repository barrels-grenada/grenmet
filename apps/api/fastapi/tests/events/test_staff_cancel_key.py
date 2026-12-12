"""Staff order cancel has its own key, split from staff refunds (#3424).

``events.ops.refunds`` used to guard both a staff refund and a staff order cancel.
The cancel now needs ``events.ops.cancel``; every holder of the refunds key was
given the new key, so nobody gained or lost access, and a role can now hold one
without the other. The staff event cancel keeps ``events.ops.listings``: it already
guards that one action.

Cancelling a paid order with a refund moves money, so it also needs the refund key
(staff ``events.ops.refunds``, members ``events.refunds.issue``); the cancel key
alone may cancel an unpaid order, or a paid one with ``refund`` ``none``.
"""

from types import MappingProxyType

import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.permissions import (
    DEFAULT_ROLES,
    EVENTS_OPS_KEYS,
    LATE_BUNDLE_KEYS,
    PERMISSIONS,
)
from src.events import org_router
from src.organisations import role_bundles
from src.organisations.dependencies import STAFF_MFA_KEYS
from tests.events.support import SessionFactory
from tests.events.test_org_orders import ORG, _desk, _paid, _refunded, _shop_with_events
from tests.events.test_org_permissions import _member
from tests.events.test_staff_ops import (
    _call,
    _custom_user,
    _prepare,
    _route,
    _with_org,
)
from tests.organisations.support import headers_for

NEW = "events.ops.cancel"
OLD = "events.ops.refunds"


@pytest.fixture(autouse=True)
def _staff_mfa_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")


def _role_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_the_cancel_key_is_a_global_staff_key_that_needs_two_step() -> None:
    by_key = {p.key: p for p in PERMISSIONS}
    assert NEW in by_key
    assert by_key[NEW].binding == "global"
    assert NEW in EVENTS_OPS_KEYS
    assert NEW in STAFF_MFA_KEYS


def test_every_default_role_holding_staff_refunds_holds_the_cancel_key() -> None:
    roles = _role_keys()
    holders = {name for name, keys in roles.items() if OLD in keys}
    assert "events-staff-refunds" in holders
    for name in holders:
        assert NEW in roles[name], name


def test_order_cancel_uses_the_cancel_key_and_refund_keeps_refunds() -> None:
    assert org_router.ROUTE_KEYS["eventsOrgCancelOrder"] == (
        "events.orders.cancel",
        NEW,
    )
    assert org_router.ROUTE_KEYS["eventsOrgRefundOrder"] == (
        "events.refunds.issue",
        OLD,
    )


@pytest.mark.asyncio
async def test_refunds_alone_is_refused_and_cancel_alone_passes(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    route = _route("cancel-order")
    shop, order_id = await _prepare(db_async, events_db, route)
    _, refunds_only = await _custom_user(db_async, "app.events.access", OLD)
    _, cancel_only = await _custom_user(db_async, "app.events.access", NEW)
    refused = await _call(route, refunds_only, order_id, shop)
    assert refused.status_code == 404, refused.text
    allowed = await _call(route, cancel_only, order_id, shop)
    assert allowed.status_code == route.ok, allowed.text


async def _cancel(
    headers: dict[str, str], order_id: str, **body: object
) -> tuple[int, str]:
    async with await _desk() as client:
        response = await client.post(
            f"{ORG}/orders/{order_id}/cancel", headers=headers, json=body
        )
    return response.status_code, response.text


@pytest.mark.asyncio
async def test_staff_cancel_alone_cannot_refund_a_paid_order(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    _, cancel_only = await _custom_user(db_async, "app.events.access", NEW)
    _, both = await _custom_user(db_async, "app.events.access", NEW, OLD)
    shop = await _shop_with_events(db_async, events_db, allocation=10)

    for body in ({}, {"refund": "full"}, {"refund": "follow_policy"}):
        order_id = await _paid(db_async, shop)
        status, text = await _cancel(_with_org(cancel_only, shop), order_id, **body)
        assert status == 403, (body, text)
        assert await _refunded(db_async, order_id) == 0

    order_id = await _paid(db_async, shop)
    status, text = await _cancel(
        _with_org(cancel_only, shop),
        order_id,
        refund="none",
        reason="Kept by agreement",
    )
    assert status == 200, text
    assert await _refunded(db_async, order_id) == 0

    order_id = await _paid(db_async, shop)
    status, text = await _cancel(_with_org(both, shop), order_id)
    assert status == 200, text
    assert await _refunded(db_async, order_id) > 0


@pytest.mark.asyncio
async def test_member_cancel_alone_cannot_refund_a_paid_order(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Every shipped bundle with events.orders.cancel also holds events.refunds.issue;
    # a test-only bundle proves the gate for a holder of the cancel key alone.
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {
                **role_bundles.ROLE_BUNDLES,
                "events-cancel-only-test": frozenset({"events.orders.cancel"}),
            }
        ),
    )
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    cancel_only = headers_for(
        await _member(db_async, shop, "events-cancel-only-test"), shop.organisation_id
    )
    both = headers_for(
        await _member(db_async, shop, "events-refunds"), shop.organisation_id
    )

    order_id = await _paid(db_async, shop)
    status, text = await _cancel(cancel_only, order_id)
    assert status == 403, text
    assert await _refunded(db_async, order_id) == 0

    status, text = await _cancel(
        cancel_only, order_id, refund="none", reason="Kept by agreement"
    )
    assert status == 200, text
    assert await _refunded(db_async, order_id) == 0

    order_id = await _paid(db_async, shop)
    status, text = await _cancel(both, order_id)
    assert status == 200, text
    assert await _refunded(db_async, order_id) > 0
