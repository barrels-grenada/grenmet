"""Warning message lineage: what an Update and a Cancel reference, and what they may not.

The service's rule (``_published_references_for_update`` in ``src/cap/service.py``, the
Issue Update flow of ADR-0023): an Update or Cancel names the one message that is in
force and replaces it. Publishing it retires that message, so the next message in a
chain references the immediately previous one, never an older one. Cancelling through
``cancel_alert`` and publishing a Cancel-type message follow the same rule.

Synthetic data only.
"""

import re
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from lxml import etree
from sqlalchemy import select
from sqlalchemy import update as update_rows
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import advisory_source
from src.cap import service as cap_service
from src.cap.exceptions import CapStateError
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapSnapshot,
    CapStatus,
)
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertPublic,
    CapAlertUpdate,
    CapPublishAction,
    CapReferenceCreate,
)
from src.cap.xml import _format_cap_datetime
from src.utils.datetime import utc_now
from tests.factories import make_user

from .test_cap_schema import SCHEMA_PATH
from .test_cap_state_machine import _VALID_PAYLOAD_DICT, _publish_approved

pytestmark = pytest.mark.asyncio


NS = {"cap": "urn:oasis:names:tc:emergency:cap:1.2"}
CAP_DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[-+]\d{2}:\d{2}$")


def payload(**changes: Any) -> CapAlertCreate:
    """A valid synthetic Public Actual alert with the given fields replaced."""
    return CapAlertCreate(**{**_VALID_PAYLOAD_DICT, **changes})


async def publish_new(
    db: AsyncSession, user: Any, **changes: Any
) -> tuple[CapAlertPublic, CapSnapshot]:
    """Author a new alert and drive it to Published."""
    draft = await cap_service.create_alert(
        session=db, current_user=user, payload=payload(**changes)
    )
    return await _publish_approved(
        session=db, current_user=user, alert_id=draft.id, payload=CapPublishAction()
    )


async def publish_update_of(
    db: AsyncSession, user: Any, previous_id: Any
) -> tuple[CapAlertPublic, CapSnapshot]:
    """Issue an Update of a published message and publish it."""
    draft, created = await cap_service.issue_update(
        session=db, current_user=user, alert_id=previous_id
    )
    assert created is True
    return await _publish_approved(
        session=db, current_user=user, alert_id=draft.id, payload=CapPublishAction()
    )


async def reference_of(db: AsyncSession, message: CapAlertPublic) -> CapReferenceCreate:
    """The reference a later message must hold to point at ``message`` as sent."""
    row = await db.get(CapAlert, message.id)
    assert row is not None
    await db.refresh(row)
    return CapReferenceCreate(
        sender=row.sender, identifier=row.identifier, sent=row.sent.replace(tzinfo=UTC)
    )


async def state_of(db: AsyncSession, message: CapAlertPublic) -> CapLifecycleState:
    row = await db.get(CapAlert, message.id)
    assert row is not None
    await db.refresh(row)
    return row.lifecycle_state


async def cancel_message_for(db: AsyncSession, identifier: str) -> CapAlertPublic:
    """The stored Cancel message that references ``identifier``."""
    cancels = (
        (
            await db.execute(
                select(CapAlert).where(CapAlert.msg_type == CapMessageType.CANCEL)
            )
        )
        .scalars()
        .all()
    )
    for cancel in cancels:
        public = await cap_service._to_public(session=db, alert=cancel)
        names = sorted(public.references, key=lambda r: r.sequence)
        # The message it replaces is named first; earlier ones may follow (#913).
        if names and names[0].identifier == identifier:
            return public
    raise AssertionError(f"no Cancel message references {identifier}")


def reference_text(message: CapAlertPublic) -> list[str]:
    return [
        f"{r.sender},{r.identifier},{_format_cap_datetime(r.sent)}"
        for r in sorted(message.references, key=lambda r: r.sequence)
    ]


