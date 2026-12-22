"""Warning pictures through the real publish, cancel and update steps."""

from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import service as cap_service
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus, CapMessageType
from src.cap.publish import publishers
from src.cap.publish.dispatch import dispatch_job
from src.cap.schemas import CapAlertAction, CapAlertUpdate, CapPublishAction
from src.storage.service import storage_service
from tests.factories import make_user

from .test_cap_state_machine import _create_alert_for_test, _publish_approved

pytestmark = pytest.mark.asyncio


@pytest.fixture
def drawn(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """What the card was told, job by job. Nothing is stored or sent."""
    calls: list[dict[str, Any]] = []

    def render(**kwargs: Any) -> bytes:
        calls.append(kwargs)
        return b"png"

    monkeypatch.setattr(publishers, "render_social_image", render)
    monkeypatch.setattr(storage_service, "put_object", lambda *_, **__: None)
    return calls


async def _published(db: AsyncSession) -> tuple[CapAlert, User]:
    user = await make_user(db, superuser=True)
    draft = await _create_alert_for_test(db, user)
    published, _ = await _publish_approved(
        session=db, current_user=user, alert_id=draft.id, payload=CapPublishAction()
    )
    alert = await db.get(CapAlert, published.id)
    assert alert is not None
    return alert, user


async def _jobs(db: AsyncSession, alert_id: object, kind: str) -> list[CapJobEvent]:
    rows = await db.scalars(
        select(CapJobEvent)
        .where(CapJobEvent.alert_id == alert_id, CapJobEvent.kind == kind)
        .order_by(CapJobEvent.created_at)
    )
    return list(rows.all())


async def _run(db: AsyncSession, job: CapJobEvent) -> CapJobEvent:
    transport = httpx.MockTransport(lambda _request: httpx.Response(200))
    async with httpx.AsyncClient(transport=transport) as client:
        return await dispatch_job(session=db, job=job, http_client=client)


async def test_cancel_redraws_both_cards_and_a_late_job_keeps_them(
    db_async: AsyncSession, drawn: list[dict[str, Any]]
) -> None:
    alert, user = await _published(db_async)
    (first,) = await _jobs(db_async, alert.id, "publish.social_image")

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )

    cancel = await db_async.scalar(
        select(CapAlert).where(CapAlert.msg_type == CapMessageType.CANCEL)
    )
    assert cancel is not None
    (notice,) = await _jobs(db_async, cancel.id, "publish.social_image")
    _, redraw = await _jobs(db_async, alert.id, "publish.social_image")
    # Nothing but the pictures is queued again for the cancelled warning.
    for kind in ("publish.email", "publish.push", "publish.webhooks"):
        assert len(await _jobs(db_async, alert.id, kind)) == 1
        assert len(await _jobs(db_async, cancel.id, kind)) == 1

    for job in (notice, redraw, first):  # the original's own job comes late
        assert (await _run(db_async, job)).status == CapJobStatus.SUCCEEDED

    told = [(c["message_type"], c["standing"]) for c in drawn]
    assert told == [
        ("Cancel", "current"),
        ("Alert", "cancelled"),
        ("Alert", "cancelled"),
    ]
    # The Cancel has no block of its own: it draws the cancelled warning's.
    assert drawn[0]["parts"] == drawn[1]["parts"]
    assert drawn[0]["parts"][0].areas


async def test_update_redraws_the_replaced_card(
    db_async: AsyncSession, drawn: list[dict[str, Any]]
) -> None:
    alert, user = await _published(db_async)
    (first,) = await _jobs(db_async, alert.id, "publish.social_image")
    draft, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=alert.id
    )
    await cap_service.update_alert(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapAlertUpdate(note="Raised"),
    )
    await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )

    _, redraw = await _jobs(db_async, alert.id, "publish.social_image")
    (news,) = await _jobs(db_async, draft.id, "publish.social_image")
    for job in (news, redraw, first):
        assert (await _run(db_async, job)).status == CapJobStatus.SUCCEEDED

    told = [(c["message_type"], c["standing"]) for c in drawn]
    assert told == [
        ("Update", "current"),
        ("Alert", "replaced"),
        ("Alert", "replaced"),
    ]


async def test_cancelled_while_drawing_is_drawn_again(
    db_async: AsyncSession,
    drawn: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    alert, _ = await _published(db_async)
    (job,) = await _jobs(db_async, alert.id, "publish.social_image")
    answers = iter(["current", "current", "cancelled", "cancelled"])

    async def standing(**_: object) -> str:
        return next(answers, "cancelled")

    monkeypatch.setattr(publishers, "standing", standing)
    await _run(db_async, job)
    assert [c["standing"] for c in drawn] == ["current", "cancelled"]


@pytest.mark.parametrize("msg_type", [CapMessageType.ACK, CapMessageType.ERROR])
async def test_ack_and_error_get_no_card(
    db_async: AsyncSession, drawn: list[dict[str, Any]], msg_type: CapMessageType
) -> None:
    alert, _ = await _published(db_async)
    alert.msg_type = msg_type
    await db_async.commit()
    (job,) = await _jobs(db_async, alert.id, "publish.social_image")
    assert (await _run(db_async, job)).status == CapJobStatus.SKIPPED
    assert drawn == []


async def test_cancel_redraws_the_map_and_a_late_job_keeps_it(
    db_async: AsyncSession,
    drawn: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(publishers, "render_area_map", publishers.render_social_image)
    alert, user = await _published(db_async)
    (first,) = await _jobs(db_async, alert.id, "publish.static_map")
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    _, redraw = await _jobs(db_async, alert.id, "publish.static_map")
    for job in (redraw, first):
        assert (await _run(db_async, job)).status == CapJobStatus.SUCCEEDED
    assert [c["standing"] for c in drawn] == ["cancelled", "cancelled"]
