"""An Update or Cancel names every earlier unexpired message of its warning (#913).

The message it replaces comes first, then the older ones, newest first. A receiver
that missed a message in between still withdraws the first one. Synthetic data only.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from lxml import etree
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import public_queries
from src.cap import service as cap_service
from src.cap.exceptions import CapStateError, CapValidationFailedError
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapInfo,
    CapLifecycleState,
    CapReference,
    CapStatus,
)
from src.cap.publish import pictures
from src.cap.router import _rss_xml
from src.cap.schemas import (
    CapAlertAction,
    CapAlertPublic,
    CapEmergencyPublish,
    CapPublishAction,
)
from tests.factories import make_user

from .test_cap_lineage import (
    _INFO_WITH_TIMES,
    NS,
    cancel_message_for,
    payload,
    publish_new,
    publish_update_of,
    reference_of,
    reference_text,
    snapshot_xml,
)
from .test_cap_schema import SCHEMA_PATH
from .test_cap_state_machine import _publish_approved

pytestmark = pytest.mark.asyncio


async def _entry(db: AsyncSession, message: CapAlertPublic) -> str:
    """``sender,identifier,sent`` exactly as the message's own XML states them."""
    document = await snapshot_xml(db, message.identifier)
    return ",".join(
        document.find(f"cap:{name}", NS).text
        for name in ("sender", "identifier", "sent")
    )


async def _references(db: AsyncSession, message: CapAlertPublic) -> list[str]:
    document = await snapshot_xml(db, message.identifier)
    element = document.find("cap:references", NS)
    return element.text.split() if element is not None else []