async def snapshot_xml(db: AsyncSession, identifier: str) -> etree._Element:
    snapshot = (
        (
            await db.execute(
                select(CapSnapshot).where(CapSnapshot.identifier == identifier)
            )
        )
        .scalars()
        .one()
    )
    return etree.fromstring(snapshot.xml.encode("utf-8"))


# ---- Rule 1: the reference form ------------------------------------------------


async def test_update_references_hold_sender_identifier_and_sent_of_the_replaced_message(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    original, _ = await publish_new(db_async, user)

    update, _ = await publish_update_of(db_async, user, original.id)

    expected = (
        f"{original.sender},{original.identifier},{_format_cap_datetime(original.sent)}"
    )
    document = await snapshot_xml(db_async, update.identifier)
    # The XML field is one space-separated list of "sender,identifier,sent" entries.
    assert document.find("cap:references", NS).text == expected
    assert reference_text(update) == [expected]
    assert document.find("cap:msgType", NS).text == "Update"


# ---- Rule 2: chain Alert, Update, Update, Cancel -------------------------------


async def test_each_message_in_a_chain_names_the_previous_one_first(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    first, _ = await publish_update_of(db_async, user, alert.id)
    second, _ = await publish_update_of(db_async, user, first.id)

    assert [r.identifier for r in first.references] == [alert.identifier]
    # The earlier message follows the direct one (#913, see test_cap_reference_chain).
    assert [r.identifier for r in second.references] == [
        first.identifier,
        alert.identifier,
    ]
    # Publishing an Update retires the message it replaces, so only the newest is live.
    assert await state_of(db_async, alert) == CapLifecycleState.EXPIRED
    assert await state_of(db_async, first) == CapLifecycleState.EXPIRED
    assert await state_of(db_async, second) == CapLifecycleState.PUBLISHED

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=second.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, second.identifier)
    assert cancel.msg_type == CapMessageType.CANCEL
    second_ref = await reference_of(db_async, second)
    assert reference_text(cancel)[0] == (
        f"{second_ref.sender},{second_ref.identifier},{_format_cap_datetime(second_ref.sent)}"
    )
    assert await state_of(db_async, second) == CapLifecycleState.CANCELLED
    # The published XML of each message names the one it replaces first.
    for message, earlier in ((first, alert), (second, first), (cancel, second)):
        document = await snapshot_xml(db_async, message.identifier)
        entries = document.find("cap:references", NS).text.split()
        sender, identifier, sent = entries[0].split(",")
        assert (sender, identifier) == (earlier.sender, earlier.identifier)
        assert CAP_DATETIME.match(sent)


async def test_a_published_cancel_message_follows_the_same_rule_as_an_update(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    update, _ = await publish_update_of(db_async, user, alert.id)

    # The superseded message is no longer in force: a Cancel may not point at it.
    stale = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Cancel",
            note="Ended",
            references=[await reference_of(db_async, alert)],
        ),
    )
    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=stale.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, update) == CapLifecycleState.PUBLISHED

    # The message in force may be cancelled, and is then gone from the live set.
    cancel = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Cancel",
            note="Ended",
            references=[await reference_of(db_async, update)],
        ),
    )
    published, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=cancel.id,
        payload=CapPublishAction(),
    )
    assert [r.identifier for r in published.references] == [
        update.identifier,
        alert.identifier,
    ]
    assert await state_of(db_async, update) == CapLifecycleState.CANCELLED
    assert (await cap_service.public_latest_active(session=db_async)).count == 0


