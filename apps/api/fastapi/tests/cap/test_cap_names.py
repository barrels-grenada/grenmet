"""Identifiers and senders written here follow the CAP character rules (#913).

CAP 1.2: no spaces, commas, "<" or "&", because a reference list is separated by them.
Checked on save, on submit and on publish. An import keeps what its sender wrote, and a
warning that is already out can always be cancelled. Synthetic data only.
"""

from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import service as cap_service
from src.cap.common import _new_identifier
from src.cap.exceptions import CapValidationFailedError
from src.cap.models import (
    CapAlert,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapSettings,
)
from src.cap.schemas import (
    CapAlertAction,
    CapAlertPublic,
    CapAlertUpdate,
    CapEmergencyPublish,
    CapPublishAction,
    CapSettingsUpdate,
)
from src.cap.validation import name_problems
from tests.factories import make_user

from .test_cap_lineage import (
    cancel_message_for,
    payload,
    publish_new,
    publish_update_of,
    reference_of,
    state_of,
)
from .test_cap_state_machine import _publish_approved

RULE = "must follow the CAP character rules"
BAD = ["GMS 1", "GMS,1", "GMS<1", "GMS&1", "GMS\n1", "GMS 1", " GMS-1"]


def _problems(value: str) -> list[str]:
    return name_problems(
        msg_type=CapMessageType.ALERT, identifier=value, sender=None, references=[]
    )


@pytest.mark.parametrize("value", BAD)
def test_a_name_with_such_a_character_is_named_as_a_problem(value: str) -> None:
    assert _problems(value) == [
        "identifier must follow the CAP character rules: no spaces, commas, < or &"
    ]


@pytest.mark.parametrize("oid", [None, "2.49.0.1.308.1"])
def test_the_names_the_service_makes_are_fine(oid: str | None) -> None:
    settings = CapSettings(wmo_oid=oid)
    assert _problems(_new_identifier(settings=settings)) == []
    assert _problems(settings.sender) == []
    assert _problems("GRD-2026/001_é'\"@x:y;(z)") == []


@pytest.mark.parametrize("value", BAD)
def test_the_sender_setting_follows_the_rule(value: str) -> None:
    with pytest.raises(ValidationError, match=RULE):
        CapSettingsUpdate(sender=value)
    assert CapSettingsUpdate(sender="cap@weather.gd").sender == "cap@weather.gd"


async def _count(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(CapAlert))).scalar_one()


async def test_save_refuses_such_a_name(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    reference = await reference_of(db_async, alert)
    before = await _count(db_async)
    wrong: list[dict[str, Any]] = [
        {"identifier": "GMS 1"},
        {"sender": "GMS, Grenada"},
        {
            "msg_type": "Update",
            "references": [reference.model_copy(update={"identifier": "GMS 1"})],
        },
        {
            "msg_type": "Update",
            "references": [reference.model_copy(update={"sender": "GMS 1"})],
        },
        # Only its own identifier is new text in a Cancel.
        {
            "msg_type": "Cancel",
            "note": "Ended",
            "identifier": "GMS 1",
            "references": [reference],
        },
    ]
    for changes in wrong:
        with pytest.raises(CapValidationFailedError, match=RULE):
            await cap_service.create_alert(
                session=db_async, current_user=user, payload=payload(**changes)
            )
    assert await _count(db_async) == before


async def test_save_refuses_a_sender_setting_from_before_the_rule(
    db_async: AsyncSession,
) -> None:
    """Told at the first save, not when the warning has to go out."""
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    settings = await cap_service.get_or_create_settings(session=db_async)
    settings.sender = "GMS Grenada"
    await db_async.commit()
    with pytest.raises(CapValidationFailedError, match=RULE):
        await cap_service.create_alert(
            session=db_async, current_user=user, payload=payload()
        )
    # A warning that is out carries its own sender, and can still be cancelled.
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Ended"),
    )
    assert await state_of(db_async, alert) == CapLifecycleState.CANCELLED


async def test_an_edit_refuses_such_a_name_and_keeps_the_draft(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await cap_service.create_alert(
        session=db_async, current_user=user, payload=payload(identifier="GMS-1")
    )
    with pytest.raises(CapValidationFailedError, match=RULE):
        await cap_service.update_alert(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapAlertUpdate(identifier="GMS 1"),
        )
    row = await db_async.get(CapAlert, draft.id)
    assert row is not None
    await db_async.refresh(row)
    assert row.identifier == "GMS-1"


async def _store_identifier(
    db: AsyncSession, message: CapAlertPublic, value: str
) -> None:
    """A row from before the rule, with everything that names it."""
    named = select(CapReference).where(CapReference.identifier == message.identifier)
    row = await db.get(CapAlert, message.id)
    assert row is not None
    for item in (row, *(await db.execute(named)).scalars().all()):
        item.identifier = value
    await db.commit()


async def test_submit_and_publish_refuse_a_draft_from_before_the_rule(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    await publish_new(db_async, user)  # sets the approval policy
    draft = await cap_service.create_alert(
        session=db_async, current_user=user, payload=payload()
    )
    await _store_identifier(db_async, draft, "GMS 1")
    steps = {"session": db_async, "current_user": user, "alert_id": draft.id}
    with pytest.raises(CapValidationFailedError, match=RULE):
        await cap_service.submit_alert(**steps, payload=CapAlertAction())
    with pytest.raises(CapValidationFailedError, match=RULE):
        await cap_service.emergency_publish_alert(
            **steps, payload=CapEmergencyPublish(reason="Duty decision")
        )
    assert await state_of(db_async, draft) == CapLifecycleState.DRAFT


@pytest.mark.parametrize("way", ["cancel", "message"])
async def test_a_warning_from_before_the_rule_can_be_cancelled(
    db_async: AsyncSession, way: str
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    await _store_identifier(db_async, alert, "GMS 1")
    if way == "cancel":
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapAlertAction(note="Ended"),
        )
        cancel = await cancel_message_for(db_async, "GMS 1")
    else:
        draft = await cap_service.create_alert(
            session=db_async,
            current_user=user,
            payload=payload(
                msg_type="Cancel",
                note="Ended",
                references=[await reference_of(db_async, alert)],
            ),
        )
        cancel, _ = await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )
    assert [item.identifier for item in cancel.references] == ["GMS 1"]
    assert await state_of(db_async, alert) == CapLifecycleState.CANCELLED


async def test_the_chain_leaves_out_a_name_from_before_the_rule(
    db_async: AsyncSession,
) -> None:
    """It would spoil the list for the messages that are named after it."""
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    first, _ = await publish_update_of(db_async, user, alert.id)
    second, _ = await publish_update_of(db_async, user, first.id)
    await _store_identifier(db_async, first, "GMS 1")
    third, _ = await publish_update_of(db_async, user, second.id)
    assert [item.identifier for item in third.references] == [
        second.identifier,
        alert.identifier,
    ]


async def test_an_import_keeps_what_its_sender_wrote(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    imported = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(identifier="Other Service 7", sender="Other Service"),
        import_source="feed",
        permission_key="cap.alert.import",
    )
    assert imported.identifier == "Other Service 7"
    assert (
        await cap_service.validate_alert(
            session=db_async, current_user=user, alert_id=imported.id
        )
    ).errors == []
