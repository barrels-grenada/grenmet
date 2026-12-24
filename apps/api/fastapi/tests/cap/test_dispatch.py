"""Worker dispatch tests — CAP outbox processing without Redis/arq or network.

httpx.MockTransport stands in for webhook endpoints so no real HTTP is made.
"""

import asyncio
import uuid
from collections.abc import Callable
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.auth import service as auth_service
from src.cap.models import (
    CapAlert,
    CapArea,
    CapCertainty,
    CapInfo,
    CapIntegrationStatus,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapScope,
    CapStatus,
    CapUrgency,
    CapWebhook,
)
from src.cap.publish import publishers
from src.cap.publish.dispatch import KIND_HANDLERS, exhausted_jobs, process_due_jobs
from src.cap.tasks import PUBLISH_JOB_KINDS, enqueue_publish_side_effects
from src.config import settings
from src.hazard_library.cap_codes import CapSeverity
from src.storage.service import storage_service
from src.utils.datetime import utc_now
from src.webhooks_out import ssrf
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")

_HANDLERS: dict[str, Callable[[httpx.Request], httpx.Response]] = {}


@pytest.fixture(autouse=True)
def _public_webhook_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    """example.test resolves to a public address: the delivery-time SSRF check passes.

    Webhook POSTs use the dedicated client factory; it routes them to the handler the
    test passed to ``_client``. Requests are pinned to the public address, so the
    receiver is identified by its ``Host`` header.
    """

    async def public(_host: str) -> list[str]:
        return ["93.184.216.34"]

    def webhook_client() -> httpx.AsyncClient:
        handler = _HANDLERS.get("current", lambda _r: httpx.Response(200))
        return httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            follow_redirects=False,
            trust_env=False,
        )

    monkeypatch.setattr(ssrf, "resolve_host", public)
    monkeypatch.setattr(publishers, "webhook_client_factory", webhook_client)


def _client(handler) -> httpx.AsyncClient:
    _HANDLERS["current"] = handler
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def _add_webhook(session: AsyncSession, url: str) -> CapWebhook:
    hook = CapWebhook(
        name="test-hook",
        url=url,
        status=CapIntegrationStatus.ACTIVE,
        event_types=["alert.published"],
    )
    session.add(hook)
    await session.commit()
    await session.refresh(hook)
    return hook


async def _add_job(session: AsyncSession, kind: str) -> CapJobEvent:
    job = CapJobEvent(kind=kind, payload={"alert_id": "abc", "event": "published"})
    session.add(job)
    await session.commit()
    await session.refresh(job)
    return job


async def test_held_webhook_never_resolves_or_posts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")

    async def unexpected(_host: str) -> list[str]:
        pytest.fail("held webhook reached DNS")

    monkeypatch.setattr(ssrf, "resolve_host", unexpected)
    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")
    job.result = {"delivered": ["previous"]}
    await db_async.commit()
    await process_due_jobs(session=db_async)
    await db_async.refresh(job)
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["reason"] == "Held: test environment"
    assert job.result["delivered"] == ["previous"]
    assert job.next_retry_at is None


async def test_webhook_job_succeeds(db_async: AsyncSession) -> None:
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")

    async with _client(handler) as client:
        count = await process_due_jobs(session=db_async, http_client=client)

    assert count == 1
    assert len(received) == 1
    await db_async.refresh(job)
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.attempts == 1
    assert job.result is not None
    assert job.result.get("count") == 1


async def test_webhook_job_fails_on_5xx(db_async: AsyncSession) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert "failures" in job.result


async def test_unknown_kind_fails(db_async: AsyncSession) -> None:
    job = await _add_job(db_async, "publish.bogus")

    def handler(_request: httpx.Request) -> httpx.Response:  # pragma: no cover
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED


async def test_a_queued_job_of_a_retired_channel_is_skipped_with_its_reason(
    db_async: AsyncSession,
) -> None:
    """MQTT is retired: a job queued before that is marked SKIPPED, never run or failed."""
    job = await _add_job(db_async, "publish.mqtt")

    def handler(_request: httpx.Request) -> httpx.Response:  # pragma: no cover
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert "not configured" in str(job.result.get("reason"))