async def test_a_replacement_during_the_capture_is_in_the_sheets_list(
    db_async: AsyncSession,
) -> None:
    """The clock of the capture was read before the Update was published, the list
    after: the ended message is gone and the new one must be there."""
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    captured = datetime.now(UTC) - timedelta(minutes=1)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update", references=[await reference_of(db_async, alert)]
        ),
    )
    update, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    assert update.sent > captured.replace(tzinfo=None)

    async def listed(now: datetime) -> list[str]:
        found = await advisory_source.active_warnings(db_async, now)
        assert found.complete
        return [warning.identifier for warning in found.warnings]

    update_identifier, update_id = update.identifier, update.id
    assert await listed(captured) == [update_identifier]
    # A message whose time of sending is still to come stays out.
    await db_async.execute(
        update_rows(CapAlert)
        .where(CapAlert.id == update_id)
        .values(sent=utc_now() + timedelta(minutes=30))
    )
    assert await listed(captured) == []
    # Sent by the clock of the capture counts too, when the database's clock is behind.
    assert await listed(datetime.now(UTC) + timedelta(minutes=31)) == [
        update_identifier
    ]
    # What is over is judged at the capture.
    await db_async.execute(
        update_rows(CapAlert).where(CapAlert.id == update_id).values(sent=utc_now())
    )
    await db_async.execute(
        update_rows(CapInfo)
        .where(CapInfo.alert_id == update_id)
        .values(expires=utc_now() - timedelta(seconds=30))
    )
    db_async.expire_all()
    assert await listed(captured) == [update_identifier]
    assert await listed(datetime.now(UTC)) == []


def _starts_later() -> dict[str, Any]:
    """The text of a warning that takes effect in an hour."""
    now = datetime.now(UTC)
    return {
        **_VALID_PAYLOAD_DICT["info"][0],
        "effective": (now + timedelta(hours=1)).isoformat(),
        "onset": (now + timedelta(hours=1)).isoformat(),
        "expires": (now + timedelta(hours=4)).isoformat(),
    }


async def _shown_as_in_effect(db: AsyncSession) -> list[str]:
    warnings = await cap_service.public_warnings(session=db)
    shown = [a.identifier for group in warnings.groups for a in group.alerts]
    assert warnings.activeCount == len(shown)
    return shown


async def _published(db: AsyncSession) -> list[str]:
    active = await cap_service.public_latest_active(session=db)
    return [message.identifier for message in active.data]


async def test_an_update_is_in_effect_only_from_its_start_and_published_at_once(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    assert await _shown_as_in_effect(db_async) == [alert.identifier]
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update",
            references=[await reference_of(db_async, alert)],
            info=[_starts_later()],
        ),
    )
    update, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )

    assert await state_of(db_async, alert) != CapLifecycleState.PUBLISHED
    assert await _shown_as_in_effect(db_async) == []
    assert await _published(db_async) == [update.identifier]

    # The same for a correction of that Update, which has not started either.
    correction, _ = await publish_update_of(db_async, user, update.id)
    assert await _shown_as_in_effect(db_async) == []
    assert await _published(db_async) == [correction.identifier]


async def test_a_correction_of_a_warning_that_has_not_started_waits_for_its_start(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user, info=[_starts_later()])
    assert await _shown_as_in_effect(db_async) == []

    correction, _ = await publish_update_of(db_async, user, alert.id)

    assert await state_of(db_async, correction) == CapLifecycleState.PUBLISHED
    assert await _shown_as_in_effect(db_async) == []


# ---- The check says when an Update leaves a time without a warning ---------------


async def _gap(
    db: AsyncSession,
    user: Any,
    old: CapAlertPublic,
    *info: dict[str, Any],
    msg_type: str = "Update",
) -> list[str]:
    """What the check of a new message says about the time before its start."""
    references = [await reference_of(db, old)] if msg_type == "Update" else []
    draft = await cap_service.create_alert(
        session=db,
        current_user=user,
        payload=payload(msg_type=msg_type, references=references, info=list(info)),
    )
    result = await cap_service.validate_alert(
        session=db, current_user=user, alert_id=draft.id
    )
    assert result.is_valid is True
    return [text for text in result.warnings if "neither of them" in text]


