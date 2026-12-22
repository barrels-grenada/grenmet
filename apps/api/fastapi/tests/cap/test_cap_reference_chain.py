"""An Update or Cancel names every earlier unexpired message of its warning (#913).

The message it replaces comes first, then the older ones, newest first. A receiver
that missed a message in between still withdraws the first one. Synthetic data only.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from lxml import etree
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import public_queries
from src.cap import service as cap_service
from src.cap.exceptions import CapStateError
from src.cap.models import CapAlert, CapInfo, CapReference, CapStatus
from src.cap.router import _rss_xml
from src.cap.schemas import CapAlertAction, CapAlertPublic, CapPublishAction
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

    async def broken(**_: Any) -> list[CapAlert]:
        raise RuntimeError("chain unreadable")

    monkeypatch.setattr(cap_service, "_walk_earlier", broken)
    cancel = await _cancel(db_async, user, second)
    assert [r.identifier for r in cancel.references] == [second.identifier]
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


async def test_a_loop_in_the_stored_references_ends_the_walk(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, first, second = await _chain(db_async, user)
    newest = await db_async.get(CapAlert, second.id)
    assert newest is not None
    db_async.add(
        CapReference(
            alert_id=alert.id,
            sequence=0,
            sender=second.sender,
            identifier=second.identifier,
            sent=newest.sent,
        )
    )
    await db_async.commit()
    cancel = await _cancel(db_async, user, second)
    assert [r.identifier for r in cancel.references] == [
        second.identifier,
        first.identifier,
        alert.identifier,
    ]


async def test_a_copy_of_an_update_names_only_the_direct_message(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    _alert, first, second = await _chain(db_async, user)
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=second.id
    )
    assert [r.identifier for r in copy.references] == [first.identifier]
