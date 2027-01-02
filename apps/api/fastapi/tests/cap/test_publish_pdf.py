"""What the PDF job reads of a warning, and that it always writes a PDF."""

import uuid
from datetime import UTC, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.admin_lists import get_or_create_settings
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
    CapSeverity,
    CapStatus,
)
from src.cap.publish import publishers
from src.storage.service import storage_service
from src.warning_sheets import PublishedWarning
from src.wxproducts.warning_pdf import warning_context
from tests.cap.test_dispatch import _add_published_alert


@pytest.fixture
def printed(monkeypatch: pytest.MonkeyPatch) -> list[PublishedWarning]:
    """The warnings that were drawn; storage takes the files."""
    seen: list[PublishedWarning] = []

    def render(warning: PublishedWarning, blocks: object) -> bytes:
        assert len(list(blocks)) == len(warning.parts)
        seen.append(warning)
        return b"%PDF-"

    monkeypatch.setattr(publishers, "render_warning_pdf", render)
    monkeypatch.setattr(storage_service, "put_object", lambda *_a, **_k: None)
    monkeypatch.setattr(storage_service, "public_url", lambda key: f"https://x/{key}")
    return seen


async def publish(session: AsyncSession, alert: CapAlert) -> None:
    job = CapJobEvent(
        alert_id=alert.id, kind="publish.pdf", payload={"alert_id": str(alert.id)}
    )
    async with httpx.AsyncClient() as client:
        await publishers.publish_pdf(session=session, job=job, http_client=client)