async def test_the_check_says_when_an_update_leaves_a_time_without_a_warning(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    later = _starts_later()
    start = datetime.fromisoformat(later["effective"])

    assert await _gap(db_async, user, alert, later) == [
        "The warning it replaces ends when this Update is published. Until "
        f"{start:%Y-%m-%dT%H:%MZ} neither of them is in effect."
    ]


def _all_clear(start: timedelta | None) -> dict[str, Any]:
    """An All Clear for another area, from now or from a time after now."""
    return {
        **_VALID_PAYLOAD_DICT["info"][0],
        "areas": [{"area_desc": "Carriacou", "kind": "AREA"}],
        "effective": None if start is None else (datetime.now(UTC) + start).isoformat(),
        "headline": "The heavy rain is over",
        "response_types": ["AllClear"],
    }


@pytest.mark.parametrize(
    "clear_from",
    [None, timedelta(minutes=-1), timedelta(minutes=30)],
    ids=["from its publication", "from now", "before the warning"],
)
async def test_an_all_clear_does_not_hide_a_time_without_a_warning(
    db_async: AsyncSession, clear_from: timedelta | None
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    later = _starts_later()
    start = datetime.fromisoformat(later["effective"])

    # The time in the sentence is the start of the warning, not of the All Clear.
    assert await _gap(db_async, user, alert, _all_clear(clear_from), later) == [
        "The warning it replaces ends when this Update is published. Until "
        f"{start:%Y-%m-%dT%H:%MZ} neither of them is in effect."
    ]


async def test_an_update_that_is_only_an_all_clear_is_told_by_its_own_start(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    assert await _gap(db_async, user, alert, _all_clear(None)) == []
    assert len(await _gap(db_async, user, alert, _all_clear(timedelta(hours=1)))) == 1


@pytest.mark.parametrize("start", [None, timedelta(0), timedelta(hours=-1)])
async def test_the_check_says_nothing_of_an_update_that_starts_at_once(
    db_async: AsyncSession, start: timedelta | None
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    effective = None if start is None else (datetime.now(UTC) + start).isoformat()
    info = {**_VALID_PAYLOAD_DICT["info"][0], "effective": effective}
    assert await _gap(db_async, user, alert, info) == []


async def test_the_check_says_nothing_of_a_new_alert_that_starts_later(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    later = _starts_later()
    assert await _gap(db_async, user, alert, later, msg_type="Alert") == []


@pytest.mark.parametrize(
    "old",
    [
        {"expires": timedelta(minutes=-1)},
        {"effective": timedelta(hours=1)},
        {"response_types": ["AllClear"]},
    ],
    ids=["over", "not started", "an All Clear"],
)
async def test_the_check_says_nothing_when_the_old_warning_is_not_in_effect(
    db_async: AsyncSession, old: dict[str, Any]
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    values = {
        name: utc_now() + value if isinstance(value, timedelta) else value
        for name, value in old.items()
    }
    await db_async.execute(
        update_rows(CapInfo).where(CapInfo.alert_id == alert.id).values(**values)
    )
    await db_async.commit()
    assert await _gap(db_async, user, alert, _starts_later()) == []


# ---- Rule 3: after a Cancel nothing is active -----------------------------------


async def test_after_a_cancel_the_cancelled_message_is_in_no_active_list(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    update, _ = await publish_update_of(db_async, user, alert.id)
    assert (await cap_service.public_latest_active(session=db_async)).count == 1

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=update.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )

    active = await cap_service.public_latest_active(session=db_async)
    assert active.count == 0
    warnings = await cap_service.public_warnings(session=db_async)
    assert warnings.activeCount == 0
    live = (
        (
            await db_async.execute(
                select(CapAlert.identifier).where(
                    CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    CapAlert.msg_type.in_(
                        {CapMessageType.ALERT, CapMessageType.UPDATE}
                    ),
                )
            )
        )
        .scalars()
        .all()
    )
    assert live == []
    past = {
        item.identifier
        for item in (await cap_service.public_past_alerts(session=db_async)).data
    }
    assert {alert.identifier, update.identifier} <= past


# ---- Rule 4: what cannot be updated, cancelled or referenced --------------------


async def test_a_cancelled_message_cannot_be_cancelled_again(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    with pytest.raises(CapStateError):
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapAlertAction(note="Again"),
        )
    cancels = (
        (
            await db_async.execute(
                select(CapAlert).where(CapAlert.msg_type == CapMessageType.CANCEL)
            )
        )
        .scalars()
        .all()
    )
    assert len(cancels) == 1


async def test_an_expired_message_can_be_neither_updated_nor_cancelled(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    await publish_update_of(db_async, user, alert.id)  # retires `alert`
    assert await state_of(db_async, alert) == CapLifecycleState.EXPIRED

    with pytest.raises(CapStateError):
        await cap_service.issue_update(
            session=db_async, current_user=user, alert_id=alert.id
        )
    with pytest.raises(CapStateError):
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapAlertAction(note="Too late"),
        )
    assert await state_of(db_async, alert) == CapLifecycleState.EXPIRED


async def test_a_cancel_message_can_be_neither_cancelled_nor_updated(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Over"),
    )
    cancel = await cancel_message_for(db_async, alert.identifier)

    with pytest.raises(CapStateError):
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=cancel.id,
            payload=CapAlertAction(note="Cancel the cancel"),
        )
    with pytest.raises(CapStateError):
        await cap_service.issue_update(
            session=db_async, current_user=user, alert_id=cancel.id
        )


@pytest.mark.parametrize("msg_type", ["Update", "Cancel"])
async def test_a_message_that_was_never_published_cannot_be_referenced(
    db_async: AsyncSession, msg_type: str
) -> None:
    user = await make_user(db_async, superuser=True)
    published, _ = await publish_new(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async, current_user=user, payload=payload()
    )
    row = await db_async.get(CapAlert, draft.id)
    assert row is not None
    reference = CapReferenceCreate(
        sender=row.sender, identifier=row.identifier, sent=row.sent.replace(tzinfo=UTC)
    )
    follow_up = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(msg_type=msg_type, note="Ended", references=[reference]),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=follow_up.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, published) == CapLifecycleState.PUBLISHED
    assert await state_of(db_async, draft) == CapLifecycleState.DRAFT


@pytest.mark.parametrize("msg_type", ["Update", "Cancel"])
async def test_a_cancelled_message_cannot_be_referenced_by_a_later_message(
    db_async: AsyncSession, msg_type: str
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    reference = await reference_of(db_async, alert)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    follow_up = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(msg_type=msg_type, note="Late", references=[reference]),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=follow_up.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, alert) == CapLifecycleState.CANCELLED


async def test_a_message_that_is_not_in_force_cannot_be_referenced_by_an_update(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    old_reference = await reference_of(db_async, alert)
    update, _ = await publish_update_of(db_async, user, alert.id)  # retires `alert`
    late = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(msg_type="Update", references=[old_reference]),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=late.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, update) == CapLifecycleState.PUBLISHED


@pytest.mark.parametrize("msg_type", ["Update", "Cancel"])
async def test_a_reference_to_another_sender_is_refused_for_update_and_cancel(
    db_async: AsyncSession, msg_type: str
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    follow_up = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            sender="another-authority.example",
            msg_type=msg_type,
            note="Not ours",
            references=[await reference_of(db_async, alert)],
        ),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=follow_up.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, alert) == CapLifecycleState.PUBLISHED


async def test_a_reference_with_the_wrong_sent_time_or_sender_text_is_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    good = await reference_of(db_async, alert)
    from datetime import timedelta

    for bad in (
        good.model_copy(update={"sent": good.sent - timedelta(seconds=1)}),
        good.model_copy(update={"sender": "another-authority.example"}),
    ):
        follow_up = await cap_service.create_alert(
            session=db_async,
            current_user=user,
            payload=payload(msg_type="Update", references=[bad]),
        )
        with pytest.raises(cap_service.CapValidationFailedError):
            await _publish_approved(
                session=db_async,
                current_user=user,
                alert_id=follow_up.id,
                payload=CapPublishAction(),
            )
    assert await state_of(db_async, alert) == CapLifecycleState.PUBLISHED


async def test_a_reference_to_a_message_of_another_scope_is_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    follow_up = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update",
            scope="Restricted",
            restriction="Responders only",
            references=[await reference_of(db_async, alert)],
        ),
    )
    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=follow_up.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, alert) == CapLifecycleState.PUBLISHED