async def _clear_backoff(session: AsyncSession, job: CapJobEvent) -> None:
    """Make a FAILED job immediately retry-eligible (simulate elapsed backoff)."""
    await session.refresh(job)
    job.next_retry_at = None
    session.add(job)
    await session.commit()


async def test_failed_job_backoff_gates_immediate_retry(
    db_async: AsyncSession,
) -> None:
    """After a failure the job is scheduled for a future retry, so an immediate
    re-poll does not pick it up again."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client, max_attempts=5)
        # Immediate second pass: next_retry_at is in the future → skipped.
        handled = await process_due_jobs(
            session=db_async, http_client=client, max_attempts=5
        )

    assert handled == 0
    await db_async.refresh(job)
    assert job.attempts == 1
    assert job.status == CapJobStatus.FAILED
    assert job.next_retry_at is not None


async def test_failed_job_retried_until_limit(db_async: AsyncSession) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")

    async with _client(handler) as client:
        # First pass marks it FAILED (attempts=1); clear backoff and retry (attempts=2).
        await process_due_jobs(session=db_async, http_client=client, max_attempts=2)
        await _clear_backoff(db_async, job)
        await process_due_jobs(session=db_async, http_client=client, max_attempts=2)
        await _clear_backoff(db_async, job)
        # Now attempts == max_attempts, so it is no longer picked up.
        handled = await process_due_jobs(
            session=db_async, http_client=client, max_attempts=2
        )

    assert handled == 0
    await db_async.refresh(job)
    assert job.attempts == 2
    assert job.status == CapJobStatus.FAILED


async def test_webhook_retry_is_idempotent_per_hook(db_async: AsyncSession) -> None:
    """A hook delivered on the first attempt is not re-POSTed on retry; only the
    previously-failed hook is re-targeted."""
    good_url = "https://good.test/hook"
    bad_url = "https://bad.test/hook"
    await _add_webhook(db_async, good_url)
    await _add_webhook(db_async, bad_url)
    job = await _add_job(db_async, "publish.webhooks")

    first_calls: list[str] = []

    def first_handler(request: httpx.Request) -> httpx.Response:
        first_calls.append(request.headers["Host"])
        return httpx.Response(200 if request.headers["Host"] == "good.test" else 500)

    async with _client(first_handler) as client:
        await process_due_jobs(session=db_async, http_client=client, max_attempts=5)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert set(first_calls) == {"good.test", "bad.test"}

    await _clear_backoff(db_async, job)
    second_calls: list[str] = []

    def second_handler(request: httpx.Request) -> httpx.Response:
        second_calls.append(request.headers["Host"])
        return httpx.Response(200)

    async with _client(second_handler) as client:
        await process_due_jobs(session=db_async, http_client=client, max_attempts=5)

    # The retry must only re-POST to the previously-failed hook.
    assert second_calls == ["bad.test"]
    await db_async.refresh(job)
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result is not None
    assert job.result.get("count") == 2


async def test_pdf_job_without_alert_id_fails(db_async: AsyncSession) -> None:
    job = CapJobEvent(kind="publish.pdf", payload={})
    db_async.add(job)
    await db_async.commit()
    await db_async.refresh(job)

    def handler(_request: httpx.Request) -> httpx.Response:  # pragma: no cover
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert "alert_id" in str(job.result)


async def test_no_jobs_returns_zero(db_async: AsyncSession) -> None:
    result = await db_async.execute(select(CapJobEvent))
    assert result.scalars().all() == []
    handled = await process_due_jobs(session=db_async)
    assert handled == 0


async def _add_published_alert(
    session: AsyncSession, *, with_info: bool = True
) -> CapAlert:
    """A Public/Actual alert with one info block and a polygon area (no info if asked)."""
    user = await auth_service.get_user_by_email(
        session=session, email=str(settings.FIRST_SUPERUSER)
    )
    assert user is not None
    alert = CapAlert(
        identifier=f"urn:oid:test.{uuid.uuid4()}",
        sender="test@example.test",
        status=CapStatus.ACTUAL,
        scope=CapScope.PUBLIC,
        lifecycle_state=CapLifecycleState.PUBLISHED,
        created_by_user_id=user.id,
    )
    session.add(alert)
    await session.flush()
    if not with_info:
        await session.commit()
        await session.refresh(alert)
        return alert
    info = CapInfo(
        alert_id=alert.id,
        event="Heavy rain",
        urgency=CapUrgency.EXPECTED,
        severity=CapSeverity.MODERATE,
        certainty=CapCertainty.LIKELY,
        headline="Yellow heavy rain warning",
        description="Heavy showers expected.",
    )
    session.add(info)
    await session.flush()
    session.add(
        CapArea(
            info_id=info.id,
            area_desc="Grenada",
            polygons=[[[-61.8, 12.0], [-61.6, 12.0], [-61.6, 12.2], [-61.8, 12.0]]],
        )
    )
    await session.commit()
    await session.refresh(alert)
    return alert


@pytest.mark.parametrize(
    "kind", ["publish.pdf", "publish.social_image", "publish.static_map"]
)
async def test_render_jobs_store_artifact_for_published_alert(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    stored: dict[str, bytes] = {}

    def put_object(key: str, data: bytes, *, content_type: str) -> None:
        _ = content_type
        stored[key] = data

    monkeypatch.setattr(storage_service, "put_object", put_object)
    monkeypatch.setattr(
        storage_service, "public_url", lambda key: f"https://cdn.test/{key}"
    )
    alert = await _add_published_alert(db_async)
    job = CapJobEvent(alert_id=alert.id, kind=kind, payload={"alert_id": str(alert.id)})
    db_async.add(job)
    await db_async.commit()

    def handler(_request: httpx.Request) -> httpx.Response:  # pragma: no cover
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.SUCCEEDED, job.result
    assert len(stored) == 1
    attachment = {
        "publish.pdf": "pdf",
        "publish.social_image": "social",
        "publish.static_map": "map",
    }[kind]
    result_key = "pdf_url" if attachment == "pdf" else "image_url"
    assert "/api/cap/alerts/" in job.result[result_key]
    assert job.result[result_key].endswith(f"/attachments/{attachment}")


async def test_static_map_is_drawn_after_everything_that_sends(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Drawing must never hold back the email or push of this or a later warning."""
    ran: list[str] = []

    async def record(*, job: CapJobEvent, **_: object) -> dict[str, object]:
        ran.append(job.kind)
        return {}

    for kind in PUBLISH_JOB_KINDS:
        monkeypatch.setitem(KIND_HANDLERS, kind, record)
    for _ in range(2):
        alert = await _add_published_alert(db_async)
        await enqueue_publish_side_effects(
            session=db_async,
            alert_id=alert.id,
            snapshot_id=None,
            status=alert.status,
            scope=alert.scope,
        )
        await db_async.commit()

    assert PUBLISH_JOB_KINDS.index("publish.static_map") > max(
        PUBLISH_JOB_KINDS.index(kind) for kind in ("publish.email", "publish.push")
    )
    async with _client(lambda _request: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client)

    messages = ["publish.email", "publish.push", "publish.webhooks"]
    files = ["publish.pdf", "publish.last_known_good"]
    assert sorted(ran[:6]) == sorted(messages * 2)
    assert sorted(ran[6:10]) == sorted(files * 2)
    assert ran[10:] == ["publish.social_image"] * 2 + ["publish.static_map"] * 2


