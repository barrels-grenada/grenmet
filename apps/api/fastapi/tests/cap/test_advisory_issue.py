"""An Advisory draft from before the product was retired cannot be issued.

Owner decision, 22 Dec 2026. A published Advisory warning can still be expired
and cancelled, and imported warnings are unaffected.
"""

from datetime import UTC

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import service as cap_service
from src.cap.exceptions import CapValidationFailedError
from src.cap.models import CapAlert, CapInfo, CapLifecycleState
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertPublic,
    CapEmergencyPublish,
    CapPublishAction,
    CapValidationResult,
)
from tests.factories import make_user

from .test_cap_state_machine import (
    _VALID_PAYLOAD_DICT,
    _create_alert_for_test,
    _publish_approved,
)

SENTENCE = (
    "This draft still has the retired product Advisory. Open Edit draft, choose "
    "Outlook, Watch or Warning, and save, or ask a colleague who can edit."
)


async def _make_advisory(db: AsyncSession, alert: CapAlertPublic) -> None:
    """Store Advisory the way an older draft holds it (the API no longer need accept it)."""
    info = (
        await db.execute(select(CapInfo).where(CapInfo.alert_id == alert.id))
    ).scalar_one()
    info.parameters = [
        {"value_name": "GMS:product", "value": "Advisory"},
        {"value_name": "awareness_level", "value": "3; orange; Severe"},
    ]
    await db.commit()


async def _draft(db: AsyncSession, user: User) -> CapAlertPublic:
    draft = await _create_alert_for_test(db, user)
    await _make_advisory(db, draft)
    return draft


async def _published(db: AsyncSession, user: User) -> CapAlertPublic:
    draft = await _create_alert_for_test(db, user)
    published, _ = await _publish_approved(
        session=db, current_user=user, alert_id=draft.id, payload=CapPublishAction()
    )
    await _make_advisory(db, published)
    return published


async def _state(db: AsyncSession, alert: CapAlertPublic) -> CapLifecycleState:
    row = await db.get(CapAlert, alert.id, populate_existing=True)
    assert row is not None
    return row.lifecycle_state


async def test_an_advisory_draft_cannot_be_submitted(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, user)

    with pytest.raises(CapValidationFailedError, match=SENTENCE):
        await cap_service.submit_alert(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapAlertAction(),
        )

    assert await _state(db_async, draft) == CapLifecycleState.DRAFT


async def _check(
    db: AsyncSession, user: User, alert: CapAlertPublic
) -> CapValidationResult:
    return await cap_service.validate_alert(
        session=db, current_user=user, alert_id=alert.id
    )


async def test_the_check_names_a_retired_product_before_anyone_approves(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _create_alert_for_test(db_async, user)
    assert (await _check(db_async, user, draft)).is_valid

    await _make_advisory(db_async, draft)
    result = await _check(db_async, user, draft)

    assert not result.is_valid
    assert result.errors == [SENTENCE]


async def test_the_check_says_nothing_about_a_published_advisory(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    published = await _published(db_async, user)

    assert (await _check(db_async, user, published)).errors == []


async def test_an_approved_advisory_cannot_be_published(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _create_alert_for_test(db_async, user)
    await cap_service.submit_alert(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapAlertAction(),
    )
    await cap_service.approve_alert(
        session=db_async,
        current_user=await make_user(db_async, superuser=True),
        alert_id=draft.id,
        payload=CapAlertAction(),
    )
    await _make_advisory(db_async, draft)

    assert (await _check(db_async, user, draft)).errors == [SENTENCE]
    with pytest.raises(CapValidationFailedError, match=SENTENCE) as refused:
        await cap_service.publish_alert(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )

    assert str(refused.value).count("retired product") == 1
    assert await _state(db_async, draft) == CapLifecycleState.APPROVED


async def test_emergency_publish_is_a_publish_too(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, user)

    with pytest.raises(CapValidationFailedError, match=SENTENCE):
        await cap_service.emergency_publish_alert(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapEmergencyPublish(reason="Seas rising"),
        )

    assert await _state(db_async, draft) == CapLifecycleState.DRAFT


async def test_a_published_advisory_can_still_be_cancelled(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    published = await _published(db_async, user)

    cancelled = await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=published.id,
        payload=CapAlertAction(note="Seas have eased"),
    )

    assert cancelled.lifecycle_state == CapLifecycleState.CANCELLED


async def test_a_published_advisory_can_still_be_expired(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    published = await _published(db_async, user)

    expired = await cap_service.expire_alert(
        session=db_async,
        current_user=user,
        alert_id=published.id,
        payload=CapAlertAction(),
    )

    assert expired.lifecycle_state == CapLifecycleState.EXPIRED


async def test_an_imported_advisory_is_submitted_and_published(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    await _create_alert_for_test(db_async, user)  # sets the approval policy
    imported = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=CapAlertCreate(**_VALID_PAYLOAD_DICT),
        import_source="partner-feed",
    )
    await _make_advisory(db_async, imported)
    assert (await _check(db_async, user, imported)).errors == []

    await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=imported.id,
        payload=CapPublishAction(confirm_imported=True),
    )

    assert await _state(db_async, imported) == CapLifecycleState.PUBLISHED


async def test_a_drafted_cancel_with_advisory_is_not_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    original = await _published(db_async, user)
    cancel = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=CapAlertCreate(
            **{
                **_VALID_PAYLOAD_DICT,
                "msg_type": "Cancel",
                "references": [
                    {
                        "identifier": original.identifier,
                        "sender": original.sender,
                        "sent": original.sent.replace(tzinfo=UTC),
                    }
                ],
            }
        ),
    )
    await _make_advisory(db_async, cancel)
    assert (await _check(db_async, user, cancel)).errors == []

    await cap_service.submit_alert(
        session=db_async,
        current_user=user,
        alert_id=cancel.id,
        payload=CapAlertAction(),
    )

    assert await _state(db_async, cancel) == CapLifecycleState.SUBMITTED
