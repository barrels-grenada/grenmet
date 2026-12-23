"""CAP warnings in the ops log: events published by CAP, one entry per alert and step."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.auth.models import User
from src.baseline.models import ApprovalPolicy
from src.cap import events as cap_events
from src.cap import service as cap_service
from src.cap.mapping import _to_public
from src.cap.models import CapMessageType
from src.cap.schemas import CapAlertAction, CapAlertCreate, CapPublishAction
from src.hazard_library.cap_codes import CapSeverity
from src.integration_events import IntegrationEvent
from src.opslog import outbox_handlers, warning_handlers
from src.opslog.messages import ENTRY_POST_TOPIC
from src.opslog.models import OpsLogEntry
from src.opslog.register import DOMAIN
from src.utils.datetime import utc_now
from tests.cap.parts import add_part, message, now_and_later, refer
from tests.cap.test_cap_state_machine import _VALID_PAYLOAD_DICT
from tests.factories import make_user
from tests.opslog.test_opslog_outbox import _add_log, _org

pytestmark = pytest.mark.asyncio

assert outbox_handlers.entry_post is not None


def _event(name: str, alert_id: str, **data: object) -> IntegrationEvent:
    payload = {
        "alert_id": alert_id,
        "identifier": f"GD-{alert_id}",
        "headline": "Yellow warning: heavy rain",
        "severity": "Moderate",
        "area_desc": "Grenada",
        "expires": utc_now() + timedelta(hours=6),
        **data,
    }
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher="cap",
        organisation_id=None,
        occurred_at=utc_now(),
        data=cap_events.AlertEvent.model_validate(payload),
    )


async def _handle(db: AsyncSession, event: IntegrationEvent) -> None:
    await warning_handlers.on_cap_alert(db, event)
    await db.commit()
    await outbox.drain(db, only_topics=[ENTRY_POST_TOPIC])


async def _entries(db: AsyncSession, org: str) -> list[OpsLogEntry]:
    return list(
        (
            await db.scalars(
                select(OpsLogEntry)
                .where(OpsLogEntry.organisation_id == org)
                .order_by(OpsLogEntry.created_at)
            )
        ).all()
    )


@pytest.fixture
async def gaa(db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> str:
    org = await _org(db_async)
    await _add_log(db_async, org)
    monkeypatch.setattr(warning_handlers, "CAP_ORGANISATION_ID", org)
    return org


async def test_manifests_declare_and_follow_the_three_cap_events() -> None:
    names = {"cap.alert_issued", "cap.alert_updated", "cap.alert_cancelled"}
    catalogue = integration_events.catalogue()
    assert names <= set(catalogue.events)
    followed = {c.event for c in DOMAIN.consumes if c.handler.endswith(":on_cap_alert")}
    assert followed == names


async def test_an_issued_warning_writes_one_entry_even_if_it_arrives_twice(
    db_async: AsyncSession, gaa: str
) -> None:
    event = _event("cap.alert_issued", "a-1")
    await _handle(db_async, event)
    await _handle(db_async, event)
    entries = await _entries(db_async, gaa)
    assert len(entries) == 1
    assert (
        "CAP warning issued: Yellow warning: heavy rain (Moderate), Grenada"
        in entries[0].text
    )
    assert (entries[0].source_kind, entries[0].source_id) == ("cap.alert", "a-1")


async def test_each_step_of_an_alert_gets_its_own_entry(
    db_async: AsyncSession, gaa: str
) -> None:
    await _handle(db_async, _event("cap.alert_issued", "a-1"))
    await _handle(db_async, _event("cap.alert_updated", "a-1"))
    await _handle(
        db_async, _event("cap.alert_cancelled", "a-1", note="Issued in error")
    )
    texts = [e.text for e in await _entries(db_async, gaa)]
    assert len(texts) == 3
    assert "updated" in texts[1]
    assert "cancelled" in texts[2]
    assert "Reason: Issued in error" in texts[2]


async def test_a_cancel_without_wording_names_the_alert_it_withdraws(
    db_async: AsyncSession, gaa: str
) -> None:
    await _handle(
        db_async,
        _event(
            "cap.alert_cancelled",
            "a-2",
            headline=None,
            event=None,
            references_identifier="GD-original",
        ),
    )
    assert "cancelled: GD-original" in (await _entries(db_async, gaa))[0].text


async def test_unknown_cap_event_is_ignored(db_async: AsyncSession, gaa: str) -> None:
    await _handle(db_async, _event("cap.alert_expired", "a-1"))
    assert await _entries(db_async, gaa) == []


async def _event_rows(db: AsyncSession, name: str) -> list[outbox.Outbox]:
    return list(
        (
            await db.scalars(
                select(outbox.Outbox).where(
                    outbox.Outbox.topic == f"event:opslog:{name}"
                )
            )
        ).all()
    )


async def _publish(db: AsyncSession, user: User, **overrides: object) -> uuid.UUID:
    if await db.get(ApprovalPolicy, "cap") is None:
        db.add(ApprovalPolicy(key="cap", allow_self_approval=True))
        await db.commit()
    alert = await cap_service.create_alert(
        session=db,
        current_user=user,
        payload=CapAlertCreate.model_validate({**_VALID_PAYLOAD_DICT, **overrides}),
    )
    await cap_service.submit_alert(
        session=db, current_user=user, alert_id=alert.id, payload=CapAlertAction()
    )
    await cap_service.approve_alert(
        session=db, current_user=user, alert_id=alert.id, payload=CapAlertAction()
    )
    await cap_service.publish_alert(
        session=db, current_user=user, alert_id=alert.id, payload=CapPublishAction()
    )
    return alert.id


async def test_publishing_and_cancelling_an_actual_alert_publishes_cap_events(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    alert_id = await _publish(db_async, user)
    issued = await _event_rows(db_async, "cap.alert_issued")
    assert len(issued) == 1
    assert issued[0].payload["data"]["alert_id"] == str(alert_id)
    assert issued[0].organisation_id is None

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert_id,
        payload=CapAlertAction(note="Issued in error"),
    )
    cancelled = await _event_rows(db_async, "cap.alert_cancelled")
    assert len(cancelled) == 1
    data = cancelled[0].payload["data"]
    assert data["headline"] == "Heavy rain warning"
    assert data["note"] == "Issued in error"


async def test_a_cap_event_tells_the_most_severe_block(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    weaker = {**_VALID_PAYLOAD_DICT["info"][0], "severity": "Moderate"}
    stronger = {
        **_VALID_PAYLOAD_DICT["info"][0],
        "severity": "Extreme",
        "headline": "Red heavy rain warning",
    }
    alert_id = await _publish(db_async, user, info=[weaker, stronger])
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert_id,
        payload=CapAlertAction(note="Issued in error"),
    )
    for name in ("cap.alert_issued", "cap.alert_cancelled"):
        (row,) = await _event_rows(db_async, name)
        data = row.payload["data"]
        assert (data["severity"], data["headline"]) == (
            "Extreme",
            "Red heavy rain warning",
        )


async def test_a_cap_event_tells_a_stronger_part_before_its_start(
    db_async: AsyncSession,
) -> None:
    warning, start = await now_and_later(db_async)

    await cap_events.publish_alert_step(
        db_async, await _to_public(session=db_async, alert=warning)
    )

    (row,) = await _event_rows(db_async, "cap.alert_issued")
    data = row.payload["data"]
    assert (data["severity"], data["area_desc"]) == ("Extreme", "South")
    assert data["effective"].startswith(start.isoformat())
    assert data["has_other_parts"] is True


async def test_a_cancel_event_tells_what_was_in_effect_at_the_cancel(
    db_async: AsyncSession,
) -> None:
    warning = await message(db_async)
    await add_part(db_async, warning, "North", CapSeverity.SEVERE, -4, -1)
    await add_part(db_async, warning, "South", CapSeverity.SEVERE, -1, 6)
    cancel = await message(db_async, CapMessageType.CANCEL, note="Issued in error")
    await refer(db_async, cancel, warning, hours_ago=2)

    await cap_events.publish_alert_step(
        db_async,
        await _to_public(session=db_async, alert=cancel),
        about=await _to_public(session=db_async, alert=warning),
    )

    (row,) = await _event_rows(db_async, "cap.alert_cancelled")
    assert row.payload["data"]["area_desc"] == "North"
    assert row.payload["data"]["has_other_parts"] is True


async def test_the_log_says_when_a_warning_starts_and_that_it_has_more_parts(
    db_async: AsyncSession, gaa: str
) -> None:
    start = utc_now() + timedelta(hours=3)
    more = {"effective": start, "has_other_parts": True}
    await _handle(db_async, _event("cap.alert_issued", str(uuid.uuid4()), **more))
    await _handle(db_async, _event("cap.alert_cancelled", str(uuid.uuid4()), **more))
    begun = {"effective": utc_now() - timedelta(hours=3)}
    await _handle(db_async, _event("cap.alert_updated", str(uuid.uuid4()), **begun))

    issued, cancelled, updated = [e.text for e in await _entries(db_async, gaa)]
    assert f", from {start:%d %b %H:%MZ}, until " in issued
    assert issued.endswith(" (other areas have their own level)")
    assert cancelled.endswith("Grenada, and for its other areas")
    assert ", from " not in updated
    assert "other areas" not in updated


async def test_a_test_alert_publishes_no_cap_event(db_async: AsyncSession) -> None:
    user = await make_user(db_async, superuser=True)
    await _publish(db_async, user, status="Test")
    assert await _event_rows(db_async, "cap.alert_issued") == []


@pytest.mark.parametrize("scope", ["Restricted", "Private"])
async def test_a_restricted_or_private_actual_alert_publishes_no_cap_event(
    db_async: AsyncSession, scope: str
) -> None:
    user = await make_user(db_async, superuser=True)
    alert_id = await _publish(
        db_async,
        user,
        scope=scope,
        restriction="Duty staff only",
        addresses=["duty@example.com"],
    )
    for name in ("cap.alert_issued", "cap.alert_cancelled"):
        assert await _event_rows(db_async, name) == []
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert_id,
        payload=CapAlertAction(note="Withdrawn"),
    )
    assert await _event_rows(db_async, "cap.alert_cancelled") == []
