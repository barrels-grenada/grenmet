"""Warning pictures through the real publish, cancel and update steps."""

import asyncio
import io
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import delivery, images, jobs
from src.cap import service as cap_service
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapStatus,
)
from src.cap.picture import Standing, summarise
from src.cap.publish import pictures, publishers
from src.cap.publish.dispatch import dispatch_job
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertUpdate,
    CapPublishAction,
)
from src.database import async_session_factory
from src.exceptions import AppException
from src.storage.service import StorageNotConfiguredError, storage_service
from src.utils.datetime import utc_now
from tests.cap.parts import cancel_of_two
from tests.factories import assign_role, make_role_with_permission, make_user

from .test_cap_state_machine import (
    _VALID_PAYLOAD_DICT,
    _create_alert_for_test,
    _publish_approved,
)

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
    assert redraw.payload["standing"] == "replaced"
    # Neither job for the replaced warning has recorded a successful write.
    assert await pictures.known_out_of_date(
        session=db_async, alert_id=alert.id, kind=first.kind
    )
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
    answers = iter(["current"])

    async def state_of(**_: object) -> tuple[str, str]:
        answer = next(answers, "cancelled")
        return answer, answer

    monkeypatch.setattr(publishers, "state_of", state_of)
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


_PICTURE_JOBS = ("publish.social_image", "publish.static_map")


@pytest.fixture
def both(
    drawn: list[dict[str, Any]], monkeypatch: pytest.MonkeyPatch
) -> list[dict[str, Any]]:
    monkeypatch.setattr(publishers, "render_area_map", publishers.render_social_image)
    return drawn


async def _draw_all(db: AsyncSession, alert_id: object) -> None:
    for kind in _PICTURE_JOBS:
        for job in await _jobs(db, alert_id, kind):
            if job.status == CapJobStatus.QUEUED:
                await _run(db, job)


async def _time_is_over(db: AsyncSession, alert: CapAlert) -> None:
    for info in await db.scalars(select(CapInfo).where(CapInfo.alert_id == alert.id)):
        info.expires = utc_now() - timedelta(minutes=1)
    await db.commit()


async def test_expiring_by_hand_redraws_both_pictures_as_ended(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)
    await cap_service.expire_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    await _draw_all(db_async, alert.id)
    assert [c["standing"] for c in both] == ["current", "current", "ended", "ended"]


@pytest.mark.usefixtures("both")
async def test_redraws_carry_the_state_they_are_for(db_async: AsyncSession) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)
    await cap_service.expire_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    for kind in _PICTURE_JOBS:
        assert (await _jobs(db_async, alert.id, kind))[-1].payload[
            "standing"
        ] == "ended"

    other, other_user = await _published(db_async)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=other_user,
        alert_id=other.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    for kind in _PICTURE_JOBS:
        assert (await _jobs(db_async, other.id, kind))[-1].payload[
            "standing"
        ] == "cancelled"


@pytest.mark.usefixtures("both")
async def test_a_cancel_redraw_that_gave_up_is_not_queued_again(
    db_async: AsyncSession,
) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    for kind in _PICTURE_JOBS:
        redraw = (await _jobs(db_async, alert.id, kind))[-1]
        redraw.status = CapJobStatus.FAILED
        redraw.attempts = 5
    await db_async.commit()

    # Still the state that failed: a person retries that one, nothing is queued.
    assert await pictures.queue_stale_pictures(session=db_async) == 0
    for kind in _PICTURE_JOBS:
        assert len(await _jobs(db_async, alert.id, kind)) == 2


