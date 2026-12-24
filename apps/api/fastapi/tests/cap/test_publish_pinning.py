"""Refs #2207 (CodeRabbit, PR #2111): CAP webhook POSTs and their connections.

Each POST goes to an address the SSRF guard validated, keeping the hook's own hostname
for ``Host`` and TLS. These tests hold two more rules:

* a pooled connection is never reused across hooks: two hooks whose hostnames resolve
  to one address would otherwise share a TLS session whose server name is the first
  hook's;
* after a connection that could not be made, the next validated address is tried; a
  failure after the request may have been sent is never repeated.

``httpx.MockTransport`` stands in for the receivers (no real HTTP), and the DNS lookup
is replaced so the validated addresses are known.
"""

import asyncio
import dataclasses
import uuid
from collections.abc import Callable

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapIntegrationStatus, CapJobEvent, CapJobStatus, CapWebhook
from src.cap.publish import publishers
from src.cap.publish.dispatch import dispatch_job, process_due_jobs
from src.webhooks_out import ssrf

pytestmark = pytest.mark.usefixtures("production_delivery")

PUBLIC_V4 = "93.184.216.34"
PUBLIC_V6 = "2001:4860:4860::8888"
PRIVATE = "10.0.0.5"

Answer = Callable[[httpx.Request], httpx.Response]


@dataclasses.dataclass
class Receivers:
    """What the test controls and observes for the publisher's webhook clients."""

    answer: Answer = dataclasses.field(default=lambda _r: httpx.Response(200))
    #: One list per DNS lookup, in order; the last one repeats.
    lookups: list[list[str]] = dataclasses.field(default_factory=lambda: [[PUBLIC_V4]])
    clients: list[httpx.AsyncClient] = dataclasses.field(default_factory=list)
    #: (host the request reached, Host header) for every POST that was sent.
    seen: list[tuple[str | None, str | None]] = dataclasses.field(default_factory=list)


@pytest.fixture
def receivers(monkeypatch: pytest.MonkeyPatch) -> Receivers:
    state = Receivers()

    def handler(request: httpx.Request) -> httpx.Response:
        state.seen.append((request.url.host, request.headers.get("Host")))
        return state.answer(request)

    def webhook_client() -> httpx.AsyncClient:
        client = httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            follow_redirects=False,
            trust_env=False,
        )
        state.clients.append(client)
        return client

    async def lookup(_host: str) -> list[str]:
        if len(state.lookups) > 1:
            return state.lookups.pop(0)
        return state.lookups[0]

    monkeypatch.setattr(publishers, "webhook_client_factory", webhook_client)
    monkeypatch.setattr(ssrf, "resolve_host", lookup)
    return state


async def _add_hook(session: AsyncSession, name: str, url: str) -> CapWebhook:
    hook = CapWebhook(
        name=name,
        url=url,
        status=CapIntegrationStatus.ACTIVE,
        event_types=["alert.published"],
    )
    session.add(hook)
    await session.commit()
    await session.refresh(hook)
    return hook


async def _publish(session: AsyncSession) -> dict[str, object]:
    job = CapJobEvent(
        id=uuid.uuid4(),
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
    )
    async with httpx.AsyncClient() as unused:
        return await publishers.publish_webhooks(
            session=session, job=job, http_client=unused
        )


async def test_each_hook_gets_its_own_connection_pool(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    """Two hostnames on one address: a shared pool would reuse the first hook's TLS
    session (and its SNI) for the second hook's POST.

    MockTransport checks only that each hook gets its own client. It does not exercise
    real TLS connection pooling, which is what the per-hook client prevents."""
    await _add_hook(db_async, "first", "https://first.example.test/hook")
    await _add_hook(db_async, "second", "https://second.example.test/hook")

    result = await _publish(db_async)

    assert result["count"] == 2
    # Hooks are taken in id order, which is not creation order: compare as a set.
    assert sorted(receivers.seen) == sorted(
        [
            (PUBLIC_V4, "first.example.test"),
            (PUBLIC_V4, "second.example.test"),
        ]
    )
    assert len(receivers.clients) == 2


async def test_a_connection_failure_moves_to_the_next_validated_address(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4]]

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.host == PUBLIC_V6:
            raise httpx.ConnectError("unreachable", request=request)
        return httpx.Response(200)

    receivers.answer = answer
    await _add_hook(db_async, "dual", "https://dual.example.test/hook")

    result = await _publish(db_async)

    assert result["count"] == 1
    assert receivers.seen == [
        (PUBLIC_V6, "dual.example.test"),
        (PUBLIC_V4, "dual.example.test"),
    ]