async def _cancel(
    db: AsyncSession, user: Any, message: CapAlertPublic
) -> CapAlertPublic:
    await cap_service.cancel_alert(
        session=db,
        current_user=user,
        alert_id=message.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    return await cancel_message_for(db, message.identifier)


async def _chain(db: AsyncSession, user: Any, **changes: Any) -> list[CapAlertPublic]:
    alert, _ = await publish_new(db, user, **changes)
    first, _ = await publish_update_of(db, user, alert.id)
    second, _ = await publish_update_of(db, user, first.id)
    return [alert, first, second]


async def test_each_message_names_the_one_it_replaces_then_every_earlier_one(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    cancel = await _cancel(db_async, user, second)

    assert await _references(db_async, alert) == []
    assert await _references(db_async, first) == [await _entry(db_async, alert)]
    assert await _references(db_async, second) == [
        await _entry(db_async, first),
        await _entry(db_async, alert),
    ]
    assert await _references(db_async, cancel) == [
        await _entry(db_async, second),
        await _entry(db_async, first),
        await _entry(db_async, alert),
    ]
    assert [r.sequence for r in cancel.references] == [0, 1, 2]


async def test_a_cancel_message_published_through_the_desk_names_the_chain_too(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Cancel",
            note="Ended",
            references=[await reference_of(db_async, second)],
        ),
    )
    published, _snapshot = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    assert reference_text(published)[1:] == [
        await _entry(db_async, first),
        await _entry(db_async, alert),
    ]
    assert await _references(db_async, published) == reference_text(published)


async def _set_expires(
    db: AsyncSession, message: CapAlertPublic, value: datetime | None
) -> None:
    await db.execute(
        update(CapInfo).where(CapInfo.alert_id == message.id).values(expires=value)
    )
    await db.commit()


async def test_an_earlier_message_with_every_block_expired_is_left_out(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    past = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=1)
    await _set_expires(db_async, alert, past)
    third, _ = await publish_update_of(db_async, user, second.id)
    assert [r.identifier for r in third.references] == [
        second.identifier,
        first.identifier,
    ]


async def test_an_earlier_message_without_an_expiry_or_with_one_open_block_stays(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    # Without any expiry time the Canadian rule keeps it in.
    await _set_expires(db_async, alert, None)
    cancel = await _cancel(db_async, user, second)
    assert [r.identifier for r in cancel.references] == [
        second.identifier,
        first.identifier,
        alert.identifier,
    ]

    # One block expired and one still open: it stays.
    user2 = await make_user(db_async, superuser=True)
    base = {**_INFO_WITH_TIMES}
    two = [base, {**base, "language": "fr"}]
    alert2, _ = await publish_new(db_async, user2, info=two)
    rows = (
        await db_async.scalars(
            select(CapInfo)
            .where(CapInfo.alert_id == alert2.id)
            .order_by(CapInfo.sequence)
        )
    ).all()
    rows[0].expires = datetime.now(UTC).replace(tzinfo=None) - timedelta(hours=1)
    db_async.add(rows[0])
    await db_async.commit()
    first2, _ = await publish_update_of(db_async, user2, alert2.id)
    second2, _ = await publish_update_of(db_async, user2, first2.id)
    assert [r.identifier for r in second2.references] == [
        first2.identifier,
        alert2.identifier,
    ]


async def test_an_imported_warning_adds_nothing_and_its_update_is_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    row = await db_async.get(CapAlert, alert.id)
    assert row is not None
    row.import_source = "feed"
    await db_async.commit()
    cancel = await _cancel(db_async, user, second)
    assert [r.identifier for r in cancel.references] == [
        second.identifier,
        first.identifier,
    ]
    # An imported alert itself is never updated by this service.
    imported, _ = await publish_new(db_async, user)
    row = await db_async.get(CapAlert, imported.id)
    assert row is not None
    row.import_source = "manual"
    await db_async.commit()
    with pytest.raises(CapStateError):
        await cap_service.issue_update(
            session=db_async, current_user=user, alert_id=imported.id
        )


async def test_exercise_and_actual_chains_are_never_mixed(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    exercise = await _chain(db_async, user, status="Exercise")
    actual = await _chain(db_async, user)
    exercise_cancel = await _cancel(db_async, user, exercise[-1])
    actual_cancel = await _cancel(db_async, user, actual[-1])
    assert {r.identifier for r in exercise_cancel.references} == {
        m.identifier for m in exercise
    }
    assert {r.identifier for r in actual_cancel.references} == {
        m.identifier for m in actual
    }
    # A message that changed status after it was sent is not named.
    third = await _chain(db_async, user)
    row = await db_async.get(CapAlert, third[0].id)
    assert row is not None
    row.status = CapStatus.TEST
    await db_async.commit()
    cancel = await _cancel(db_async, user, third[-1])
    assert third[0].identifier not in [r.identifier for r in cancel.references]


async def test_the_longest_chain_is_valid_cap(db_async: AsyncSession) -> None:
    schema = etree.XMLSchema(etree.parse(str(SCHEMA_PATH)))
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user, info=[_INFO_WITH_TIMES])
    messages = [alert]
    for _step in range(3):
        newer, _ = await publish_update_of(db_async, user, messages[-1].id)
        messages.append(newer)
    messages.append(await _cancel(db_async, user, messages[-1]))
    for message in messages:
        schema.assertValid(await snapshot_xml(db_async, message.identifier))
    assert len(await _references(db_async, messages[-1])) == 4


async def test_public_list_rss_and_desk_follow_each_message_of_the_chain(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)

    async def desk(message: CapAlertPublic) -> CapAlertPublic:
        return await cap_service.get_alert(
            session=db_async, current_user=user, alert_id=message.id
        )

    # Before the Cancel: each message points at the one that replaced it.
    assert (await desk(alert)).replaced_by_identifier == first.identifier
    assert (await desk(first)).replaced_by_identifier == second.identifier
    assert (await desk(second)).replaced_by_identifier is None
    cancel = await _cancel(db_async, user, second)
    # After it: the cycle is still followed one step at a time, and the cancel shows.
    assert (await desk(alert)).replaced_by_identifier == first.identifier
    assert (await desk(alert)).cancelled_by_identifier == cancel.identifier
    assert (await desk(second)).cancelled_by_identifier == cancel.identifier
    for message, successor in ((alert, first), (first, second)):
        public = await public_queries.public_alert_by_identifier(
            session=db_async, identifier=message.identifier
        )
        assert public.replaced_by_identifier == successor.identifier
        assert public.cancellation_reason == "Hazard has ended"
    past = await public_queries.public_past_alerts(session=db_async)
    shown = {item.identifier: item for item in past.data}
    assert shown[alert.identifier].replaced_by_identifier == first.identifier
    cancels = await public_queries.public_recent_cancels(session=db_async)
    rss = etree.fromstring(_rss_xml(cancels).encode())
    assert [t.text for t in rss.iter("title")][1:] == [
        f"Cancelled: {second.identifier}"
    ]


async def test_a_failure_reading_the_chain_never_blocks_a_cancel(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async, superuser=True)
    _alert, _first, second = await _chain(db_async, user)

    async def broken(*, session: AsyncSession, **_: Any) -> list[CapAlert]:
        # A database error ends the savepoint, not the Cancel around it.
        await session.execute(text("select 1 / 0"))
        return []

    monkeypatch.setattr(cap_service, "_walk_earlier", broken)
    cancel = await _cancel(db_async, user, second)
    assert [r.identifier for r in cancel.references] == [second.identifier]
    assert await _said_in_the_audit(db_async, second, "cancel")
    # The same through a Cancel message published from a draft.
    other = await _chain(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Cancel",
            note="Ended",
            references=[await reference_of(db_async, other[-1])],
        ),
    )
    published, _snapshot = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    assert [r.identifier for r in published.references] == [other[-1].identifier]
    assert await _said_in_the_audit(db_async, published, "publish")


async def _said_in_the_audit(
    db: AsyncSession, message: CapAlertPublic, action: str
) -> bool:
    """Whether the audit entry says that the earlier messages were not named."""
    entry = await db.scalar(
        select(CapAuditEvent).where(
            CapAuditEvent.alert_id == message.id, CapAuditEvent.action == action
        )
    )
    assert entry is not None
    return bool(entry.payload.get("earlier_messages_not_named"))


async def _audit_of(
    db: AsyncSession, message: CapAlertPublic, action: str
) -> dict[str, Any]:
    entry = await db.scalar(
        select(CapAuditEvent)
        .where(CapAuditEvent.alert_id == message.id, CapAuditEvent.action == action)
        .order_by(CapAuditEvent.created_at.desc())
        .limit(1)
    )
    assert entry is not None
    return dict(entry.payload)


async def _name(
    db: AsyncSession, message: CapAlertPublic, other: CapAlertPublic
) -> None:
    """Store a reference nobody checked, as an old or a changed row can hold one."""
    row = await db.get(CapAlert, other.id)
    assert row is not None
    db.add(
        CapReference(
            alert_id=message.id,
            sequence=9,
            sender=other.sender,
            identifier=other.identifier,
            sent=row.sent,
        )
    )
    await db.commit()


async def test_a_warning_that_was_never_replaced_is_never_named(
    db_async: AsyncSession,
) -> None:
    """An Alert, and an Update, that carry a reference to a separate warning in force."""
    user = await make_user(db_async, superuser=True)
    other, _ = await publish_new(db_async, user)
    alert, _ = await publish_new(db_async, user)
    await _name(db_async, alert, other)
    update_, _ = await publish_update_of(db_async, user, alert.id)
    assert [r.identifier for r in update_.references] == [alert.identifier]
    await _still_in_force(db_async, other)
    await _name(db_async, update_, other)
    newer, _ = await publish_update_of(db_async, user, update_.id)
    cancel = await _cancel(db_async, user, newer)
    assert [r.identifier for r in newer.references] == [
        update_.identifier,
        alert.identifier,
    ]
    assert [r.identifier for r in cancel.references] == [
        newer.identifier,
        update_.identifier,
        alert.identifier,
    ]


async def test_a_cancel_after_such_an_alert_leaves_the_other_warning_alone(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    other, _ = await publish_new(db_async, user)
    alert, _ = await publish_new(db_async, user)
    await _name(db_async, alert, other)
    cancel = await _cancel(db_async, user, alert)
    assert [r.identifier for r in cancel.references] == [alert.identifier]
    await _still_in_force(db_async, other)


async def _still_in_force(db: AsyncSession, message: CapAlertPublic) -> None:
    """In force in our records, on its picture and in the public list."""
    row = await db.get(CapAlert, message.id)
    assert row is not None
    await db.refresh(row)
    assert row.lifecycle_state == CapLifecycleState.PUBLISHED
    now = datetime.now(UTC).replace(tzinfo=None)
    standing, _key = await pictures.state_of(session=db, alert=row, now=now)
    assert standing == "current"
    active = await public_queries.public_latest_active(session=db)
    shown = {item.identifier: item for item in active.data}
    assert shown[message.identifier].replaced_by_identifier is None


@pytest.mark.parametrize("step", ["submit", "publish", "emergency"])
async def test_a_new_alert_with_references_is_refused(
    db_async: AsyncSession, step: str
) -> None:
    """On submit too, and on publish for a draft that was approved before the rule."""
    user = await make_user(db_async, superuser=True)
    other, _ = await publish_new(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async, current_user=user, payload=payload()
    )
    steps = {"session": db_async, "current_user": user, "alert_id": draft.id}
    if step == "publish":
        await cap_service.submit_alert(**steps, payload=CapAlertAction())
        await cap_service.approve_alert(**steps, payload=CapAlertAction())
    await _name(db_async, draft, other)
    row = await db_async.get(CapAlert, draft.id)
    assert row is not None
    before = row.lifecycle_state
    call, action = {
        "submit": (cap_service.submit_alert, CapAlertAction()),
        "publish": (cap_service.publish_alert, CapPublishAction()),
        "emergency": (
            cap_service.emergency_publish_alert,
            CapEmergencyPublish(reason="Duty decision"),
        ),
    }[step]
    with pytest.raises(CapValidationFailedError, match="an Alert takes no references"):
        await call(**steps, payload=action)
    await db_async.rollback()
    await db_async.refresh(row)
    assert row.lifecycle_state == before


async def test_an_update_that_replaced_two_warnings_passes_both_on(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    one, _ = await publish_new(db_async, user)
    two, _ = await publish_new(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update",
            references=[
                await reference_of(db_async, one),
                await reference_of(db_async, two),
            ],
        ),
    )
    both, _snapshot = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    cancel = await _cancel(db_async, user, both)
    named = [r.identifier for r in cancel.references]
    assert named == [both.identifier, two.identifier, one.identifier]


async def test_the_walk_stops_at_its_limit_and_says_so(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(cap_service, "MAX_EARLIER_MESSAGES", 2)
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    third, _ = await publish_update_of(db_async, user, second.id)
    with caplog.at_level("WARNING"):
        cancel = await _cancel(db_async, user, third)
    named = [r.identifier for r in cancel.references]
    assert named == [third.identifier, second.identifier, first.identifier]
    assert alert.identifier not in named
    assert "cap reference chain cut" in caplog.text
    entry = await _audit_of(db_async, third, "cancel")
    assert entry["earlier_messages_cut"] is True


async def test_the_limit_counts_messages_also_of_one_update(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One Update can replace many warnings: they are not all read in one go."""
    monkeypatch.setattr(cap_service, "MAX_EARLIER_MESSAGES", 2)
    user = await make_user(db_async, superuser=True)
    several = [(await publish_new(db_async, user))[0] for _ in range(4)]
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update",
            references=[await reference_of(db_async, one) for one in several],
        ),
    )
    joined, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    cancel = await _cancel(db_async, user, joined)
    named = [r.identifier for r in cancel.references]
    assert named[0] == joined.identifier
    assert set(named[1:]) == {several[0].identifier, several[1].identifier}
    entry = await _audit_of(db_async, joined, "cancel")
    assert entry["earlier_messages_cut"] is True


async def test_a_loop_in_the_stored_references_ends_the_walk(
    db_async: AsyncSession,
) -> None:
    """Two Updates that each say they ended the other: every message is named once."""
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    third, _ = await publish_update_of(db_async, user, second.id)
    rows = [await db_async.get(CapAlert, item.id) for item in (first, second)]
    one, two = rows
    assert one is not None
    assert two is not None
    # `second` ended `first`. Now `first` also names `second` and ended it.
    db_async.add(
        CapReference(
            alert_id=one.id,
            sequence=5,
            sender=two.sender,
            identifier=two.identifier,
            sent=two.sent,
        )
    )
    two.expired_at = one.published_at
    # `third` still leads to `second`: it ended it at the same instant now.
    newest = await db_async.get(CapAlert, third.id)
    assert newest is not None
    newest.published_at = one.published_at
    await db_async.commit()
    cancel = await _cancel(db_async, user, third)
    named = [r.identifier for r in cancel.references]
    assert named[0] == third.identifier
    assert sorted(named[1:]) == sorted(
        [second.identifier, first.identifier, alert.identifier]
    )


async def test_a_copy_of_an_update_names_only_the_direct_message(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    _alert, first, second = await _chain(db_async, user)
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=second.id
    )
    assert [r.identifier for r in copy.references] == [first.identifier]


async def test_a_copy_keeps_every_message_that_somebody_chose(
    db_async: AsyncSession,
) -> None:
    """Two warnings joined by one Update: both stay, the chain behind them does not."""
    user = await make_user(db_async, superuser=True)
    _alert, first, second = await _chain(db_async, user)
    other, _ = await publish_new(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Update",
            references=[
                await reference_of(db_async, second),
                await reference_of(db_async, other),
            ],
        ),
    )
    joined, _ = await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    assert first.identifier in [r.identifier for r in joined.references]
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=joined.id
    )
    assert [r.identifier for r in copy.references] == [
        second.identifier,
        other.identifier,
    ]


async def test_a_copy_of_an_answer_keeps_its_references(
    db_async: AsyncSession,
) -> None:
    """Nothing is ever added to an Ack, so nothing is taken from its copy."""
    user = await make_user(db_async, superuser=True)
    one, _ = await publish_new(db_async, user)
    two, _ = await publish_new(db_async, user)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=payload(
            msg_type="Ack",
            references=[
                await reference_of(db_async, one),
                await reference_of(db_async, two),
            ],
        ),
    )
    row = await db_async.get(CapAlert, draft.id)
    assert row is not None
    row.published_at = datetime.now(UTC).replace(tzinfo=None)
    await db_async.commit()
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=draft.id
    )
    assert [r.identifier for r in copy.references] == [
        one.identifier,
        two.identifier,
    ]
