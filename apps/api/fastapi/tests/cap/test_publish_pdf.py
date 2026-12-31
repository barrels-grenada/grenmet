"""What the PDF job reads of a warning, and that it always writes a PDF."""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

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