async def test_every_validated_address_unreachable_fails_the_hook(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4]]

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("unreachable", request=request)

    receivers.answer = refuse
    await _add_hook(db_async, "down", "https://down.example.test/hook")

    with pytest.raises(publishers.PublishError) as raised:
        await _publish(db_async)

    failures = raised.value.details["failures"]
    assert [failure["error"] for failure in failures] == ["ConnectError"]
    assert receivers.seen == [
        (PUBLIC_V6, "down.example.test"),
        (PUBLIC_V4, "down.example.test"),
    ]


async def test_a_failure_after_the_request_may_have_been_sent_is_not_repeated(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    # A read timeout means the receiver may already have the alert: no second POST to
    # another address, which would deliver it twice.
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4]]

    def time_out(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("no answer", request=request)

    receivers.answer = time_out
    await _add_hook(db_async, "slow", "https://slow.example.test/hook")

    with pytest.raises(publishers.PublishError):
        await _publish(db_async)

    assert receivers.seen == [(PUBLIC_V6, "slow.example.test")]


async def test_a_later_lookup_to_a_private_address_is_never_used(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    # DNS rebinding: the guard approves the first answer; a later one is private. The
    # POST goes only to the address the guard approved.
    receivers.lookups = [[PUBLIC_V4], [PRIVATE]]
    await _add_hook(db_async, "rebind", "https://rebind.example.test/hook")

    await _publish(db_async)

    assert receivers.seen == [(PUBLIC_V4, "rebind.example.test")]


async def test_a_connect_timeout_moves_to_the_next_address(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4]]

    def time_out_connecting(request: httpx.Request) -> httpx.Response:
        if request.url.host == PUBLIC_V6:
            raise httpx.ConnectTimeout("no connection", request=request)
        return httpx.Response(200)

    receivers.answer = time_out_connecting
    await _add_hook(db_async, "timing", "https://timing.example.test/hook")

    result = await _publish(db_async)

    assert result["count"] == 1
    assert receivers.seen == [
        (PUBLIC_V6, "timing.example.test"),
        (PUBLIC_V4, "timing.example.test"),
    ]


async def test_a_success_stops_the_address_list(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4, "2606:4700:4700::1111"]]

    def refuse_first(request: httpx.Request) -> httpx.Response:
        if request.url.host == PUBLIC_V6:
            raise httpx.ConnectError("unreachable", request=request)
        return httpx.Response(200)

    receivers.answer = refuse_first
    await _add_hook(db_async, "midlist", "https://midlist.example.test/hook")

    await _publish(db_async)

    assert receivers.seen == [
        (PUBLIC_V6, "midlist.example.test"),
        (PUBLIC_V4, "midlist.example.test"),
    ]