# ---- Rule 5: CAP 1.2 values, offsets and unique identifiers ---------------------

_INFO_WITH_TIMES = {
    **_VALID_PAYLOAD_DICT["info"][0],
    "effective": "2026-01-01T00:00:00+00:00",
    "onset": "2026-01-01T01:00:00+00:00",
}


async def test_every_message_in_a_chain_is_valid_cap_with_offsets_and_unique_identifiers(
    db_async: AsyncSession,
) -> None:
    schema = etree.XMLSchema(etree.parse(str(SCHEMA_PATH)))
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user, info=[_INFO_WITH_TIMES])
    first, _ = await publish_update_of(db_async, user, alert.id)
    second, _ = await publish_update_of(db_async, user, first.id)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=second.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db_async, second.identifier)

    identifiers = [m.identifier for m in (alert, first, second, cancel)]
    assert len(set(identifiers)) == 4
    for message, msg_type in (
        (alert, "Alert"),
        (first, "Update"),
        (second, "Update"),
        (cancel, "Cancel"),
    ):
        document = await snapshot_xml(db_async, message.identifier)
        schema.assertValid(document)
        assert document.find("cap:msgType", NS).text == msg_type
        assert document.find("cap:status", NS).text in {
            "Actual",
            "Exercise",
            "System",
            "Test",
            "Draft",
        }
        assert document.find("cap:scope", NS).text in {
            "Public",
            "Restricted",
            "Private",
        }
        times = [
            element.text
            for tag in ("sent", "effective", "onset", "expires")
            for element in document.iterfind(f".//cap:{tag}", NS)
        ]
        assert times
        assert all(CAP_DATETIME.match(value or "") for value in times), times
        assert not any("Z" in (value or "") for value in times)
    # Information carried over from the original keeps its effective and onset times.
    update_times = {
        e.tag.rsplit("}", 1)[1]
        for e in (await snapshot_xml(db_async, first.identifier)).iterfind(
            ".//cap:info/*", NS
        )
    }
    assert {"effective", "onset", "expires"} <= update_times


