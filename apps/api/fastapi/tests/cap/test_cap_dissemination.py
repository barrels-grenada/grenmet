"""Per-warning dissemination log and post-event review (#4104)."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import DEFAULT_ROLES
from src.cap import dissemination
from src.cap import service as cap_service
from src.cap.exceptions import CapStateError
from src.cap.models import CapAlert, CapAuditEvent, CapLifecycleState
from src.cap.register import DOMAIN
from src.cap.schemas import (
    CapAlertCreate,
    CapDisseminationCreate,
    CapPostEventReviewCreate,
    CapPublishAction,
)
from src.cap.service import create_alert
from src.exceptions import AppException
from tests.cap import test_cap_state_machine as machine
from tests.factories import assign_role, make_role_with_permission, make_user


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _skip(*_keys: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "invalidate", _skip)


WHEN = datetime(2026, 12, 20, 14, 30, tzinfo=UTC)


def _entry(**changes: Any) -> CapDisseminationCreate:
    fields: dict[str, Any] = {
        "channel": "radio",
        "disseminated_at": WHEN,
        "recipient": "NaWASA radio desk",
        "note": "Read out at 10:30 local",
    }
    return CapDisseminationCreate(**{**fields, **changes})


async def _published(db: AsyncSession) -> CapAlert:
    admin = await make_user(db, superuser=True)
    draft = await create_alert(
        session=db,
        current_user=admin,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    await machine._publish_approved(
        session=db, current_user=admin, alert_id=draft.id, payload=CapPublishAction()
    )
    alert = await db.get(CapAlert, draft.id)
    assert alert is not None
    await db.refresh(alert)
    return alert


async def _user_with(db: AsyncSession, *keys: str) -> Any:
    user = await make_user(db)
    for key in keys:
        role, _ = await make_role_with_permission(db, key)
        await assign_role(db, user=user, role=role)
    return user


def test_keys_are_registered_and_in_the_publishing_roles() -> None:
    declared = {p.key for p in DOMAIN.permissions}
    for key in ("cap.dissemination.record", "cap.postevent.record"):
        assert key in declared
        for role in ("cap-publisher", "cap-duty-supervisor", "cap-admin"):
            assert key in DEFAULT_ROLES[role][1], (role, key)
        # Approvers and authors do not get them by default.
        assert key not in DEFAULT_ROLES["cap-approver"][1]
        assert key not in DEFAULT_ROLES["cap-author"][1]


async def test_record_and_read_back_with_audit(db_async: AsyncSession) -> None:
    alert = await _published(db_async)
    user = await _user_with(db_async, "cap.dissemination.record", "cap.alert.read")
    saved = await dissemination.record_dissemination(
        session=db_async, current_user=user, alert_id=alert.id, payload=_entry()
    )
    assert saved.channel == "radio"
    assert saved.recorded_by_user_id == user.id
    log = await dissemination.get_log(
        session=db_async, current_user=user, alert_id=alert.id
    )
    assert [e.id for e in log.entries] == [saved.id]
    assert log.reviews == []
    audit = (
        (
            await db_async.execute(
                select(CapAuditEvent).where(
                    CapAuditEvent.alert_id == alert.id,
                    CapAuditEvent.action == "dissemination.record",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(audit) == 1
    assert audit[0].payload["channel"] == "radio"


async def test_recording_needs_its_own_key(db_async: AsyncSession) -> None:
    alert = await _published(db_async)
    # Publish and read are not enough; the action has its own small key.
    user = await _user_with(db_async, "cap.alert.publish", "cap.alert.read")
    with pytest.raises(AppException) as refused:
        await dissemination.record_dissemination(
            session=db_async, current_user=user, alert_id=alert.id, payload=_entry()
        )
    assert refused.value.status_code == 403
    with pytest.raises(AppException) as refused_review:
        await dissemination.record_post_event_review(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=CapPostEventReviewCreate(body="Went well"),
        )
    assert refused_review.value.status_code == 403


async def test_a_draft_has_no_dissemination_log(db_async: AsyncSession) -> None:
    admin = await make_user(db_async, superuser=True)
    draft = await create_alert(
        session=db_async,
        current_user=admin,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    with pytest.raises(CapStateError):
        await dissemination.record_dissemination(
            session=db_async,
            current_user=admin,
            alert_id=draft.id,
            payload=_entry(),
        )


async def test_review_needs_a_closed_warning_and_no_second_person(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    user = await _user_with(db_async, "cap.postevent.record", "cap.alert.read")
    payload = CapPostEventReviewCreate(body="Siren delayed 10 minutes; fix the list.")
    with pytest.raises(CapStateError):
        await dissemination.record_post_event_review(
            session=db_async, current_user=user, alert_id=alert.id, payload=payload
        )
    alert.lifecycle_state = CapLifecycleState.EXPIRED
    await db_async.commit()
    saved = await dissemination.record_post_event_review(
        session=db_async, current_user=user, alert_id=alert.id, payload=payload
    )
    assert saved.recorded_by_user_id == user.id
    log = await dissemination.get_log(
        session=db_async, current_user=user, alert_id=alert.id
    )
    assert [r.body for r in log.reviews] == [payload.body]


async def test_unknown_alert_is_404(db_async: AsyncSession) -> None:
    user = await _user_with(db_async, "cap.dissemination.record")
    with pytest.raises(AppException) as missing:
        await dissemination.record_dissemination(
            session=db_async,
            current_user=user,
            alert_id=uuid.uuid4(),
            payload=_entry(),
        )
    assert missing.value.status_code == 404


async def test_routes_round_trip(
    async_client: AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    alert = await _published(db_async)
    base = f"/api/v1/cap/alerts/{alert.id}"
    posted = await async_client.post(
        f"{base}/dissemination",
        headers=superuser_token_headers_async,
        json={"channel": "sms", "disseminated_at": "2026-12-20T14:30:00Z"},
    )
    assert posted.status_code == 201, posted.text
    bad = await async_client.post(
        f"{base}/dissemination",
        headers=superuser_token_headers_async,
        json={"channel": "pigeon", "disseminated_at": "2026-12-20T14:30:00Z"},
    )
    assert bad.status_code == 422
    listed = await async_client.get(
        f"{base}/dissemination", headers=superuser_token_headers_async
    )
    assert listed.status_code == 200
    assert [e["channel"] for e in listed.json()["entries"]] == ["sms"]
    early = await async_client.post(
        f"{base}/post-event-reviews",
        headers=superuser_token_headers_async,
        json={"body": "Too early"},
    )
    assert early.status_code == 409
