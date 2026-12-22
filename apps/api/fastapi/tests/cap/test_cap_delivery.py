"""Per-channel delivery view of one warning (#907)."""

import uuid
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import delivery
from src.cap import service as cap_service
from src.cap.exceptions import CapAlertNotFoundError
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus
from src.cap.schemas import CapAlertCreate, CapPublishAction
from src.cap.service import create_alert
from src.exceptions import AppException
from src.utils.datetime import utc_now
from tests.cap import test_cap_state_machine as machine
from tests.factories import assign_role, make_role_with_permission, make_user


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _skip(*_keys: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "invalidate", _skip)


async def _alert(db: AsyncSession, *, publish: bool = True) -> CapAlert:
    admin = await make_user(db, superuser=True)
    draft = await create_alert(
        session=db,
        current_user=admin,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    if publish:
        await machine._publish_approved(
            session=db,
            current_user=admin,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )
    alert = await db.get(CapAlert, draft.id)
    assert alert is not None
    await db.refresh(alert)
    return alert


async def _reader(db: AsyncSession) -> Any:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "cap.alert.read")
    await assign_role(db, user=user, role=role)
    return user


def _job(alert: CapAlert, kind: str, **fields: Any) -> CapJobEvent:
    return CapJobEvent(alert_id=alert.id, kind=kind, **fields)


def _by_key(view: Any) -> dict[str, Any]:
    return {c.key: c for c in view.channels}


async def test_lists_each_channel_with_status_attempts_and_error_class(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    now = utc_now()
    db_async.add_all(
        [
            _job(alert, "publish.email", status=CapJobStatus.SUCCEEDED, attempts=1),
            _job(
                alert,
                "publish.push",
                status=CapJobStatus.FAILED,
                attempts=3,
                next_retry_at=now + timedelta(minutes=5),
                result={
                    "error": "provider said 500 for ops@example.test at https://x.test/h",
                    "error_class": "HTTPStatusError",
                },
            ),
            _job(alert, "publish.webhooks", status=CapJobStatus.SKIPPED),
        ]
    )
    await db_async.commit()

    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    channels = _by_key(view)
    assert list(channels) == [
        "public_feed",
        "email",
        "push",
        "webhooks",
        "social",
        "map",
        "wis2box",
    ]
    assert channels["public_feed"].status == "succeeded"
    assert channels["email"].status == "succeeded"
    assert channels["email"].last_error_class is None
    assert channels["push"].status == "failed"
    assert channels["push"].attempts == 3
    assert channels["push"].last_error_class == "HTTPStatusError"
    assert channels["push"].next_retry_at is not None
    assert channels["webhooks"].status == "skipped"
    assert channels["social"].status == "queued"
    assert channels["social"].attempts == 0
    assert channels["wis2box"].status == "not_configured"


async def test_never_exposes_provider_text_or_recipients(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    db_async.add_all(
        [
            _job(
                alert,
                "publish.email",
                status=CapJobStatus.FAILED,
                result={
                    "error": "550 rejected ops@example.test",
                    "error_class": "bad class: ops@example.test",
                    "delivered": ["ops@example.test"],
                },
            ),
            _job(alert, "publish.push", status=CapJobStatus.FAILED, result=None),
        ]
    )
    await db_async.commit()
    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    dumped = view.model_dump_json()
    assert "example.test" not in dumped
    assert "rejected" not in dumped
    channels = _by_key(view)
    assert channels["email"].last_error_class == "Unknown"
    assert channels["push"].last_error_class == "Unknown"


async def test_unpublished_alert_has_nothing_delivered(db_async: AsyncSession) -> None:
    alert = await _alert(db_async, publish=False)
    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    channels = _by_key(view)
    assert channels["public_feed"].status == "not_queued"
    assert channels["email"].status == "not_queued"


async def test_cross_tenant_reads_are_refused_and_do_not_leak(
    db_async: AsyncSession,
) -> None:
    alert = await _alert(db_async)
    other = await _alert(db_async)
    db_async.add(_job(other, "publish.email", status=CapJobStatus.FAILED, attempts=2))
    await db_async.commit()

    # A signed-in user from another organisation holds no CAP read grant.
    outsider = await make_user(db_async)
    with pytest.raises(AppException) as refused:
        await delivery.get_delivery(
            session=db_async, current_user=outsider, alert_id=alert.id
        )
    assert refused.value.status_code == 403

    # A reader sees only the jobs of the alert asked for.
    view = await delivery.get_delivery(
        session=db_async, current_user=await _reader(db_async), alert_id=alert.id
    )
    email = _by_key(view)["email"]
    assert email.status == "queued"
    assert email.attempts == 0

    with pytest.raises(CapAlertNotFoundError):
        await delivery.get_delivery(
            session=db_async,
            current_user=await _reader(db_async),
            alert_id=uuid.uuid4(),
        )
