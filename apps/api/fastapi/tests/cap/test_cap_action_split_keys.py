"""CAP actions split from broad keys have their own keys (#3424).

Each action needs its new key and no longer accepts the key it was split from, so an
organisation can remove a new key from a role without removing the old one.
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import DEFAULT_ROLES, LATE_BUNDLE_KEYS
from src.cap import admin_lists
from src.cap.register import DOMAIN
from src.cap.schemas import (
    CapPredefinedAreaUpdate,
    CapReviewRecord,
    CapWebhookUpdate,
)
from src.cap.service import (
    delete_feed,
    import_alert,
    list_feeds,
    record_review,
)
from src.exceptions import AppException
from tests.factories import assign_role, make_role_with_permission, make_user

# new key -> (key it was split from, roles that must hold it)
SPLITS = {
    "cap.alert.review": (
        "cap.alert.approve",
        {"cap-approver", "cap-admin", "gms-lead"},
    ),
    "cap.alert.import": (
        "cap.alert.create",
        {"cap-author", "cap-duty-supervisor", "cap-admin"},
    ),
    "cap.alert.escalate": (
        "cap.alert.create",
        {"cap-author", "cap-duty-supervisor", "cap-admin"},
    ),
    "cap.areas.manage": ("cap.settings.manage", {"cap-admin"}),
    "cap.integrations.read": ("cap.integrations.manage", {"cap-admin"}),
    "cap.webhooks.manage": ("cap.integrations.manage", {"cap-admin"}),
    "cap.feed.delete": ("cap.feed.manage", {"cap-admin"}),
    "cap.settings.read": ("cap.settings.manage", {"cap-admin"}),
    "cap.feed.read": ("cap.feed.manage", {"cap-admin"}),
}


def _role_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_every_default_role_holding_the_old_key_holds_the_new_one() -> None:
    roles = _role_keys()
    for new, (old, _expected) in SPLITS.items():
        for name, keys in roles.items():
            if old in keys:
                assert new in keys, (name, old, new)


def test_default_roles_hold_the_new_keys() -> None:
    roles = _role_keys()
    for new, (_old, expected) in SPLITS.items():
        for name in expected:
            assert new in roles[name], (name, new)


def test_new_keys_are_registered_and_copy_risk_and_entitlement() -> None:
    by_key = {p.key: p for p in DOMAIN.permissions}
    for new, (old, _expected) in SPLITS.items():
        assert new in by_key, new
        assert by_key[new].risk == by_key[old].risk, new
        assert by_key[new].entitlement_key == by_key[old].entitlement_key, new
    # The review key keeps the two-step requirement of approve.
    assert by_key["cap.alert.review"].risk == "elevated"


async def _call(action: str, db: AsyncSession, user: Any) -> object:
    missing = uuid.uuid4()
    calls: dict[str, Callable[[], Awaitable[object]]] = {
        "cap.alert.review": lambda: record_review(
            session=db,
            current_user=user,
            alert_id=missing,
            payload=CapReviewRecord(outcome="reviewed", note="ok"),
        ),
        "cap.alert.import": lambda: import_alert(
            session=db, current_user=user, source="xml", value="<not-cap/>"
        ),
        "cap.areas.manage": lambda: admin_lists.update_predefined_area(
            session=db,
            current_user=user,
            area_id=missing,
            payload=CapPredefinedAreaUpdate(name="Area"),
        ),
        "cap.integrations.read": lambda: admin_lists.list_integrations(
            session=db, current_user=user
        ),
        "cap.webhooks.manage": lambda: admin_lists.update_webhook(
            session=db,
            current_user=user,
            webhook_id=missing,
            payload=CapWebhookUpdate(name="Hook"),
        ),
        "cap.feed.delete": lambda: delete_feed(
            session=db, current_user=user, feed_id=missing
        ),
        "cap.settings.read": lambda: admin_lists.read_settings(
            session=db, current_user=user
        ),
        "cap.feed.read": lambda: list_feeds(session=db, current_user=user),
    }
    return await calls[action]()


@pytest.mark.parametrize(
    "new_key",
    [
        "cap.alert.review",
        "cap.alert.import",
        "cap.areas.manage",
        "cap.integrations.read",
        "cap.webhooks.manage",
        "cap.feed.delete",
        "cap.settings.read",
        "cap.feed.read",
    ],
)
async def test_the_old_key_alone_is_refused_and_the_new_key_alone_passes(
    db_async: AsyncSession, new_key: str
) -> None:
    old_key = SPLITS[new_key][0]
    old_only = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, old_key)
    await assign_role(db_async, user=old_only, role=role)
    with pytest.raises(AppException) as refused:
        await _call(new_key, db_async, old_only)
    assert refused.value.status_code == 403

    new_only = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, new_key)
    await assign_role(db_async, user=new_only, role=role)
    try:
        await _call(new_key, db_async, new_only)
    except AppException as error:
        # Past the permission check: refused on the missing record or bad input.
        refused_status = error.status_code
        refused_detail = str(error)
        assert refused_status != 403, refused_detail


async def test_create_alone_no_longer_escalates(db_async: AsyncSession) -> None:
    from src.cap.escalation import escalate
    from src.cap.schemas import CapEscalationCreate

    create_only = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "cap.alert.create")
    await assign_role(db_async, user=create_only, role=role)
    with pytest.raises(AppException) as refused:
        # Refused before either session is touched.
        await escalate(
            cap_session=db_async,
            weather_session=db_async,
            current_user=create_only,
            body=CapEscalationCreate(
                product_id=uuid.uuid4(), revision=1, awareness_level="yellow"
            ),
        )
    assert refused.value.status_code == 403
