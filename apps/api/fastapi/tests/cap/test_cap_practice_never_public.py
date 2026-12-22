"""Practice and non-public messages never reach the public, across a whole chain.

Rules (CAP 1.2 profile, ``src/cap/AGENTS.md`` "Public feeds"): only a published,
Public-scope message whose status is Actual leaves the building. Exercise, Test, System
and Draft messages, and Restricted or Private ones, stay on the staff side for the whole
chain (issue, Update, Cancel): no public feed, page, XML, attachment, email, push or
webhook job. The staff side still completes the cycle, with the status kept on every
message.

``/api/cap/warnings`` is the one documented exception for status: it keeps labelled
Test and Exercise messages by contract (``src/cap/AGENTS.md``), so receivers show the
label. It still drops Restricted and Private messages and anything cancelled.

Synthetic data only.
"""

from typing import Any
from urllib.parse import quote

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import cache as cap_cache
from src.cap import service as cap_service
from src.cap.models import (
    CapAlert,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapScope,
    CapStatus,
)
from src.cap.schemas import CapAlertAction, CapAlertUpdate, CapPublishAction
from src.cap.tasks import PUBLISH_JOB_KINDS, enqueue_publish_side_effects
from src.notifications.models import OutboundEmail
from tests.factories import make_user

from .test_cap_channels import _browser as _browser
from .test_cap_channels import _fake_webpush as _fake_webpush
from .test_cap_channels import _run as _run
from .test_cap_channels import _subscriber as _subscriber
from .test_cap_channels import clean_lists as clean_lists
from .test_cap_channels import push_on as push_on
from .test_cap_lineage import (
    cancel_message_for,
    publish_new,
    publish_update_of,
    state_of,
)
from .test_cap_state_machine import _publish_approved
from .test_dispatch import _add_published_alert

pytestmark = pytest.mark.asyncio

PRACTICE_STATUSES = ["Exercise", "Test", "Draft", "System"]
LISTS = (
    "/api/cap/latest-active",
    "/api/cap/alerts",
    "/api/cap/alerts.geojson",
    "/api/cap/active-map",
    "/api/cap/rss.xml",
    "/api/cap/past",
)


@pytest.fixture(autouse=True)
def no_shared_redis_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cap_cache, "_get_client", lambda: None)


async def publish_chain(db: AsyncSession, user: Any, **changes: Any) -> list[Any]:
    """Alert, Update, Update, Cancel of one hazard; returns the four messages in order."""
    alert, _ = await publish_new(db, user, **changes)
    first, _ = await publish_update_of(db, user, alert.id)
    second, _ = await publish_update_of(db, user, first.id)
    await cap_service.cancel_alert(
        session=db,
        current_user=user,
        alert_id=second.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )
    cancel = await cancel_message_for(db, second.identifier)
    return [alert, first, second, cancel]


async def assert_absent_from_public(
    client: httpx.AsyncClient,
    identifiers: list[str],
    check_warnings: bool = True,
) -> None:
    """Nothing in ``identifiers`` is on any public route.

    ``/api/cap/warnings`` is checked too unless ``check_warnings`` is False: that route
    keeps Test and Exercise, labelled, by contract (its own tests cover it).
    """
    for url in LISTS:
        response = await client.get(url)
        assert response.status_code == 200, url
        for identifier in identifiers:
            assert identifier not in response.text, (url, identifier)
    for identifier in identifiers:
        quoted = quote(identifier, safe="")
        for url in (
            f"/api/cap/alerts/{quoted}",
            f"/api/cap/{quoted}.xml",
            *(
                f"/api/cap/alerts/{quoted}/attachments/{k}"
                for k in ("pdf", "social", "map")
            ),
        ):
            response = await client.get(url, follow_redirects=False)
            assert response.status_code == 404, url
    if not check_warnings:
        return
    warnings = await client.get("/api/cap/warnings")
    assert warnings.status_code == 200
    for identifier in identifiers:
        assert identifier not in warnings.text


@pytest.mark.parametrize("status", PRACTICE_STATUSES)
async def test_a_practice_chain_is_in_no_public_feed_at_any_step(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str
) -> None:
    user = await make_user(db_async, superuser=True)
    control, _ = await publish_new(db_async, user)  # a real warning stays visible
    seen: list[str] = []

    alert, _ = await publish_new(db_async, user, status=status)
    seen.append(alert.identifier)
    await assert_absent_from_public(async_client, seen, check_warnings=False)  # Issued

    first, _ = await publish_update_of(db_async, user, alert.id)
    seen.append(first.identifier)
    await assert_absent_from_public(async_client, seen, check_warnings=False)  # Updated

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=first.id,
        payload=CapAlertAction(note="Drill over"),
    )
    seen.append((await cancel_message_for(db_async, first.identifier)).identifier)
    await assert_absent_from_public(
        async_client, seen, check_warnings=False
    )  # Cancelled

    live = await async_client.get("/api/cap/latest-active")
    assert control.identifier in live.text
    assert (
        await async_client.get(f"/api/cap/{control.identifier}.xml")
    ).status_code == 200


