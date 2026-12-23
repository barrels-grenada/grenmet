"""What the publish.pdf job hands to the warning sheet."""

from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapJobEvent, CapMessageType, CapReference
from src.cap.publish import publishers
from src.hazard_library.cap_codes import CapSeverity
from tests.cap.parts import add_part, message


async def run_job(db: AsyncSession, alert_id, monkeypatch) -> dict[str, Any]:
    seen: dict[str, Any] = {}

    def render(**kwargs: Any) -> bytes:
        seen.update(kwargs)
        return b"%PDF-job"

    monkeypatch.setattr(publishers, "render_alert_pdf", render)
    monkeypatch.setattr(
        publishers.storage_service, "put_object", lambda *_a, **_k: None
    )
    job = CapJobEvent(alert_id=alert_id, kind="publish.pdf")
    await publishers.publish_pdf(session=db, job=job, http_client=None)  # type: ignore[arg-type]
    return seen


@pytest.mark.parametrize("own_text", [True, False], ids=["alert", "cancel"])
async def test_each_block_keeps_its_areas_and_a_cancel_drops_the_advice(
    db_async: AsyncSession, monkeypatch, own_text
):
    warning = await message(db_async)
    await add_part(db_async, warning, "St. Mark", CapSeverity.SEVERE, 0, 6)
    await add_part(db_async, warning, "Carriacou", CapSeverity.MODERATE, 6, 12)
    sent = warning
    if not own_text:
        sent = await message(db_async, CapMessageType.CANCEL, note="Rain has passed.")
        db_async.add(
            CapReference(
                alert_id=sent.id,
                sender=warning.sender,
                identifier=warning.identifier,
                sent=warning.sent,
            )
        )
        await db_async.commit()

    seen = await run_job(db_async, sent.id, monkeypatch)

    assert [block["areas"] for block in seen["info_blocks"]] == [
        ["St. Mark"],
        ["Carriacou"],
    ]
    assert seen["status"] == "Actual"
    assert seen["msg_type"] == ("Alert" if own_text else "Cancel")
    assert seen["reason"] == (None if own_text else "Rain has passed.")
    assert [name for name, _ in seen["references"]] == (
        [] if own_text else [warning.identifier]
    )
    for block in seen["info_blocks"]:
        assert (block["instruction"] is None) or own_text