async def test_new_email_is_claimed_before_an_older_card(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A redraw of an old warning's card must not hold back a new warning."""
    ran: list[str] = []

    async def record(*, job: CapJobEvent, **_: object) -> dict[str, object]:
        ran.append(job.kind)
        return {}

    for kind in ("publish.social_image", "publish.email"):
        monkeypatch.setitem(KIND_HANDLERS, kind, record)
    alert = await _add_published_alert(db_async)
    for kind, age in (("publish.social_image", 10), ("publish.email", 0)):
        db_async.add(
            CapJobEvent(
                alert_id=alert.id,
                kind=kind,
                payload={"alert_id": str(alert.id)},
                created_at=utc_now() - timedelta(minutes=age),
            )
        )
    await db_async.commit()

    async with _client(lambda _request: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client, limit=1)

    assert ran == ["publish.email"]


async def test_publish_batch_runs_every_side_effect_for_an_alert(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The publish flow queues all side effects together; one worker poll must
    complete every one of them in a single session."""
    stored: dict[str, bytes] = {}

    def put_object(key: str, data: bytes, *, content_type: str) -> None:
        _ = content_type
        stored[key] = data

    monkeypatch.setattr(storage_service, "put_object", put_object)
    monkeypatch.setattr(
        storage_service, "public_url", lambda key: f"https://cdn.test/{key}"
    )
    alert = await _add_published_alert(db_async)
    jobs = await enqueue_publish_side_effects(
        session=db_async,
        alert_id=alert.id,
        snapshot_id=None,
        status=alert.status,
        scope=alert.scope,
    )
    await db_async.commit()

    def handler(_request: httpx.Request) -> httpx.Response:  # pragma: no cover
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)

    outcomes = {}
    for job in jobs:
        await db_async.refresh(job)
        outcomes[job.kind] = (job.status, job.result)
    # Channels that deliberately did nothing are SKIPPED, everything else SUCCEEDED.
    for status, result in outcomes.values():
        skipped = bool(result and result.get("skipped"))
        assert status == (
            CapJobStatus.SKIPPED if skipped else CapJobStatus.SUCCEEDED
        ), outcomes
    assert len(stored) == 5


async def test_two_concurrent_runs_deliver_a_slow_job_once(
    db_async: AsyncSession,
) -> None:
    from src.database import async_session_factory

    received: list[httpx.Request] = []
    entered = asyncio.Event()

    async def slow(request: httpx.Request) -> httpx.Response:
        received.append(request)
        entered.set()
        await asyncio.sleep(0.5)  # sleep-ok: the slow send under test
        return httpx.Response(200)

    await _add_webhook(db_async, "https://example.test/hook")
    job = await _add_job(db_async, "publish.webhooks")

    async def run() -> int:
        async with async_session_factory() as session, _client(slow) as client:
            return await process_due_jobs(session=session, http_client=client)

    first = asyncio.create_task(run())
    await asyncio.wait_for(entered.wait(), 10)  # the first run is inside the send
    second = await run()
    await first

    assert second == 0
    assert len(received) == 1
    await db_async.refresh(job)
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.attempts == 1


async def test_retry_after_unexpected_error_skips_recipients_already_sent(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.cap.publish import dispatch

    calls: list[str] = []

    async def flaky(**_kw: object) -> dict[str, object]:
        calls.append("run")
        if len(calls) == 1:
            raise RuntimeError("boom")
        return {"delivered": ["a", "b"], "count": 2}

    monkeypatch.setitem(dispatch.KIND_HANDLERS, "publish.webhooks", flaky)
    job = await _add_job(db_async, "publish.webhooks")
    job.result = {"delivered": ["a"]}
    await db_async.commit()

    async with _client(lambda _r: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client)
    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert job.result["delivered"] == ["a"]


async def test_running_job_is_not_picked_up_but_a_stale_one_is(
    db_async: AsyncSession,
) -> None:
    from datetime import timedelta

    from src.utils.datetime import utc_now

    job = await _add_job(db_async, "publish.bogus")
    job.status = CapJobStatus.RUNNING
    job.attempts = 1
    await db_async.commit()
    async with _client(lambda _r: httpx.Response(200)) as client:
        assert await process_due_jobs(session=db_async, http_client=client) == 0
        job.updated_at = utc_now() - timedelta(hours=1)
        await db_async.commit()
        assert await process_due_jobs(session=db_async, http_client=client) == 1


async def test_exhausted_jobs_are_counted_and_logged(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from src.cap import jobs as cap_jobs

    job = await _add_job(db_async, "publish.email")
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    other = await _add_job(db_async, "publish.push")
    other.status = CapJobStatus.FAILED
    other.attempts = 2
    await db_async.commit()
    log = MagicMock()
    monkeypatch.setattr(cap_jobs, "logger", log)

    total = await cap_jobs.check_cap_job_failures({})

    assert total == 1
    log.error.assert_called_once()
    assert log.error.call_args.kwargs["extra"] == {
        "count": 1,
        "kinds": ["publish.email"],
    }


async def test_exhausted_job_is_logged_once_across_repeated_checks(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from src.cap import jobs as cap_jobs

    job = await _add_job(db_async, "publish.email")
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    await db_async.commit()
    log = MagicMock()
    monkeypatch.setattr(cap_jobs, "logger", log)

    # The gauge (returned count) keeps showing the current exhausted total...
    assert await cap_jobs.check_cap_job_failures({}) == 1
    assert await cap_jobs.check_cap_job_failures({}) == 1
    assert await cap_jobs.check_cap_job_failures({}) == 1
    # ...but the Sentry error is raised once for the job.
    log.error.assert_called_once()
    assert log.error.call_args.kwargs["extra"] == {
        "count": 1,
        "kinds": ["publish.email"],
    }


async def test_newly_exhausted_job_is_logged_once_and_old_ones_are_not_repeated(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from src.cap import jobs as cap_jobs

    first = await _add_job(db_async, "publish.email")
    first.status = CapJobStatus.FAILED
    first.attempts = 5
    await db_async.commit()
    log = MagicMock()
    monkeypatch.setattr(cap_jobs, "logger", log)
    assert await cap_jobs.check_cap_job_failures({}) == 1

    second = await _add_job(db_async, "publish.push")
    second.status = CapJobStatus.FAILED
    second.attempts = 5
    await db_async.commit()

    assert await cap_jobs.check_cap_job_failures({}) == 2
    assert await cap_jobs.check_cap_job_failures({}) == 2
    assert log.error.call_count == 2
    assert log.error.call_args.kwargs["extra"] == {
        "count": 1,
        "kinds": ["publish.push"],
    }


async def test_reported_exhausted_job_keeps_its_error_and_delivered_fields(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from src.cap import jobs as cap_jobs

    job = await _add_job(db_async, "publish.email")
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    job.result = {"error_class": "X", "delivered": ["a"]}
    await db_async.commit()
    log = MagicMock()
    monkeypatch.setattr(cap_jobs, "logger", log)

    assert await cap_jobs.check_cap_job_failures({}) == 1

    await db_async.refresh(job)
    assert job.result["error_class"] == "X"
    assert job.result["delivered"] == ["a"]
    assert "failure_reported_at" in job.result
    log.error.assert_called_once()


async def test_job_that_fails_again_after_a_retry_is_reported_again(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from unittest.mock import MagicMock

    from src.cap import jobs as cap_jobs
    from src.cap.publish import dispatch

    job = await _add_job(db_async, "publish.bogus")
    job.status = CapJobStatus.FAILED
    job.attempts = 4
    await db_async.commit()
    log = MagicMock()
    monkeypatch.setattr(cap_jobs, "logger", log)

    async with _client(lambda _r: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client)  # attempt 5 fails
    await db_async.refresh(job)
    assert job.attempts == 5
    assert await cap_jobs.check_cap_job_failures({}) == 1
    await db_async.refresh(job)
    assert dispatch.failure_reported(job)
    assert log.error.call_count == 1

    # Retried by hand: back to FAILED with an attempt left and no backoff pending.
    job.status = CapJobStatus.FAILED
    job.attempts = 4
    job.next_retry_at = None
    await db_async.commit()
    async with _client(lambda _r: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client)  # fails again
    await db_async.refresh(job)
    assert job.attempts == 5
    assert job.status == CapJobStatus.FAILED
    assert not dispatch.failure_reported(job)

    assert await cap_jobs.check_cap_job_failures({}) == 1
    await db_async.refresh(job)
    assert dispatch.failure_reported(job)
    assert log.error.call_count == 2


async def test_failure_email_is_queued_once_per_job_and_recipient_across_runs(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.cap import jobs as cap_jobs
    from src.notifications.models import OutboundEmail
    from src.worker.config import worker_settings

    monkeypatch.setattr(
        worker_settings,
        "CAP_DELIVERY_FAILURE_RECIPIENTS",
        "duty@gms.example.com, weather@gms.example.com",
    )
    jobs = [
        await _add_job(db_async, "publish.email"),
        await _add_job(db_async, "publish.push"),
    ]
    for job in jobs:
        job.status = CapJobStatus.FAILED
        job.attempts = 5
    # Issue 1629: only recipients with an account are mailed.
    for address in ("duty@gms.example.com", "weather@gms.example.com"):
        await make_user(db_async, email=address)
    await db_async.commit()

    assert await cap_jobs.check_cap_job_failures({}) == 2
    assert await cap_jobs.check_cap_job_failures({}) == 2

    expected = sorted(
        f"cap-job-failed:{job.id}:{address}"
        for job in jobs
        for address in ("duty@gms.example.com", "weather@gms.example.com")
    )
    rows = (
        await db_async.scalars(
            select(OutboundEmail).where(
                OutboundEmail.dedupe_key.like("cap-job-failed:%")
            )
        )
    ).all()
    assert sorted(row.dedupe_key for row in rows) == expected


async def test_social_image_without_info_block_is_skipped_not_failed(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    stored: dict[str, bytes] = {}

    def put_object(key: str, data: bytes, *, content_type: str) -> None:
        _ = content_type
        stored[key] = data

    monkeypatch.setattr(storage_service, "put_object", put_object)
    alert = await _add_published_alert(db_async, with_info=False)
    job = CapJobEvent(
        alert_id=alert.id,
        kind="publish.social_image",
        payload={"alert_id": str(alert.id)},
    )
    db_async.add(job)
    await db_async.commit()

    async with _client(lambda _r: httpx.Response(200)) as client:
        await process_due_jobs(session=db_async, http_client=client)

    await db_async.refresh(job)
    assert job.status == CapJobStatus.SKIPPED, job.result
    assert job.result["skipped"] is True
    assert job.result["reason"] == "no info block"
    assert stored == {}
    assert job.attempts == 1
    assert (
        await exhausted_jobs(session=db_async, max_attempts=5, window=timedelta(days=7))
        == []
    )


async def test_exhausted_job_emails_gms_once_with_no_personal_data(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.cap import jobs as cap_jobs
    from src.notifications.models import OutboundEmail
    from src.worker.config import worker_settings

    monkeypatch.setattr(
        worker_settings, "CAP_DELIVERY_FAILURE_RECIPIENTS", "duty@gms.example.com"
    )
    job = await _add_job(db_async, "publish.email")
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    job.result = {"error": "smtp said ada@example.com", "error_class": "OSError"}
    # Issue 1629: the recipient must have an account to be mailed.
    await make_user(db_async, email="duty@gms.example.com")
    await db_async.commit()

    assert await cap_jobs.check_cap_job_failures({}) == 1
    assert await cap_jobs.check_cap_job_failures({}) == 1  # re-run: no resend

    rows = list(
        (
            await db_async.scalars(
                select(OutboundEmail).where(
                    OutboundEmail.dedupe_key.like(f"cap-job-failed:{job.id}:%")
                )
            )
        ).all()
    )
    assert len(rows) == 1
    mail = rows[0]
    assert mail.to_email == "duty@gms.example.com"
    body = str(mail.props["body"])
    assert "Delivery channel: email" in body
    assert "Attempts: 5" in body
    assert "Last error: OSError" in body
    assert "ada@example.com" not in body


async def test_no_failure_email_when_no_recipients_are_configured(
    db_async: AsyncSession,
) -> None:
    from src.cap import jobs as cap_jobs
    from src.notifications.models import OutboundEmail

    job = await _add_job(db_async, "publish.email")
    job.status = CapJobStatus.FAILED
    job.attempts = 5
    await db_async.commit()

    assert await cap_jobs.check_cap_job_failures({}) == 1
    count = await db_async.scalars(
        select(OutboundEmail).where(OutboundEmail.dedupe_key.like("cap-job-failed:%"))
    )
    assert list(count.all()) == []


async def test_job_abandoned_on_the_final_attempt_is_failed_and_reported(
    db_async: AsyncSession,
) -> None:
    """A worker that dies on the last attempt must not strand the job in RUNNING."""
    abandoned = await _add_job(db_async, "publish.webhooks")
    live = await _add_job(db_async, "publish.webhooks")
    abandoned.status = CapJobStatus.RUNNING
    abandoned.attempts = 5
    abandoned.updated_at = utc_now() - timedelta(minutes=30)
    abandoned.result = {"delivered": ["hook-b", "hook-a"]}
    live.status = CapJobStatus.RUNNING
    live.attempts = 5
    live.updated_at = utc_now() - timedelta(minutes=1)
    db_async.add_all([abandoned, live])
    await db_async.commit()

    async with _client(lambda _request: httpx.Response(200)) as client:
        handled = await process_due_jobs(
            session=db_async, http_client=client, max_attempts=5
        )

    assert handled == 0
    await db_async.refresh(abandoned)
    await db_async.refresh(live)
    assert abandoned.status == CapJobStatus.FAILED
    assert abandoned.attempts == 5
    assert abandoned.result is not None
    assert abandoned.result["error_class"] == "WorkerStopped"
    assert abandoned.result["delivered"] == ["hook-a", "hook-b"]
    assert live.status == CapJobStatus.RUNNING
    reported = await exhausted_jobs(
        session=db_async, max_attempts=5, window=timedelta(hours=1)
    )
    assert [job.id for job in reported] == [abandoned.id]


async def test_queued_and_failed_jobs_of_retired_channels_are_marked_skipped(
    db_async: AsyncSession,
) -> None:
    """Jobs queued before MQTT was retired are not left to exhaust."""
    from src.cap.publish.dispatch import (
        RETIRED_CHANNEL_REASON,
        retire_unconfigured_channel_jobs,
    )

    queued = await _add_job(db_async, "publish.mqtt")
    failed = await _add_job(db_async, "publish.mqtt")
    failed.status = CapJobStatus.FAILED
    failed.attempts = 5
    db_async.add(failed)
    webhook = await _add_job(db_async, "publish.webhooks")
    await db_async.commit()

    changed = await retire_unconfigured_channel_jobs(session=db_async)

    assert changed == 2
    for job in (queued, failed):
        await db_async.refresh(job)
        assert job.status == CapJobStatus.SKIPPED
        assert job.result == {"skipped": True, "reason": RETIRED_CHANNEL_REASON}
    await db_async.refresh(webhook)
    assert webhook.status == CapJobStatus.QUEUED
    assert await retire_unconfigured_channel_jobs(session=db_async) == 0


async def _skip_case(
    db_async: AsyncSession,
    *,
    state: CapLifecycleState = CapLifecycleState.PUBLISHED,
    expires: list[timedelta | None] | None = None,
    msg_type: CapMessageType = CapMessageType.ALERT,
    kind: str = "publish.webhooks",
    previous: dict | None = None,
    no_info: bool = False,
) -> tuple[CapJobEvent, list[httpx.Request]]:
    """Run one job for an alert; ``expires`` has one offset per info block."""
    alert = await _add_published_alert(db_async, with_info=not no_info)
    alert.lifecycle_state = state
    alert.msg_type = msg_type
    if not no_info:
        info = (
            await db_async.scalars(select(CapInfo).where(CapInfo.alert_id == alert.id))
        ).one()
        offsets = expires if expires is not None else [None]
        info.expires = None if offsets[0] is None else utc_now() + offsets[0]
        for offset in offsets[1:]:
            db_async.add(
                CapInfo(
                    alert_id=alert.id,
                    language="fr",
                    headline="Avis de fortes pluies",
                    description="Fortes pluies attendues.",
                    event="Heavy rain",
                    urgency=CapUrgency.EXPECTED,
                    severity=CapSeverity.MODERATE,
                    certainty=CapCertainty.LIKELY,
                    expires=None if offset is None else utc_now() + offset,
                )
            )
    await _add_webhook(db_async, "https://example.test/hook")
    job = CapJobEvent(
        alert_id=alert.id,
        kind=kind,
        payload={"alert_id": str(alert.id), "event": "published"},
    )
    if previous is not None:
        job.status = CapJobStatus.FAILED
        job.attempts = 1
        job.result = previous
    db_async.add(job)
    await db_async.commit()
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    async with _client(handler) as client:
        await process_due_jobs(session=db_async, http_client=client)
    await db_async.refresh(job)
    return job, received


_PAST = timedelta(minutes=-1)
_FUTURE = timedelta(hours=1)


@pytest.mark.parametrize(
    ("state", "expires", "reason"),
    [
        (CapLifecycleState.CANCELLED, None, "cancelled"),
        (CapLifecycleState.EXPIRED, None, "expired"),
        (CapLifecycleState.PUBLISHED, [_PAST], "expired"),
        (CapLifecycleState.PUBLISHED, [_PAST, _PAST], "expired"),
    ],
)
async def test_job_of_a_cancelled_or_expired_alert_is_skipped_not_sent(
    db_async: AsyncSession,
    state: CapLifecycleState,
    expires: list[timedelta | None] | None,
    reason: str,
) -> None:
    job, received = await _skip_case(db_async, state=state, expires=expires)
    assert received == []
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["skipped"] is True
    assert reason in job.result["reason"]


@pytest.mark.parametrize(
    "expires",
    [[_FUTURE], [None], [_PAST, _FUTURE], [_PAST, None]],
    ids=["future", "null", "mixed-future", "mixed-null"],
)
async def test_job_of_an_alert_with_an_open_info_block_is_sent(
    db_async: AsyncSession, expires: list[timedelta | None]
) -> None:
    job, received = await _skip_case(db_async, expires=expires)
    assert len(received) == 1
    assert job.status == CapJobStatus.SUCCEEDED


async def test_job_of_an_alert_without_info_block_is_not_skipped(
    db_async: AsyncSession,
) -> None:
    job, received = await _skip_case(db_async, no_info=True)
    assert len(received) == 1
    assert job.status == CapJobStatus.SUCCEEDED


@pytest.mark.parametrize(
    "state", [CapLifecycleState.PUBLISHED, CapLifecycleState.EXPIRED]
)
async def test_cancel_message_is_always_sent(
    db_async: AsyncSession, state: CapLifecycleState
) -> None:
    job, received = await _skip_case(
        db_async, state=state, expires=[_PAST], msg_type=CapMessageType.CANCEL
    )
    assert len(received) == 1
    assert job.status == CapJobStatus.SUCCEEDED


@pytest.mark.parametrize(
    "state", [CapLifecycleState.PUBLISHED, CapLifecycleState.EXPIRED]
)
async def test_an_ended_update_that_ends_nothing_else_is_skipped(
    db_async: AsyncSession, state: CapLifecycleState
) -> None:
    """It names no earlier message that would still run (#4783)."""
    job, received = await _skip_case(
        db_async, state=state, expires=[_PAST], msg_type=CapMessageType.UPDATE
    )
    assert received == []
    assert job.status == CapJobStatus.SKIPPED


async def test_last_known_good_job_is_not_skipped_for_a_cancelled_alert(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake(**_kwargs: object) -> dict[str, object]:
        return {"rebuilt": True}

    monkeypatch.setitem(KIND_HANDLERS, "publish.last_known_good", fake)
    job, _ = await _skip_case(
        db_async,
        state=CapLifecycleState.CANCELLED,
        kind="publish.last_known_good",
    )
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result == {"rebuilt": True}


async def test_skipped_job_keeps_its_delivery_record(db_async: AsyncSession) -> None:
    job, received = await _skip_case(
        db_async,
        state=CapLifecycleState.CANCELLED,
        previous={
            "delivered": ["hook-a"],
            "next_hook": "hook-b",
            "failure_reported_at": "2026-12-17T10:00:00+00:00",
            "error": "boom",
        },
    )
    assert received == []
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["delivered"] == ["hook-a"]
    assert job.result["next_hook"] == "hook-b"
    assert job.result["failure_reported_at"] == "2026-12-17T10:00:00+00:00"
    assert "cancelled" in job.result["reason"]