@pytest.mark.parametrize(
    ("scope", "extra"),
    [
        ("Restricted", {"restriction": "Responders only"}),
        ("Private", {"addresses": ["ops@example.test"]}),
    ],
)
async def test_a_restricted_or_private_chain_is_in_no_public_output_at_any_step(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    scope: str,
    extra: dict[str, Any],
) -> None:
    user = await make_user(db_async, superuser=True)
    control, _ = await publish_new(db_async, user)
    chain = await publish_chain(db_async, user, scope=scope, **extra)

    assert {m.scope.value for m in chain} == {scope}  # Update and Cancel keep the scope
    await assert_absent_from_public(async_client, [m.identifier for m in chain])
    assert (
        await async_client.get(f"/api/cap/{control.identifier}.xml")
    ).status_code == 200


async def test_after_a_cancel_the_public_lists_no_longer_show_the_message(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    update, _ = await publish_update_of(db_async, user, alert.id)
    for url in ("/api/cap/latest-active", "/api/cap/alerts", "/api/cap/warnings"):
        assert update.identifier in (await async_client.get(url)).text, url

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=update.id,
        payload=CapAlertAction(note="Hazard has ended"),
    )

    cancelled = (alert.identifier, update.identifier)
    for url in (
        "/api/cap/latest-active",
        "/api/cap/alerts.geojson",
        "/api/cap/active-map",
        "/api/cap/warnings",
    ):
        response = await async_client.get(url)
        assert response.status_code == 200, url
        for gone in cancelled:
            assert gone not in response.text, (url, gone)
    # /alerts is the full public history: it keeps the chain, but every ended message
    # carries its ended state and only the Cancel message is still in force.
    listed = (await async_client.get("/api/cap/alerts")).json()["data"]
    states = {i["identifier"]: i["lifecycle_state"] for i in listed}
    assert states[update.identifier] == "CANCELLED"
    assert states[alert.identifier] == "EXPIRED"
    assert [i["msg_type"] for i in listed if i["lifecycle_state"] == "PUBLISHED"] == [
        "Cancel"
    ]
    past = await async_client.get("/api/cap/past")
    assert update.identifier in past.text


@pytest.mark.parametrize("status", ["Exercise", "Test"])
async def test_the_weather_site_feed_labels_practice_messages_and_drops_them_when_cancelled(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str
) -> None:
    """Documented difference from "never public": /warnings keeps labelled Test and Exercise."""
    user = await make_user(db_async, superuser=True)
    message, _ = await publish_new(db_async, user, status=status)

    def entries(body: dict[str, Any]) -> dict[str, str]:
        return {
            item["identifier"]: item["status"]
            for group in body["groups"]
            for item in group["alerts"]
        }

    shown = entries((await async_client.get("/api/cap/warnings")).json())
    assert shown == {message.identifier: status}

    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=message.id,
        payload=CapAlertAction(note="Drill over"),
    )
    assert entries((await async_client.get("/api/cap/warnings")).json()) == {}


@pytest.mark.xfail(
    strict=True,
    reason="finding: /api/cap/warnings has no status filter, so Draft and System "
    "messages reach the weather site (src/cap/public_queries.py public_warnings)",
)
@pytest.mark.parametrize("status", ["Draft", "System"])
async def test_the_weather_site_feed_never_shows_draft_or_system_messages(
    async_client: httpx.AsyncClient, db_async: AsyncSession, status: str
) -> None:
    user = await make_user(db_async, superuser=True)
    message, _ = await publish_new(db_async, user, status=status)

    response = await async_client.get("/api/cap/warnings")

    assert message.identifier not in response.text


# ---- Fan-out: email, push, webhooks, render jobs ----------------------------------


@pytest.mark.parametrize(
    ("status", "scope", "extra"),
    [
        *[(s, "Public", {}) for s in PRACTICE_STATUSES],
        ("Actual", "Restricted", {"restriction": "Responders only"}),
        ("Actual", "Private", {"addresses": ["ops@example.test"]}),
    ],
)
async def test_publishing_any_message_of_a_non_public_chain_queues_no_side_effect(
    db_async: AsyncSession, status: str, scope: str, extra: dict[str, Any]
) -> None:
    user = await make_user(db_async, superuser=True)
    chain = await publish_chain(db_async, user, status=status, scope=scope, **extra)

    queued = (
        (
            await db_async.execute(
                select(CapJobEvent).where(
                    CapJobEvent.alert_id.in_([m.id for m in chain])
                )
            )
        )
        .scalars()
        .all()
    )
    assert queued == []