async def test_the_strongest_part_is_first_with_its_level_and_area(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    db_async.add(
        CapInfo(
            alert_id=alert.id,
            sequence=2,
            event="Flood",
            urgency="Expected",
            severity=CapSeverity.SEVERE,
            certainty="Likely",
            headline="Orange flood warning",
            description="Rivers rise.",
            instruction="Move to higher ground.",
            parameters=[
                {"value_name": "awareness_level", "value": "3; orange; Severe"},
                {"value_name": "GMS:product", "value": "Warning"},
            ],
        )
    )
    await db_async.commit()
    await publish(db_async, alert)
    (warning,) = printed
    assert [part.event for part in warning.parts] == ["Flood", "Heavy rain"]
    flood, rain = warning.parts
    assert (flood.colour, flood.product) == ("orange", "Warning")
    assert (flood.likelihood, flood.impact) == ("Medium", "Severe")
    assert flood.instruction == "Move to higher ground."
    assert rain.areas == ("Grenada",)
    assert (rain.colour, rain.likelihood) == ("", "")
    assert warning.sent.tzinfo is not None


async def test_the_sheet_prints_the_warning_period_and_expected_hazard_time(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    info = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert info is not None
    sent = alert.sent
    onset = sent + timedelta(hours=4)
    info.onset = onset
    await db_async.commit()

    await publish(db_async, alert)

    (warning,) = printed
    (part,) = warning.parts
    assert part.starts == sent.replace(tzinfo=UTC)
    assert part.expected_from == onset.replace(tzinfo=UTC)
    (part_context,) = warning_context(warning)["parts"]
    assert "Expected from" in dict(part_context["facts"])


async def test_a_cancel_without_a_text_names_what_ended_and_gives_no_advice(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    info = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert info is not None
    info.instruction = "Stay indoors."
    cancel = CapAlert(
        identifier=f"urn:oid:test.{uuid.uuid4()}",
        sender=alert.sender,
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        msg_type=CapMessageType.CANCEL,
        note="The rain moved north.",
        lifecycle_state=CapLifecycleState.PUBLISHED,
        created_by_user_id=alert.created_by_user_id,
    )
    db_async.add(cancel)
    await db_async.flush()
    db_async.add(
        CapReference(
            alert_id=cancel.id,
            sender=alert.sender,
            identifier=alert.identifier,
            sent=alert.sent,
            sequence=1,
        )
    )
    await db_async.commit()
    await publish(db_async, cancel)
    (warning,) = printed
    assert warning.message == "Cancel"
    assert warning.identifier == cancel.identifier
    assert warning.reason == "The rain moved north."
    assert warning.borrowed
    (part,) = warning.parts
    assert part.event == "Heavy rain"
    assert part.areas == ("Grenada",)
    assert part.instruction == ""


async def test_a_note_on_a_warning_in_force_is_not_printed(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    alert.note = "For the desk."
    await db_async.commit()
    await publish(db_async, alert)
    assert printed[0].reason == ""


async def cancel_of(session: AsyncSession, *alerts: CapAlert) -> CapAlert:
    cancel = CapAlert(
        identifier=f"urn:oid:test.{uuid.uuid4()}",
        sender=alerts[0].sender,
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        msg_type=CapMessageType.CANCEL,
        lifecycle_state=CapLifecycleState.PUBLISHED,
        created_by_user_id=alerts[0].created_by_user_id,
    )
    session.add(cancel)
    await session.flush()
    refer(session, cancel, *alerts)
    await session.commit()
    return cancel


def refer(session: AsyncSession, message: CapAlert, *alerts: CapAlert) -> None:
    for sequence, alert in enumerate(alerts):
        session.add(
            CapReference(
                alert_id=message.id,
                sender=alert.sender,
                identifier=alert.identifier,
                sent=alert.sent,
                sequence=sequence,
            )
        )


async def rename(session: AsyncSession, alert: CapAlert, event: str) -> None:
    info = await session.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert info is not None
    info.event = event


async def test_a_cancel_without_a_text_names_every_warning_it_ended(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    rain = await _add_published_alert(db_async)
    seas = await _add_published_alert(db_async)
    await rename(db_async, seas, "Rough seas")
    rain.lifecycle_state = seas.lifecycle_state = CapLifecycleState.CANCELLED
    await publish(db_async, await cancel_of(db_async, rain, seas))
    parts = printed[0].parts
    assert sorted(part.event for part in parts) == ["Heavy rain", "Rough seas"]
    assert all(part.areas == ("Grenada",) for part in parts)


async def test_a_cancel_leaves_out_what_was_over_before(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    """It also refers to the first message, which an Update between them had replaced.
    That one is over, so nothing refers to it any more, and the state tells."""
    first = await _add_published_alert(db_async)
    latest = await _add_published_alert(db_async)
    latest.msg_type = CapMessageType.UPDATE
    await rename(db_async, latest, "Flood")
    first.lifecycle_state = CapLifecycleState.EXPIRED
    latest.lifecycle_state = CapLifecycleState.CANCELLED
    await publish(db_async, await cancel_of(db_async, latest, first))
    assert [part.event for part in printed[0].parts] == ["Flood"]


async def test_an_imported_warning_keeps_its_sender(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    alert.import_source = "feed"
    info = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert info is not None
    info.contact = "+1 868 555 0100"
    await db_async.commit()
    await publish(db_async, alert)
    issuer = printed[0].issuer
    assert issuer is not None
    # Without a name, the address the message was sent from.
    assert issuer.name == alert.sender
    assert printed[0].parts[0].contact == "+1 868 555 0100"

    info.sender_name = "Another Met Service"
    await db_async.commit()
    await publish(db_async, alert)
    assert printed[1].issuer is not None
    assert printed[1].issuer.name == "Another Met Service"


async def test_our_own_warning_has_no_other_issuer(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    await publish(db_async, await _add_published_alert(db_async))
    assert printed[0].issuer is None
    assert printed[0].parts[0].contact == ""


async def add_part(session: AsyncSession, alert: CapAlert, **values: str) -> None:
    session.add(
        CapInfo(
            alert_id=alert.id,
            sequence=2,
            event="Flood",
            urgency="Expected",
            severity=CapSeverity.SEVERE,
            certainty="Likely",
            headline="Flood",
            description="Rivers rise.",
            **values,
        )
    )
    await session.commit()


async def test_each_part_of_an_imported_warning_has_its_own_contact(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    alert.import_source = "feed"
    await add_part(db_async, alert, contact="Flood desk", web="https://flood.example")
    await publish(db_async, alert)
    told = {part.event: (part.contact, part.web) for part in printed[0].parts}
    assert told == {
        "Flood": ("Flood desk", "https://flood.example"),
        "Heavy rain": ("", ""),
    }


async def test_an_imported_warning_without_a_sender_does_not_name_us(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    """The import fills in the sender of our settings, and notes the broken file."""
    settings = await get_or_create_settings(session=db_async)
    alert = await _add_published_alert(db_async)
    alert.import_source, alert.sender = "manual", settings.sender
    alert.schema_conformant = False
    await db_async.commit()
    await publish(db_async, alert)
    assert printed[0].issuer is not None
    assert printed[0].issuer.name == "Sender not given"


async def test_a_cancel_with_its_own_text_lists_what_it_ended(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    rain = await _add_published_alert(db_async)
    seas = await _add_published_alert(db_async)
    await rename(db_async, seas, "Rough seas")
    rain.lifecycle_state = seas.lifecycle_state = CapLifecycleState.CANCELLED
    cancel = await cancel_of(db_async, rain, seas)
    await add_part(db_async, cancel)
    await publish(db_async, cancel)
    assert [part.event for part in printed[0].parts] == ["Flood"]
    assert sorted(printed[0].ended) == [
        "Heavy rain for Grenada",
        "Rough seas for Grenada",
    ]


async def test_the_note_of_an_error_message_is_printed(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    alert = await _add_published_alert(db_async)
    alert.msg_type, alert.note = CapMessageType.ERROR, "The polygon is not closed."
    await db_async.commit()
    await publish(db_async, alert)
    assert printed[0].reason == "The polygon is not closed."


async def test_cancelling_an_imported_warning_keeps_its_sender(
    db_async: AsyncSession, printed: list[PublishedWarning]
) -> None:
    """The desk's Cancel is not marked imported itself; what it ended is."""
    alert = await _add_published_alert(db_async)
    alert.import_source = "feed"
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    info = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert info is not None
    info.sender_name, info.contact = "Another Met Service", "+1 868 555 0100"
    await publish(db_async, await cancel_of(db_async, alert))
    assert printed[0].issuer is not None
    assert printed[0].issuer.name == "Another Met Service"
    assert printed[0].parts[0].contact == "+1 868 555 0100"


@pytest.mark.parametrize("own_text", [False, True])
async def test_withdrawing_an_all_clear_says_so(
    db_async: AsyncSession, printed: list[PublishedWarning], own_text: bool
) -> None:
    clear = await _add_published_alert(db_async)
    clear.lifecycle_state = CapLifecycleState.CANCELLED
    info = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == clear.id))
    assert info is not None
    info.response_types = ["AllClear"]
    cancel = await cancel_of(db_async, clear)
    if own_text:
        await add_part(db_async, cancel)
    await publish(db_async, cancel)
    assert printed[0].withdraws_all_clear
    if own_text:
        assert printed[0].ended == ("All Clear withdrawn: Heavy rain for Grenada",)