@pytest.mark.parametrize("status", [s.value for s in CapStatus])
@pytest.mark.parametrize("scope", ["Public", "Restricted", "Private"])
async def test_status_and_scope_in_generated_xml_are_cap_1_2_values(
    db_async: AsyncSession, status: str, scope: str
) -> None:
    schema = etree.XMLSchema(etree.parse(str(SCHEMA_PATH)))
    user = await make_user(db_async, superuser=True)
    extra: dict[str, Any] = {}
    if scope == "Restricted":
        extra["restriction"] = "Responders only"
    if scope == "Private":
        extra["addresses"] = ["ops@example.test"]
    message, _ = await publish_new(db_async, user, status=status, scope=scope, **extra)

    document = await snapshot_xml(db_async, message.identifier)
    schema.assertValid(document)
    assert document.find("cap:status", NS).text == status
    assert document.find("cap:scope", NS).text == scope
    assert document.find("cap:msgType", NS).text == "Alert"
    assert message.identifier == document.find("cap:identifier", NS).text


# ---- A copy is a new warning ---------------------------------------------------


async def publish_copy_of(
    db: AsyncSession, user: Any, alert_id: Any, status: CapStatus
) -> CapAlertPublic:
    """Copy a message, make it real or keep it practice, and publish it."""
    copy = await cap_service.duplicate_alert(
        session=db, current_user=user, alert_id=alert_id
    )
    await cap_service.update_alert(
        session=db,
        current_user=user,
        alert_id=copy.id,
        payload=CapAlertUpdate(status=status),
    )
    published, _ = await _publish_approved(
        session=db, current_user=user, alert_id=copy.id, payload=CapPublishAction()
    )
    return published