async def test_publishing_every_message_of_a_public_actual_chain_queues_all_channels(
    db_async: AsyncSession,
) -> None:
    """Control for the test above: the queue is not empty by accident."""
    user = await make_user(db_async, superuser=True)
    chain = await publish_chain(db_async, user)

    for message in chain:
        kinds = set(
            (
                await db_async.execute(
                    select(CapJobEvent.kind).where(CapJobEvent.alert_id == message.id)
                )
            ).scalars()
        )
        assert kinds == set(PUBLISH_JOB_KINDS), message.msg_type


@pytest.mark.parametrize(
    "status", [s.value for s in CapStatus if s != CapStatus.ACTUAL]
)
@pytest.mark.parametrize("scope", [s.value for s in CapScope])
async def test_the_queue_refuses_every_message_that_is_not_public_actual(
    db_async: AsyncSession, status: str, scope: str
) -> None:
    jobs = await enqueue_publish_side_effects(
        session=db_async,
        alert_id=None,
        snapshot_id=None,
        status=CapStatus(status),
        scope=CapScope(scope),
    )
    assert jobs == []


@pytest.mark.parametrize(
    ("status", "scope"),
    [
        (CapStatus.EXERCISE, CapScope.PUBLIC),
        (CapStatus.TEST, CapScope.PUBLIC),
        (CapStatus.DRAFT, CapScope.PUBLIC),
        (CapStatus.SYSTEM, CapScope.PUBLIC),
        (CapStatus.ACTUAL, CapScope.RESTRICTED),
        (CapStatus.ACTUAL, CapScope.PRIVATE),
    ],
)
@pytest.mark.usefixtures("clean_lists", "push_on")
async def test_the_worker_sends_no_email_or_push_for_a_message_that_is_not_public_actual(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    status: CapStatus,
    scope: CapScope,
) -> None:
    alert = await _add_published_alert(db_async)
    alert.status = status
    alert.scope = scope
    await db_async.commit()
    identifier = alert.identifier
    await _subscriber(db_async)
    await _browser(db_async, "a")
    sent = _fake_webpush(monkeypatch, {})

    for kind in ("publish.email", "publish.push", "publish.webhooks"):
        job = await _run(db_async, alert, kind)
        assert job.status == CapJobStatus.SKIPPED, kind
        assert job.result is not None
        assert job.result["skipped"] is True

    assert sent == []
    mails = (
        await db_async.scalars(
            select(OutboundEmail).where(
                OutboundEmail.dedupe_key.like(f"cap-alert:{identifier}:%")
            )
        )
    ).all()
    assert list(mails) == []


# ---- Rule 7: the staff side of a drill is complete and keeps its status ----------


@pytest.mark.parametrize("status", ["Exercise", "Test"])
async def test_a_drill_completes_issue_update_and_cancel_with_its_status_on_every_message(
    db_async: AsyncSession, status: str
) -> None:
    user = await make_user(db_async, superuser=True)
    chain = await publish_chain(db_async, user, status=status)

    assert [m.msg_type.value for m in chain] == ["Alert", "Update", "Update", "Cancel"]
    assert {m.status.value for m in chain} == {status}
    rows = (
        await db_async.execute(
            select(CapAlert.identifier, CapAlert.status).where(
                CapAlert.identifier.in_([m.identifier for m in chain])
            )
        )
    ).all()
    assert {row.status.value for row in rows} == {status}
    # The cycle ran to its end: nothing in the chain is still in force.
    assert [await state_of(db_async, m) for m in chain[:3]] == [
        CapLifecycleState.EXPIRED,
        CapLifecycleState.EXPIRED,
        CapLifecycleState.CANCELLED,
    ]


async def test_an_update_of_an_exercise_cannot_be_published_as_actual(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    drill, _ = await publish_new(db_async, user, status="Exercise")
    draft, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=drill.id
    )
    assert draft.status.value == "Exercise"
    await cap_service.update_alert(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapAlertUpdate(status=CapStatus.ACTUAL),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )
    assert await state_of(db_async, drill) == CapLifecycleState.PUBLISHED
    stored = await db_async.get(CapAlert, drill.id)
    assert stored is not None
    assert stored.status == CapStatus.EXERCISE


async def test_an_update_of_an_actual_warning_cannot_be_published_as_an_exercise(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    warning, _ = await publish_new(db_async, user)
    draft, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=warning.id
    )
    await cap_service.update_alert(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapAlertUpdate(status=CapStatus.EXERCISE),
    )

    with pytest.raises(cap_service.CapValidationFailedError):
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )
    # The live warning is untouched: a drill cannot retire a real message.
    assert await state_of(db_async, warning) == CapLifecycleState.PUBLISHED