async def test_the_address_attempts_stop_after_three(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    fourth = "2001:4860:4860::8844"
    receivers.lookups = [[PUBLIC_V6, PUBLIC_V4, "2606:4700:4700::1111", fourth]]

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("unreachable", request=request)

    receivers.answer = refuse
    await _add_hook(db_async, "many", "https://many.example.test/hook")

    with pytest.raises(publishers.PublishError):
        await _publish(db_async)

    assert len(receivers.seen) == publishers.MAX_CONNECT_ATTEMPTS == 3
    assert all(host != fourth for host, _ in receivers.seen)


async def test_a_cancelled_job_keeps_the_hooks_it_delivered(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    """The worker cancels a job at its timeout. The hook delivered before the cancel is
    saved as it finished, so the retry does not POST to it again (#2207)."""
    await _add_hook(db_async, "first", "https://first.example.test/hook")
    await _add_hook(db_async, "second", "https://second.example.test/hook")
    job = CapJobEvent(
        id=uuid.uuid4(),
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
    )
    db_async.add(job)
    await db_async.commit()
    await db_async.refresh(job)

    def cancel_on_the_second_post(_request: httpx.Request) -> httpx.Response:
        # The handler records the request before it answers: the second POST is 2.
        if len(receivers.seen) == 2:
            raise asyncio.CancelledError
        return httpx.Response(200)

    receivers.answer = cancel_on_the_second_post
    with pytest.raises(asyncio.CancelledError):
        await publishers.publish_webhooks(
            session=db_async, job=job, http_client=httpx.AsyncClient()
        )
    await db_async.refresh(job)
    assert isinstance(job.result, dict)
    delivered_before_cancel = job.result["delivered"]
    assert len(delivered_before_cancel) == 1

    # The retry, after the cancel: only the hook that was not delivered is POSTed.
    receivers.answer = lambda _request: httpx.Response(200)
    posts_before_retry = len(receivers.seen)
    result = await publishers.publish_webhooks(
        session=db_async, job=job, http_client=httpx.AsyncClient()
    )

    retried = receivers.seen[posts_before_retry:]
    assert len(retried) == 1
    assert result["count"] == 2
    assert set(result["delivered"]) >= set(delivered_before_cancel)


async def test_the_job_budget_stops_new_hooks(
    db_async: AsyncSession,
    receivers: Receivers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A hook starts only if it fits in the job budget; the rest wait for the retry."""
    clock = [0.0]

    def fake_clock() -> float:
        return clock[0]

    def slow_post(_request: httpx.Request) -> httpx.Response:
        clock[0] += 20.0  # each delivery takes 20 seconds of the job's time
        return httpx.Response(200)

    monkeypatch.setattr(publishers, "_clock", fake_clock)
    # One hook fits (0 + 40 <= 50); the next does not (20 + 40 > 50).
    monkeypatch.setattr(publishers, "JOB_BUDGET_SECONDS", 50.0)
    receivers.answer = slow_post
    for name in ("one", "two", "three"):
        await _add_hook(db_async, name, f"https://{name}.example.test/hook")

    with pytest.raises(publishers.PublishError) as raised:
        await _publish(db_async)

    assert len(receivers.seen) == 1
    failures = raised.value.details["failures"]
    assert [failure["error"] for failure in failures] == ["time budget reached"]
    assert len(raised.value.details["delivered"]) == 1


async def test_the_first_attempts_mix_ipv6_and_ipv4(
    db_async: AsyncSession, receivers: Receivers
) -> None:
    """Three IPv6 addresses ahead of one IPv4 address: the attempts alternate families,
    so an unreachable IPv6 family cannot use up every attempt."""
    receivers.lookups = [
        ["2001:4860:4860::1", "2001:4860:4860::2", "2001:4860:4860::3", PUBLIC_V4]
    ]

    def refuse_ipv6(request: httpx.Request) -> httpx.Response:
        if ":" in (request.url.host or ""):
            raise httpx.ConnectError("unreachable", request=request)
        return httpx.Response(200)

    receivers.answer = refuse_ipv6
    await _add_hook(db_async, "mixed", "https://mixed.example.test/hook")

    result = await _publish(db_async)

    assert result["count"] == 1
    assert receivers.seen == [
        ("2001:4860:4860::1", "mixed.example.test"),
        (PUBLIC_V4, "mixed.example.test"),
    ]


async def test_the_batch_stops_starting_jobs_near_its_deadline(
    db_async: AsyncSession, receivers: Receivers, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The worker cancels the whole batch at its job timeout. A job that is not started
    before the batch's deadline stays queued for the next run, not cut off mid-POST."""
    clock = [0.0]
    monkeypatch.setattr(publishers, "_clock", lambda: clock[0])

    def slow_post(_request: httpx.Request) -> httpx.Response:
        clock[0] += 250.0  # the first delivery runs past the 240 s batch budget
        return httpx.Response(200)

    receivers.answer = slow_post
    await _add_hook(db_async, "batch", "https://batch.example.test/hook")
    first = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        status=CapJobStatus.QUEUED,
    )
    second = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        status=CapJobStatus.QUEUED,
    )
    db_async.add_all([first, second])
    await db_async.commit()

    await process_due_jobs(session=db_async, http_client=httpx.AsyncClient(), limit=20)

    await db_async.refresh(second)
    assert len(receivers.seen) == 1
    assert second.status == CapJobStatus.QUEUED


@pytest.mark.usefixtures("receivers")
async def test_a_hook_that_runs_past_its_budget_is_a_failure(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A receiver that trickles its answer is cut off at the hook budget and recorded."""
    await _add_hook(db_async, "slow", "https://slow.example.test/hook")

    async def trickle(*_args: object, **_kwargs: object) -> httpx.Response:
        await asyncio.sleep(1)  # sleep-ok: stub that stalls
        return httpx.Response(200)

    monkeypatch.setattr(publishers, "HOOK_BUDGET_SECONDS", 0.05)
    monkeypatch.setattr(publishers, "_post_to_a_reachable_address", trickle)

    with pytest.raises(publishers.PublishError) as raised:
        await _publish(db_async)

    assert [failure["error"] for failure in raised.value.details["failures"]] == [
        "TimeoutError"
    ]


async def test_a_retry_starts_where_the_last_attempt_stopped(
    db_async: AsyncSession, receivers: Receivers, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The batch runs out of time before the second hook: the attempt saves that hook as
    its stop point, and the retry POSTs to it first, not to the first hook again."""
    clock = [0.0]
    monkeypatch.setattr(publishers, "_clock", lambda: clock[0])
    # One hook fits in the batch (0 + 40 <= 50); the next does not (20 + 40 > 50).
    monkeypatch.setattr(publishers, "JOB_BUDGET_SECONDS", 50.0)

    def slow_post(_request: httpx.Request) -> httpx.Response:
        clock[0] += 20.0
        return httpx.Response(200)

    receivers.answer = slow_post
    for name in ("one", "two", "three"):
        await _add_hook(db_async, name, f"https://{name}.example.test/hook")
    rows = (
        await db_async.execute(
            select(CapWebhook.id, CapWebhook.url).order_by(CapWebhook.id)
        )
    ).all()
    host_of = {str(hook_id): httpx.URL(url).host for hook_id, url in rows}
    job = CapJobEvent(
        id=uuid.uuid4(),
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
    )
    db_async.add(job)
    await db_async.commit()

    with pytest.raises(publishers.PublishError) as first:
        await publishers.publish_webhooks(
            session=db_async, job=job, http_client=httpx.AsyncClient()
        )
    stopped_at = first.value.details["next_hook"]
    assert stopped_at == str(rows[1][0])
    assert first.value.details["delivered"] == [str(rows[0][0])]
    await db_async.refresh(job)
    assert job.result["next_hook"] == stopped_at

    clock[0] = 0.0
    receivers.seen.clear()
    with pytest.raises(publishers.PublishError):
        await publishers.publish_webhooks(
            session=db_async, job=job, http_client=httpx.AsyncClient()
        )

    assert receivers.seen[0][1] == host_of[stopped_at]


async def test_a_slow_dns_lookup_counts_against_the_hook_budget(
    db_async: AsyncSession,
    receivers: Receivers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The DNS check runs inside the hook budget, so a slow resolver cannot carry one hook
    past the batch deadline. The POST is never sent."""

    async def slow_lookup(_host: str) -> list[str]:
        await asyncio.sleep(1)  # sleep-ok: stub that stalls
        return [PUBLIC_V4]

    monkeypatch.setattr(publishers, "HOOK_BUDGET_SECONDS", 0.05)
    monkeypatch.setattr(ssrf, "resolve_host", slow_lookup)
    await _add_hook(db_async, "dns", "https://dns.example.test/hook")

    with pytest.raises(publishers.PublishError) as raised:
        await _publish(db_async)

    assert [failure["error"] for failure in raised.value.details["failures"]] == [
        "TimeoutError"
    ]
    assert receivers.seen == []


async def test_a_job_is_not_claimed_without_room_for_one_hook(
    db_async: AsyncSession, receivers: Receivers, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With less batch time left than one hook needs, the next job stays QUEUED with its
    attempts unspent, instead of being claimed with an expired deadline."""
    clock = [0.0]
    monkeypatch.setattr(publishers, "_clock", lambda: clock[0])

    def delivery_near_the_end(_request: httpx.Request) -> httpx.Response:
        # Leaves 35 s of the 240 s batch: less than one hook (40 s).
        clock[0] += 205.0
        return httpx.Response(200)

    receivers.answer = delivery_near_the_end
    await _add_hook(db_async, "near", "https://near.example.test/hook")
    first = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        status=CapJobStatus.QUEUED,
    )
    second = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        status=CapJobStatus.QUEUED,
    )
    db_async.add_all([first, second])
    await db_async.commit()

    await process_due_jobs(session=db_async, http_client=httpx.AsyncClient(), limit=20)

    await db_async.refresh(second)
    assert second.status == CapJobStatus.QUEUED
    assert second.attempts == 0
    assert len(receivers.seen) == 1


async def test_a_healthy_hook_after_30_slow_ones_is_reached(
    db_async: AsyncSession, receivers: Receivers, monkeypatch: pytest.MonkeyPatch
) -> None:
    """31 hooks; the first 30 by id each use their whole reserved hook budget (40 s on
    the fake clock), the 31st is healthy. A batch reaches about six hooks, so five
    attempts reach only 30 and the healthy one never gets the alert. A job must keep
    going while each attempt moves its saved stop point on (#2207)."""
    clock = [0.0]
    monkeypatch.setattr(publishers, "_clock", lambda: clock[0])
    for index in range(31):
        await _add_hook(
            db_async, f"hook-{index}", f"https://h{index}.example.test/hook"
        )
    ordered = (
        await db_async.execute(
            select(CapWebhook.id, CapWebhook.url).order_by(CapWebhook.id)
        )
    ).all()
    healthy_id, healthy_url = str(ordered[-1][0]), ordered[-1][1]

    def slow_unless_healthy(request: httpx.Request) -> httpx.Response:
        # The POST goes to the validated IP; the hook's own name is in the Host header.
        if request.headers.get("Host") == httpx.URL(healthy_url).host:
            return httpx.Response(200)
        clock[0] += publishers.HOOK_BUDGET_SECONDS
        raise httpx.ReadTimeout("no answer", request=request)

    receivers.answer = slow_unless_healthy
    job = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        status=CapJobStatus.QUEUED,
    )
    db_async.add(job)
    await db_async.commit()

    # Each pass is one worker run; the worker stops giving a job runs once its attempts
    # are used up, and the loop stops as soon as the healthy hook has the alert.
    for _run in range(100):
        delivered = (
            job.result.get("delivered", []) if isinstance(job.result, dict) else []
        )
        if healthy_id in delivered or job.status == CapJobStatus.SUCCEEDED:
            break
        if job.status == CapJobStatus.FAILED and job.attempts >= 5:
            break
        clock[0] = 0.0
        job = await dispatch_job(
            session=db_async,
            job=job,
            http_client=httpx.AsyncClient(),
            deadline=publishers.batch_deadline(),
        )

    assert isinstance(job.result, dict)
    assert healthy_id in job.result["delivered"]


@pytest.mark.usefixtures("receivers")
async def test_an_unexpected_error_after_some_rounds_keeps_the_round_count(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Saving progress keeps ``progress_rounds``, so an unexpected error later in the
    run does not reset the 40-round ceiling (#2295)."""
    for name in ("one", "two"):
        await _add_hook(db_async, name, f"https://{name}.example.test/hook")
    job = CapJobEvent(
        kind="publish.webhooks",
        payload={"alert_id": str(uuid.uuid4())},
        result={"progress_rounds": 5},
    )
    db_async.add(job)
    await db_async.commit()

    real_save = publishers._save_progress
    saves: list[int] = []

    async def save_then_break(*args: object, **kwargs: object) -> None:
        await real_save(*args, **kwargs)
        saves.append(1)
        if len(saves) == 2:
            raise RuntimeError("database went away")

    monkeypatch.setattr(publishers, "_save_progress", save_then_break)

    await dispatch_job(session=db_async, job=job, http_client=httpx.AsyncClient())

    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.result["error_class"] == "RuntimeError"
    assert job.result["progress_rounds"] == 5