@pytest.mark.parametrize("status", [CapStatus.ACTUAL, CapStatus.EXERCISE])
@pytest.mark.parametrize("kind", [CapMessageType.UPDATE, CapMessageType.CANCEL])
async def test_a_copy_of_a_message_in_preparation_leaves_the_warning_in_force(
    db_async: AsyncSession, kind: CapMessageType, status: CapStatus
) -> None:
    user = await make_user(db_async, superuser=True)
    warning, _ = await publish_new(db_async, user, status=status)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            status=status,
            msg_type=kind,
            references=[await reference_of(db_async, warning)],
            note="Made-up reason.",
        ),
    )
    copy = await publish_copy_of(db_async, user, draft.id, status)
    assert await state_of(db_async, warning) == CapLifecycleState.PUBLISHED
    assert (copy.msg_type, copy.references) == (CapMessageType.ALERT, [])
    assert copy.note == (None if kind == CapMessageType.CANCEL else "Made-up reason.")


@pytest.mark.parametrize(
    ("hours", "copied"),
    [
        ((-3, -2, -1), (None, None, None)),
        ((-3, 2, 4), (None, 2, 4)),
    ],
    ids=["over", "running"],
)
async def test_a_copy_keeps_only_the_times_that_are_still_to_come(
    db_async: AsyncSession,
    hours: tuple[int, int, int],
    copied: tuple[int | None, ...],
) -> None:
    """The times of a warning that is over are not those of the next one. An Update goes
    on with the same warning, so it keeps them all, and both keep the headline. The desk
    cannot edit a second text: its times stay, or the copy could never go out."""
    user = await make_user(db_async, superuser=True)
    # As the service gives them: UTC without a zone.
    now = datetime.now(UTC).replace(microsecond=0, tzinfo=None)
    first = _VALID_PAYLOAD_DICT["info"][0]
    warning, _ = await publish_new(db_async, user, info=[first, first])

    def at(hour: int | None) -> datetime | None:
        return None if hour is None else now + timedelta(hours=hour)

    start, onset, end = (now + timedelta(hours=hour) for hour in hours)
    # As it is some hours later: nothing that has ended can be published.
    await db_async.execute(
        update_rows(CapInfo)
        .where(CapInfo.id.in_([info.id for info in warning.info]))
        .values(effective=start, onset=onset, expires=end)
    )
    await db_async.commit()

    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=warning.id
    )
    update, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=warning.id
    )

    def times(alert: CapAlertPublic) -> list[tuple[datetime | None, ...]]:
        return [(info.effective, info.onset, info.expires) for info in alert.info]

    whole = (start, onset, end)
    assert times(copy) == [tuple(at(hour) for hour in copied), whole]
    assert times(update) == [whole, whole]
    assert (
        [info.headline for info in copy.info]
        == [info.headline for info in update.info]
        == [first["headline"]] * 2
    )


async def test_a_copy_names_no_incident_and_an_update_keeps_it(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    warning, _ = await publish_new(db_async, user, incidents=["Made-up storm"])
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=warning.id
    )
    update, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=warning.id
    )
    assert (copy.incidents, update.incidents) == ([], ["Made-up storm"])


@pytest.mark.parametrize("status", [CapStatus.ACTUAL, CapStatus.EXERCISE])
async def test_a_copy_of_a_published_update_or_cancel_can_go_out(
    db_async: AsyncSession, status: CapStatus
) -> None:
    user = await make_user(db_async, superuser=True)
    warning, _ = await publish_new(db_async, user, status=status)
    update, _ = await publish_update_of(db_async, user, warning.id)
    copy = await publish_copy_of(db_async, user, update.id, status)
    assert (copy.msg_type, copy.references) == (CapMessageType.ALERT, [])
    assert await state_of(db_async, update) == CapLifecycleState.PUBLISHED

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=update.id,
        payload=CapAlertAction(note="Made-up reason."),
    )
    # That Cancel has no text, so its copy is an empty new warning to write.
    cancel = await cancel_message_for(db_async, update.identifier)
    again = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=cancel.id
    )
    assert (again.msg_type, again.references, again.note, again.info) == (
        CapMessageType.ALERT,
        [],
        None,
        [],
    )
    assert await state_of(db_async, copy) == CapLifecycleState.PUBLISHED
