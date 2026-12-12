"""Staff order cancel has its own key, split from staff refunds (#3424).

``events.ops.refunds`` used to guard both a staff refund and a staff order cancel.
The cancel now needs ``events.ops.cancel``; every holder of the refunds key was
given the new key, so nobody gained or lost access, and a role can now hold one
without the other. The staff event cancel keeps ``events.ops.listings``: it already
guards that one action.
"""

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
from src.organisations.dependencies import STAFF_MFA_KEYS
from tests.events.support import SessionFactory
from tests.events.test_staff_ops import _call, _custom_user, _prepare, _route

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
