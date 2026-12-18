"""Retry one failed delivery channel by hand (#907)."""

from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import DEFAULT_ROLES
from src.cap import delivery
from src.cap import service as cap_service
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
)
from src.cap.publish.dispatch import _due_clause
from src.cap.register import DOMAIN
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.cap.test_cap_delivery import _alert, _job
from tests.factories import assign_role, make_role_with_permission, make_user

KEY = "cap.delivery.retry"


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _skip(*_keys: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "invalidate", _skip)


async def _user_with(db: AsyncSession, *keys: str) -> Any:
    user = await make_user(db)
    for key in keys:
        role, _ = await make_role_with_permission(db, key)
        await assign_role(db, user=user, role=role)
    return user


async def _failed(
    db: AsyncSession, alert: CapAlert, kind: str = "publish.push", **fields: Any
) -> CapJobEvent:
    job = _job(
        alert,
        kind,
        status=CapJobStatus.FAILED,
        attempts=fields.pop("attempts", 5),
        next_retry_at=utc_now() + timedelta(hours=1),
        result=fields.pop(
            "result",
            {"error": "boom ops@example.test", "error_class": "HTTPStatusError"},
        ),
        # Later than the job the publish queued, so it is the newest of its kind.
        created_at=utc_now() + timedelta(seconds=5),
        **fields,
    )
    db.add(job)
    await db.commit()
    return job


def test_key_is_elevated_and_only_in_the_cap_admin_role() -> None:
    declared = {p.key: p for p in DOMAIN.permissions}
    assert declared[KEY].risk == "elevated"
    holders = {name for name, (_d, keys) in DEFAULT_ROLES.items() if KEY in keys}
    assert holders == {"cap-admin"}


async def test_failed_dead_job_is_made_due_again_and_audited(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    job = await _failed(
        db_async,
        alert,
        result={"error_class": "HTTPStatusError", "delivered": ["a"]},
    )
    user = await _user_with(db_async, KEY, "cap.alert.read")
    row = await delivery.retry_channel(
        session=db_async, current_user=user, alert_id=alert.id, channel="push"
    )
    assert row.key == "push"
    await db_async.refresh(job)
    assert job.status == CapJobStatus.FAILED
    assert job.attempts == 0
    assert job.next_retry_at is not None
    assert job.next_retry_at <= utc_now()
    # Who already received it is kept, so the retry does not send to them again.
    assert job.result is not None
    assert job.result["delivered"] == ["a"]
    due = (
        await db_async.scalars(
            select(CapJobEvent.id).where(
                CapJobEvent.id == job.id, _due_clause(now=utc_now(), max_attempts=5)
            )
        )
    ).all()
    assert due == [job.id]
    events = (
        await db_async.scalars(
            select(CapAuditEvent).where(
                CapAuditEvent.alert_id == alert.id,
                CapAuditEvent.action == "delivery.retry",
            )
        )
    ).all()
    assert len(events) == 1
    assert events[0].actor_user_id == user.id
    assert events[0].payload["channel"] == "push"
    assert events[0].payload["attempts_before"] == 5
    assert "example.test" not in str(events[0].payload)


@pytest.mark.parametrize(
    "status",
    [
        CapJobStatus.QUEUED,
        CapJobStatus.RUNNING,
        CapJobStatus.SUCCEEDED,
        CapJobStatus.SKIPPED,
    ],
)
async def test_only_a_failed_job_can_be_retried(
    db_async: AsyncSession, status: CapJobStatus
) -> None:
    alert = await _alert(db_async)
    db_async.add(
        _job(
            alert,
            "publish.email",
            status=status,
            attempts=1,
            created_at=utc_now() + timedelta(seconds=5),
        )
    )
    await db_async.commit()
    user = await _user_with(db_async, KEY)
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=alert.id, channel="email"
        )
    assert refused.value.status_code == 409
    audits = (
        await db_async.scalars(
            select(CapAuditEvent).where(CapAuditEvent.action == "delivery.retry")
        )
    ).all()
    assert audits == []


@pytest.mark.parametrize("channel", ["public_feed", "wis2box", "nope"])
async def test_channels_without_a_job_are_not_found(
    db_async: AsyncSession, channel: str
) -> None:
    alert = await _alert(db_async)
    user = await _user_with(db_async, KEY)
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=alert.id, channel=channel
        )
    assert refused.value.status_code == 404


async def test_needs_the_key_and_stays_inside_its_alert(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    other = await _alert(db_async)
    mine = await _failed(db_async, alert)
    theirs = await _failed(db_async, other)
    reader = await _user_with(db_async, "cap.alert.read")
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=reader, alert_id=alert.id, channel="push"
        )
    assert refused.value.status_code == 403
    await db_async.refresh(mine)
    assert mine.attempts == 5

    user = await _user_with(db_async, KEY)
    await delivery.retry_channel(
        session=db_async, current_user=user, alert_id=alert.id, channel="push"
    )
    await db_async.refresh(mine)
    await db_async.refresh(theirs)
    assert mine.attempts == 0
    assert theirs.attempts == 5


@pytest.mark.parametrize(
    "state",
    [
        CapLifecycleState.CANCELLED,
        CapLifecycleState.EXPIRED,
        CapLifecycleState.DRAFT,
    ],
)
async def test_only_a_published_warning_can_be_retried(
    db_async: AsyncSession, state: CapLifecycleState
) -> None:
    alert = await _alert(db_async)
    job = await _failed(db_async, alert)
    alert.lifecycle_state = state
    db_async.add(alert)
    await db_async.commit()
    user = await _user_with(db_async, KEY)
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=alert.id, channel="push"
        )
    assert refused.value.status_code == 409
    assert "published" in refused.value.message
    await db_async.refresh(job)
    assert job.attempts == 5


async def test_a_second_retry_within_a_minute_is_refused(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    job = await _failed(db_async, alert)
    user = await _user_with(db_async, KEY)
    await delivery.retry_channel(
        session=db_async, current_user=user, alert_id=alert.id, channel="push"
    )
    # The worker tries again and fails again; the result is replaced.
    await db_async.refresh(job)
    job.attempts = 1
    job.result = {"error_class": "HTTPStatusError"}
    await db_async.commit()
    with pytest.raises(AppException) as refused:
        await delivery.retry_channel(
            session=db_async, current_user=user, alert_id=alert.id, channel="push"
        )
    assert refused.value.status_code == 409
    assert "minute" in refused.value.message

    # After the window it is allowed again.
    event = (
        await db_async.scalars(
            select(CapAuditEvent).where(CapAuditEvent.action == "delivery.retry")
        )
    ).one()
    event.created_at = utc_now() - timedelta(seconds=61)
    await db_async.commit()
    await delivery.retry_channel(
        session=db_async, current_user=user, alert_id=alert.id, channel="push"
    )