async def test_a_job_run_after_the_time_is_over_says_ended(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    alert, _ = await _published(db_async)
    await _time_is_over(db_async, alert)
    await _draw_all(db_async, alert.id)
    assert [c["standing"] for c in both] == ["ended", "ended"]


async def _ended_but_still_shown(db: AsyncSession) -> CapAlert:
    """Drawn while in force, then expired by the system, which queues nothing."""
    alert, _ = await _published(db)
    await _draw_all(db, alert.id)
    await _time_is_over(db, alert)
    row = await db.get(CapAlert, alert.id)
    assert row is not None
    row.lifecycle_state = CapLifecycleState.EXPIRED
    row.updated_at = utc_now()
    await db.commit()
    return row


@pytest.mark.usefixtures("both")
async def test_expiry_job_saves_the_redraws_it_queues(db_async: AsyncSession) -> None:
    alert = await _ended_but_still_shown(db_async)

    await jobs.expire_cap_alerts({})

    for kind in _PICTURE_JOBS:
        assert len(await _jobs(db_async, alert.id, kind)) == 2


async def test_stale_pictures_are_queued_once_even_by_two_checks_at_once(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    alert = await _ended_but_still_shown(db_async)

    async def check() -> int:
        async with async_session_factory() as session:
            return await pictures.queue_stale_pictures(session=session)

    await asyncio.gather(check(), check())
    await check()
    for kind in _PICTURE_JOBS:
        assert len(await _jobs(db_async, alert.id, kind)) == 2
    await _draw_all(db_async, alert.id)
    assert [c["standing"] for c in both][2:] == ["ended", "ended"]
    assert await check() == 0


@pytest.mark.usefixtures("both")
async def test_stale_check_is_bounded_and_leaves_failed_redraws(
    db_async: AsyncSession,
) -> None:
    alert = await _ended_but_still_shown(db_async)
    assert await pictures.queue_stale_pictures(session=db_async, limit=1) == 1
    (_, redraw) = await _jobs(db_async, alert.id, "publish.social_image")
    redraw.status = CapJobStatus.FAILED
    await db_async.commit()
    await pictures.queue_stale_pictures(session=db_async)
    assert len(await _jobs(db_async, alert.id, "publish.social_image")) == 2


async def test_failed_redraw_of_a_cancelled_warning_can_be_retried(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    (_, redraw) = await _jobs(db_async, alert.id, "publish.static_map")
    redraw.status = CapJobStatus.FAILED
    redraw.attempts = 5
    await db_async.commit()

    view = await delivery.get_delivery(
        session=db_async, current_user=user, alert_id=alert.id
    )
    rows = {row.key: row for row in view.channels}
    assert rows["map"].label == "Map image (out of date)"
    assert rows["map"].status == "failed"

    async def user_with(key: str) -> User:
        other = await make_user(db_async)
        role, _ = await make_role_with_permission(db_async, key)
        await assign_role(db_async, user=other, role=role)
        return other

    async def retry(who: User) -> object:
        return await delivery.retry_channel(
            session=db_async, current_user=who, alert_id=alert.id, channel="map"
        )

    with pytest.raises(AppException):
        await retry(await user_with("cap.alert.publish"))
    await retry(await user_with("cap.delivery.retry"))
    await db_async.refresh(redraw)
    assert (await _run(db_async, redraw)).status == CapJobStatus.SUCCEEDED
    assert both[-1]["standing"] == "cancelled"
    view = await delivery.get_delivery(
        session=db_async, current_user=user, alert_id=alert.id
    )
    assert {row.key: row.label for row in view.channels}["map"] == "Map image"


async def test_cancelled_while_its_picture_is_drawn(
    db_async: AsyncSession,
    drawn: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    alert, user = await _published(db_async)
    (job,) = await _jobs(db_async, alert.id, "publish.social_image")
    real = publishers.run_in_threadpool

    async def cancel_after_drawing(
        function: Callable[..., Any], *args: Any, **kwargs: Any
    ) -> Any:
        result = await real(function, *args, **kwargs)
        if len(drawn) == 1 and result == b"png":
            async with async_session_factory() as other:
                await cap_service.cancel_alert(
                    session=other,
                    current_user=user,
                    alert_id=alert.id,
                    payload=CapAlertAction(note="Issued in error"),
                )
        return result

    monkeypatch.setattr(publishers, "run_in_threadpool", cancel_after_drawing)
    await _run(db_async, job)
    assert [c["standing"] for c in drawn] == ["current", "cancelled"]


async def test_a_cancel_published_as_a_draft_redraws_the_original(
    db_async: AsyncSession, drawn: list[dict[str, Any]]
) -> None:
    alert, user = await _published(db_async)
    draft = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=CapAlertCreate(
            **{
                **_VALID_PAYLOAD_DICT,
                "sender": alert.sender,
                "msg_type": "Cancel",
                "note": "Issued in error",
                "references": [
                    {
                        "sender": alert.sender,
                        "identifier": alert.identifier,
                        "sent": alert.sent.isoformat() + "Z",
                    }
                ],
            }
        ),
    )
    await _publish_approved(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapPublishAction(),
    )
    _, redraw = await _jobs(db_async, alert.id, "publish.social_image")
    await _run(db_async, redraw)
    assert drawn[-1]["standing"] == "cancelled"


async def test_no_redraw_for_a_warning_that_is_only_an_exercise(
    db_async: AsyncSession,
) -> None:
    alert, user = await _published(db_async)
    alert.status = CapStatus.EXERCISE
    await db_async.commit()
    before = len(await _jobs(db_async, alert.id, "publish.social_image"))
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Drill over"),
    )
    assert len(await _jobs(db_async, alert.id, "publish.social_image")) == before


async def test_map_stored_after_a_failed_draw_is_a_whole_png(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    stored: list[bytes] = []

    def keep(_key: str, data: bytes, **_: object) -> None:
        stored.append(data)

    def broken(*_: object, **__: object) -> None:
        raise OSError("invented")

    monkeypatch.setattr(storage_service, "put_object", keep)
    monkeypatch.setattr(images, "_render_on_map", broken)
    alert, _ = await _published(db_async)
    (job,) = await _jobs(db_async, alert.id, "publish.static_map")
    assert (await _run(db_async, job)).status == CapJobStatus.SUCCEEDED
    (png,) = stored
    picture = Image.open(io.BytesIO(png))
    assert (picture.format, picture.size) == ("PNG", (1000, 1000))


async def test_pictures_are_redrawn_when_one_part_ends(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    alert, _ = await _published(db_async)
    first = await db_async.scalar(select(CapInfo).where(CapInfo.alert_id == alert.id))
    assert first is not None
    db_async.add(
        CapInfo(
            alert_id=alert.id,
            sequence=1,
            event="Flood",
            urgency=first.urgency,
            severity=first.severity,
            certainty=first.certainty,
            headline="The part that stays",
            description="Invented.",
        )
    )
    await db_async.commit()
    await _draw_all(db_async, alert.id)
    first.expires = utc_now() - timedelta(minutes=1)
    await db_async.commit()

    assert await pictures.queue_stale_pictures(session=db_async) == 2
    await _draw_all(db_async, alert.id)
    assert await pictures.queue_stale_pictures(session=db_async) == 0
    assert [c["standing"] for c in both] == ["current"] * 4
    newest = (await _jobs(db_async, alert.id, "publish.social_image"))[-1]
    assert newest.result is not None
    assert newest.result["standing"] == "current:1"


@pytest.mark.usefixtures("both")
async def test_stale_check_leaves_a_skipped_redraw(db_async: AsyncSession) -> None:
    alert = await _ended_but_still_shown(db_async)
    await pictures.queue_stale_pictures(session=db_async)
    (_, redraw) = await _jobs(db_async, alert.id, "publish.social_image")
    redraw.status = CapJobStatus.SKIPPED
    await db_async.commit()

    await pictures.queue_stale_pictures(session=db_async)

    assert len(await _jobs(db_async, alert.id, "publish.social_image")) == 2


@pytest.mark.usefixtures("both")
async def test_stale_check_holds_one_warning_at_a_time(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    for _ in range(2):
        await _ended_but_still_shown(db_async)
    seen: list[uuid.UUID] = []
    state_of = pictures.state_of

    async def lock_the_one_before(
        *, session: AsyncSession, alert: CapAlert, now: datetime
    ) -> tuple[Standing, str]:
        if seen:
            async with async_session_factory() as other:
                # Raises while the check still holds the earlier warning.
                await other.execute(
                    select(CapAlert.id)
                    .where(CapAlert.id == seen[-1])
                    .with_for_update(nowait=True)
                )
        seen.append(alert.id)
        return await state_of(session=session, alert=alert, now=now)

    monkeypatch.setattr(pictures, "state_of", lock_the_one_before)

    await pictures.queue_stale_pictures(session=db_async)

    assert len(seen) == 2


async def test_refused_picture_retry_names_the_states_that_allow_it(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _create_alert_for_test(db_async, user)
    with pytest.raises(AppException, match="published, cancelled or expired"):
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=draft.id, channel="map"
        )


@pytest.mark.usefixtures("both")
async def test_a_redraw_that_cannot_be_stored_fails_so_it_can_be_retried(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)

    def no_storage(*_: Any, **__: Any) -> None:
        raise StorageNotConfiguredError

    monkeypatch.setattr(storage_service, "put_object", no_storage)
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapAlertAction(note="Issued in error"),
    )
    await _draw_all(db_async, alert.id)

    for kind in _PICTURE_JOBS:
        (_, redraw) = await _jobs(db_async, alert.id, kind)
        assert redraw.status == CapJobStatus.FAILED


@pytest.mark.usefixtures("both")
async def test_stale_check_says_when_it_hits_its_limit(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    for _ in range(2):
        await _ended_but_still_shown(db_async)
    monkeypatch.setattr(pictures, "_MAX_SWEPT", 1)

    await pictures.queue_stale_pictures(session=db_async)

    assert "CAP stale picture check hit its limit" in caplog.messages


@pytest.mark.parametrize("ending", ["cancelled", "replaced"])
@pytest.mark.usefixtures("both")
async def test_picture_drawn_before_the_state_was_kept_is_not_marked(
    db_async: AsyncSession, ending: str
) -> None:
    alert, user = await _published(db_async)
    await _draw_all(db_async, alert.id)
    if ending == "cancelled":
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapAlertAction(note="Issued in error"),
        )
    else:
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
    # As an older warning has it: one stored picture, no state recorded, no redraw.
    for kind in _PICTURE_JOBS:
        first, redraw = await _jobs(db_async, alert.id, kind)
        first.result = {
            key: value
            for key, value in (first.result or {}).items()
            if key != "standing"
        }
        await db_async.delete(redraw)
    await db_async.commit()

    view = await delivery.get_delivery(
        session=db_async, current_user=user, alert_id=alert.id
    )

    labels = {row.key: row.label for row in view.channels}
    assert (labels["social"], labels["map"]) == ("Social image", "Map image")


@pytest.mark.usefixtures("both")
async def test_stale_check_still_redraws_a_recent_picture_with_no_state_kept(
    db_async: AsyncSession,
) -> None:
    alert = await _ended_but_still_shown(db_async)
    for kind in _PICTURE_JOBS:
        (first,) = await _jobs(db_async, alert.id, kind)
        first.result = {"bytes": 3}
    await db_async.commit()

    assert await pictures.queue_stale_pictures(session=db_async) == 2


@pytest.mark.usefixtures("both")
async def test_failed_redraw_does_not_stop_the_redraw_of_a_later_state(
    db_async: AsyncSession,
) -> None:
    alert = await _ended_but_still_shown(db_async)
    await pictures.queue_stale_pictures(session=db_async)

    async def give_up() -> None:
        for kind in _PICTURE_JOBS:
            newest = (await _jobs(db_async, alert.id, kind))[-1]
            newest.status = CapJobStatus.FAILED
            newest.attempts = 5
        await db_async.commit()

    await give_up()
    # Still the state that failed: a person retries that one.
    assert await pictures.queue_stale_pictures(session=db_async) == 0

    row = await db_async.get(CapAlert, alert.id)
    assert row is not None
    row.lifecycle_state = CapLifecycleState.CANCELLED
    row.updated_at = utc_now()
    await db_async.commit()

    assert await pictures.queue_stale_pictures(session=db_async) == 2
    await give_up()
    assert await pictures.queue_stale_pictures(session=db_async) == 0


@pytest.mark.usefixtures("both")
async def test_stale_check_goes_on_after_an_error_on_one_warning(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    for _ in range(2):
        await _ended_but_still_shown(db_async)
    state_of = pictures.state_of
    calls: list[uuid.UUID] = []

    async def first_one_breaks(
        *, session: AsyncSession, alert: CapAlert, now: datetime
    ) -> tuple[Standing, str]:
        calls.append(alert.id)
        if len(calls) == 1:
            raise ValueError("unexpected")
        return await state_of(session=session, alert=alert, now=now)

    monkeypatch.setattr(pictures, "state_of", first_one_breaks)

    assert await pictures.queue_stale_pictures(session=db_async) == 2
    assert len(calls) == 2


async def test_the_pictures_of_a_cancel_show_every_warning_it_ended(
    db_async: AsyncSession, both: list[dict[str, Any]]
) -> None:
    cancel = await cancel_of_two(db_async)
    for kind in ("publish.social_image", "publish.static_map"):
        job = CapJobEvent(
            alert_id=cancel.id, kind=kind, payload={"alert_id": str(cancel.id)}
        )
        db_async.add(job)
        await db_async.commit()
        assert (await _run(db_async, job)).status == CapJobStatus.SUCCEEDED

    card, area_map = both
    said = summarise(card["parts"], "Cancel", now=utc_now())
    assert said.headline == "Severe rain in the South; Moderate rain in the North"
    assert sorted(said.areas) == ["North", "South"]
    names = [area.area_desc for block in area_map["blocks"] for area in block.areas]
    assert sorted(names) == ["North", "South"]
