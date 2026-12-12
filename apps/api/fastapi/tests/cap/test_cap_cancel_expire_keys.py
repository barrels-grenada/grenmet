"""Cancel and expire have their own keys, split from publish (#3424)."""

from collections.abc import Callable
from datetime import UTC
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import DEFAULT_ROLES, LATE_BUNDLE_KEYS
from src.cap.exceptions import CapStateError
from src.cap.models import CapAlert, CapLifecycleState
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapEmergencyPublish,
    CapPublishAction,
    CapReferenceCreate,
)
from src.cap.service import (
    approve_alert,
    cancel_alert,
    create_alert,
    emergency_publish_alert,
    expire_alert,
    publish_alert,
    submit_alert,
)
from src.exceptions import AppException
from tests.cap import test_cap_state_machine as machine
from tests.factories import assign_role, make_role_with_permission, make_user

NEW_KEYS = ("cap.alert.cancel", "cap.alert.expire")


def _role_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_every_default_role_holding_publish_also_holds_cancel_and_expire() -> None:
    holders = {n: k for n, k in _role_keys().items() if "cap.alert.publish" in k}
    assert {"cap-publisher", "cap-duty-supervisor", "cap-admin"} <= set(holders)
    for name, keys in holders.items():
        assert set(NEW_KEYS) <= keys, name


@pytest.mark.parametrize(
    ("action", "own_key"),
    [(cancel_alert, "cap.alert.cancel"), (expire_alert, "cap.alert.expire")],
)
async def test_publish_alone_no_longer_cancels_or_expires(
    db_async: AsyncSession, action: Callable[..., Any], own_key: str
) -> None:
    author = await make_user(db_async, superuser=True)
    alert = await create_alert(
        session=db_async,
        current_user=author,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    publish_only = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "cap.alert.publish")
    await assign_role(db_async, user=publish_only, role=role)
    with pytest.raises(AppException) as refused:
        await action(
            session=db_async,
            current_user=publish_only,
            alert_id=alert.id,
            payload=CapAlertAction(note="test"),
        )
    assert refused.value.status_code == 403

    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, own_key)
    await assign_role(db_async, user=holder, role=role)
    # Past the permission check; the draft alert is refused on state, not access.
    with pytest.raises(CapStateError):
        await action(
            session=db_async,
            current_user=holder,
            alert_id=alert.id,
            payload=CapAlertAction(note="test"),
        )


async def _published_original_and_cancel_draft(
    db_async: AsyncSession,
) -> tuple[CapAlert, CapAlert]:
    admin = await make_user(db_async, superuser=True)
    original = await create_alert(
        session=db_async,
        current_user=admin,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    await machine._publish_approved(
        session=db_async,
        current_user=admin,
        alert_id=original.id,
        payload=CapPublishAction(),
    )
    original_row = await db_async.get(CapAlert, original.id)
    assert original_row is not None
    await db_async.refresh(original_row)
    payload = {
        **machine._VALID_PAYLOAD_DICT,
        "msg_type": "Cancel",
        "note": "Hazard has ended",
        "references": [
            CapReferenceCreate(
                sender=original_row.sender,
                identifier=original_row.identifier,
                sent=original_row.sent.replace(tzinfo=UTC),
            )
        ],
    }
    draft = await create_alert(
        session=db_async,
        current_user=admin,
        payload=CapAlertCreate.model_validate(payload),
    )
    draft_row = await db_async.get(CapAlert, draft.id)
    assert draft_row is not None
    return original_row, draft_row


async def test_publishing_a_cancel_message_needs_the_cancel_key(
    db_async: AsyncSession,
) -> None:
    original, draft = await _published_original_and_cancel_draft(db_async)
    original_id, draft_id = original.id, draft.id
    # Normal publish with publish alone is refused, and nothing changes.
    approver = await make_user(db_async, superuser=True)
    await submit_alert(
        session=db_async,
        current_user=approver,
        alert_id=draft_id,
        payload=CapPublishAction(),
    )
    await approve_alert(
        session=db_async,
        current_user=approver,
        alert_id=draft_id,
        payload=CapPublishAction(),
    )
    publish_only = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "cap.alert.publish")
    await assign_role(db_async, user=publish_only, role=role)
    with pytest.raises(AppException) as refused:
        await publish_alert(
            session=db_async,
            current_user=publish_only,
            alert_id=draft_id,
            payload=CapPublishAction(),
        )
    assert refused.value.status_code == 403
    # Emergency publish with only the emergency key is refused the same way.
    duty = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "cap.alert.publish_emergency")
    await assign_role(db_async, user=duty, role=role)
    with pytest.raises(AppException) as refused:
        await emergency_publish_alert(
            session=db_async,
            current_user=duty,
            alert_id=draft_id,
            payload=CapEmergencyPublish(reason="false alarm"),
        )
    assert refused.value.status_code == 403
    await db_async.rollback()
    row = await db_async.get(CapAlert, original_id)
    assert row is not None
    assert row.lifecycle_state == CapLifecycleState.PUBLISHED
    row = await db_async.get(CapAlert, draft_id)
    assert row is not None
    assert row.lifecycle_state == CapLifecycleState.APPROVED

    # Publish and cancel together succeed, and the original is cancelled.
    both = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "cap.alert.publish", "cap.alert.cancel"
    )
    await assign_role(db_async, user=both, role=role)
    await publish_alert(
        session=db_async,
        current_user=both,
        alert_id=draft_id,
        payload=CapPublishAction(),
    )
    final = await db_async.get(CapAlert, original_id)
    assert final is not None
    await db_async.refresh(final)
    assert final.lifecycle_state == CapLifecycleState.CANCELLED


async def test_an_emergency_role_with_the_migrated_cancel_key_still_withdraws(
    db_async: AsyncSession,
) -> None:
    """The state a custom emergency-only role is in after the migration."""
    original, draft = await _published_original_and_cancel_draft(db_async)
    original_id, draft_id = original.id, draft.id
    duty = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "cap.alert.publish_emergency", "cap.alert.cancel"
    )
    await assign_role(db_async, user=duty, role=role)
    await emergency_publish_alert(
        session=db_async,
        current_user=duty,
        alert_id=draft_id,
        payload=CapEmergencyPublish(reason="false alarm"),
    )
    final = await db_async.get(CapAlert, original_id)
    assert final is not None
    await db_async.refresh(final)
    assert final.lifecycle_state == CapLifecycleState.CANCELLED
