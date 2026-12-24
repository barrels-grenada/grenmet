"""Per-warning dissemination log and post-event review (#4104)."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.auth.permissions import DEFAULT_ROLES
from src.cap import dissemination
from src.cap import service as cap_service
from src.cap.exceptions import CapStateError
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapDisseminationEntry,
    CapLifecycleState,
    CapPostEventReview,
    CapSettings,
)
from src.cap.register import DOMAIN
from src.cap.schemas import (
    CapAlertCreate,
    CapDisseminationCreate,
    CapPostEventReviewCreate,
    CapPublishAction,
    CapSettingsUpdate,
)
from src.cap.service import create_alert
from src.exceptions import AppException
from tests.cap import test_cap_state_machine as machine
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.utils.lock_waits import wait_until_blocked


@pytest.fixture(autouse=True)
def _no_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _skip(*_keys: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "invalidate", _skip)


# Published at 10:00:45 in Grenada, so every entry below is a time after that.
PUBLISHED_AT = datetime(2026, 12, 20, 14, 0, 45, tzinfo=UTC).replace(tzinfo=None)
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
    assert alert.published_at is not None
    alert.published_at = PUBLISHED_AT
    await db.commit()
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


async def _count(db: AsyncSession, model: Any, alert: CapAlert) -> int:
    rows = await db.scalar(
        select(func.count()).select_from(model).where(model.alert_id == alert.id)
    )
    return rows or 0


async def test_a_time_more_than_five_minutes_ahead_is_refused(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An entry cannot be corrected, so a mistyped date is stopped. Five minutes is
    room for a phone whose clock runs a little fast."""
    alert = await _published(db_async)
    user = await _user_with(db_async, "cap.dissemination.record")
    now = datetime(2026, 12, 20, 15, 0, tzinfo=UTC).replace(tzinfo=None)
    monkeypatch.setattr(dissemination, "utc_now", lambda: now)
    limit = now.replace(tzinfo=UTC) + timedelta(minutes=5)
    for late in (limit + timedelta(seconds=1), limit + timedelta(days=365)):
        with pytest.raises(AppException) as refused:
            await dissemination.record_dissemination(
                session=db_async,
                current_user=user,
                alert_id=alert.id,
                payload=_entry(disseminated_at=late),
            )
        assert refused.value.status_code == 422
        assert refused.value.message == (
            "That time is in the future. Check the date and time."
        )
    assert await _count(db_async, CapDisseminationEntry, alert) == 0
    await dissemination.record_dissemination(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=_entry(disseminated_at=limit),
    )
    assert await _count(db_async, CapDisseminationEntry, alert) == 1


async def test_a_time_before_the_warning_was_published_is_refused(
    db_async: AsyncSession,
) -> None:
    """The desk's time field has no seconds, so the minute of publication counts."""
    alert = await _published(db_async)
    user = await _user_with(db_async, "cap.dissemination.record")
    minute = PUBLISHED_AT.replace(second=0, tzinfo=UTC)
    with pytest.raises(AppException) as refused:
        await dissemination.record_dissemination(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=_entry(disseminated_at=minute - timedelta(seconds=1)),
        )
    assert refused.value.status_code == 422
    assert refused.value.message == (
        "That time is before this warning was published "
        "(20 Dec 2026, 10:00 Grenada time). Check the date and time."
    )
    assert await _count(db_async, CapDisseminationEntry, alert) == 0
    await dissemination.record_dissemination(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=_entry(disseminated_at=minute),
    )
    assert await _count(db_async, CapDisseminationEntry, alert) == 1


async def test_a_warning_with_no_stored_publish_time_still_takes_entries(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    alert.published_at = None
    await db_async.commit()
    user = await _user_with(db_async, "cap.dissemination.record")
    saved = await dissemination.record_dissemination(
        session=db_async, current_user=user, alert_id=alert.id, payload=_entry()
    )
    assert saved.disseminated_at == WHEN.replace(tzinfo=None)


async def test_a_refused_time_answers_in_the_request_validation_shape(
    async_client: AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """One 422 shape on the route, so a client that reads `errors` keeps working."""
    alert = await _published(db_async)
    refused = await async_client.post(
        f"/api/v1/cap/alerts/{alert.id}/dissemination",
        headers=superuser_token_headers_async,
        json={"channel": "radio", "disseminated_at": "2026-12-20T13:00:00Z"},
    )
    text = (
        "That time is before this warning was published "
        "(20 Dec 2026, 10:00 Grenada time). Check the date and time."
    )
    assert refused.status_code == 422, refused.text
    assert refused.json() == {
        "detail": text,
        "errors": [{"type": "log_time", "loc": ["body"], "msg": text}],
    }


async def test_a_blank_review_note_is_refused(
    async_client: AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    alert = await _published(db_async)
    alert.lifecycle_state = CapLifecycleState.EXPIRED
    await db_async.commit()
    for body in ("", "   ", "\n\t "):
        refused = await async_client.post(
            f"/api/v1/cap/alerts/{alert.id}/post-event-reviews",
            headers=superuser_token_headers_async,
            json={"body": body},
        )
        assert refused.status_code == 422, refused.text
        assert [(e["loc"], e["msg"]) for e in refused.json()["errors"]] == [
            (["body", "body"], "Write the note first.")
        ]
    assert await _count(db_async, CapPostEventReview, alert) == 0


async def test_entries_saved_before_these_rules_stay_readable(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    reader = await _user_with(db_async, "cap.alert.read")
    for when in (PUBLISHED_AT - timedelta(days=1), PUBLISHED_AT + timedelta(days=999)):
        db_async.add(
            CapDisseminationEntry(
                alert_id=alert.id, channel="phone", disseminated_at=when
            )
        )
    db_async.add(CapPostEventReview(alert_id=alert.id, body="   "))
    await db_async.commit()
    log = await dissemination.get_log(
        session=db_async, current_user=reader, alert_id=alert.id
    )
    assert len(log.entries) == 2
    assert [r.body for r in log.reviews] == ["   "]
    # No recorder is stored on these rows, so there is no name to show.
    assert {e.recorded_by_name for e in log.entries} == {None}
    assert log.reviews[0].recorded_by_name is None


async def test_the_log_and_notes_name_the_recorder_and_nothing_else_about_them(
    async_client: AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    alert = await _published(db_async)
    alert.lifecycle_state = CapLifecycleState.EXPIRED
    await db_async.commit()
    recorder = await _user_with(
        db_async, "cap.dissemination.record", "cap.postevent.record"
    )
    recorder.first_name, recorder.last_name = "Asha", "Example"
    await db_async.commit()
    entry = await dissemination.record_dissemination(
        session=db_async, current_user=recorder, alert_id=alert.id, payload=_entry()
    )
    review = await dissemination.record_post_event_review(
        session=db_async,
        current_user=recorder,
        alert_id=alert.id,
        payload=CapPostEventReviewCreate(body="Went well"),
    )
    assert entry.recorded_by_name == review.recorded_by_name == "Asha Example"
    listed = await async_client.get(
        f"/api/v1/cap/alerts/{alert.id}/dissemination",
        headers=superuser_token_headers_async,
    )
    log = listed.json()
    assert log["entries"][0]["recorded_by_name"] == "Asha Example"
    assert log["reviews"][0]["recorded_by_name"] == "Asha Example"
    assert recorder.email not in listed.text
    assert recorder.username not in listed.text


async def test_the_name_needs_the_same_key_as_the_entry(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    recorder = await _user_with(db_async, "cap.dissemination.record")
    await dissemination.record_dissemination(
        session=db_async, current_user=recorder, alert_id=alert.id, payload=_entry()
    )
    with pytest.raises(AppException) as refused:
        await dissemination.get_log(
            session=db_async, current_user=recorder, alert_id=alert.id
        )
    assert refused.value.status_code == 403


async def test_an_account_without_a_name_never_shows_part_of_its_email(
    db_async: AsyncSession,
) -> None:
    """A sign-up with no name stores the part of the email before the @ as the name."""
    alert = await _published(db_async)
    recorder = await _user_with(db_async, "cap.dissemination.record", "cap.alert.read")
    recorder.first_name, recorder.last_name = recorder.email.split("@", 1)[0], ""
    await db_async.commit()
    assert auth_service.name_is_placeholder(recorder)
    saved = await dissemination.record_dissemination(
        session=db_async, current_user=recorder, alert_id=alert.id, payload=_entry()
    )
    assert saved.recorded_by_name is None
    log = await dissemination.get_log(
        session=db_async, current_user=recorder, alert_id=alert.id
    )
    assert log.entries[0].recorded_by_name is None


@pytest.mark.parametrize(
    ("first_name", "last_name", "shown"),
    [
        ("Asha", "Example", "Asha Example"),
        ("Asha", "", "Asha"),
        # Stored at sign-up from an address the account has since changed.
        ("aexample84", "", None),
        # A sign-up that gave only a last name.
        ("aexample84", "Example", "Example"),
        # An address typed as the name.
        ("Asha.Example@example.com", "", None),
        ("Asha", "asha@example.com", None),
    ],
)
async def test_no_part_of_an_email_is_shown_whatever_happened_to_the_account(
    db_async: AsyncSession, first_name: str, last_name: str, shown: str | None
) -> None:
    alert = await _published(db_async)
    recorder = await _user_with(db_async, "cap.dissemination.record", "cap.alert.read")
    recorder.first_name, recorder.last_name = first_name, last_name
    await db_async.commit()
    saved = await dissemination.record_dissemination(
        session=db_async, current_user=recorder, alert_id=alert.id, payload=_entry()
    )
    log = await dissemination.get_log(
        session=db_async, current_user=recorder, alert_id=alert.id
    )
    assert saved.recorded_by_name == log.entries[0].recorded_by_name == shown


@pytest.mark.parametrize(
    ("when", "reason"),
    [
        ("9999-12-31T23:59:00-04:00", "in the future"),
        ("0001-01-01T00:00:00+04:00", "before this warning was published"),
    ],
)
async def test_a_time_at_the_edge_of_the_calendar_is_refused_not_a_crash(
    db_async: AsyncSession, when: str, reason: str
) -> None:
    """In UTC these fall outside the years a date can hold."""
    alert = await _published(db_async)
    user = await _user_with(db_async, "cap.dissemination.record")
    with pytest.raises(AppException) as refused:
        await dissemination.record_dissemination(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=_entry(disseminated_at=datetime.fromisoformat(when)),
        )
    assert refused.value.status_code == 422
    assert reason in refused.value.message


async def test_a_time_with_no_utc_form_is_refused_without_a_publish_time(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    alert.published_at = None
    await db_async.commit()
    user = await _user_with(db_async, "cap.dissemination.record")
    first_year = datetime.fromisoformat("0001-01-01T00:00:00+04:00")
    with pytest.raises(AppException) as refused:
        await dissemination.record_dissemination(
            session=db_async,
            current_user=user,
            alert_id=alert.id,
            payload=_entry(disseminated_at=first_year),
        )
    assert refused.value.status_code == 422
    assert "too far in the past" in refused.value.message


async def test_a_deleted_account_reads_as_former_staff(
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    recorder = await _user_with(db_async, "cap.dissemination.record")
    await dissemination.record_dissemination(
        session=db_async, current_user=recorder, alert_id=alert.id, payload=_entry()
    )
    stored = await db_async.get(User, recorder.id)
    assert stored is not None
    auth_service._anonymise_fields(stored, uuid.uuid4().hex, PUBLISHED_AT)
    await db_async.commit()
    reader = await _user_with(db_async, "cap.alert.read")
    log = await dissemination.get_log(
        session=db_async, current_user=reader, alert_id=alert.id
    )
    assert log.entries[0].recorded_by_name == "Former staff member"


async def test_the_log_carries_the_offices_to_tell(
    async_client: AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    alert = await _published(db_async)
    log_url = f"/api/v1/cap/alerts/{alert.id}/dissemination"
    before = await async_client.get(log_url, headers=superuser_token_headers_async)
    assert before.json()["offices_to_tell"] == []

    offices = [
        {"name": "  Disaster  agency duty officer ", "channel": "phone"},
        {"name": "Airport tower", "channel": "airport"},
    ]
    saved = await async_client.patch(
        "/api/v1/cap/settings",
        headers=superuser_token_headers_async,
        json={"offices_to_tell": offices, "offices_to_tell_before": []},
    )
    assert saved.status_code == 200, saved.text
    expected = [
        {"name": "Disaster agency duty officer", "channel": "phone"},
        {"name": "Airport tower", "channel": "airport"},
    ]
    assert saved.json()["offices_to_tell"] == expected
    # A change of another setting leaves the list alone.
    other = await async_client.patch(
        "/api/v1/cap/settings",
        headers=superuser_token_headers_async,
        json={"feed_limit": 40},
    )
    assert other.json()["offices_to_tell"] == expected
    after = await async_client.get(log_url, headers=superuser_token_headers_async)
    assert after.json()["offices_to_tell"] == expected
    assert after.json()["entries"] == []

    twice = await async_client.patch(
        "/api/v1/cap/settings",
        headers=superuser_token_headers_async,
        json={"offices_to_tell": [offices[1]] * 2, "offices_to_tell_before": expected},
    )
    assert twice.status_code == 422
    # The sentence alone: people read it, so no "Value error, " in front.
    assert [item["msg"] for item in twice.json()["errors"]] == [
        "Each office can be on the list only once."
    ]

    # The answer to the first save was lost and the person presses Save again.
    again = await async_client.patch(
        "/api/v1/cap/settings",
        headers=superuser_token_headers_async,
        json={"offices_to_tell": offices, "offices_to_tell_before": []},
    )
    assert again.status_code == 200, again.text
    assert again.json()["offices_to_tell"] == expected

    # A second page still holds the empty list: its save would drop both offices.
    stale = await async_client.patch(
        "/api/v1/cap/settings",
        headers=superuser_token_headers_async,
        json={"offices_to_tell": [], "offices_to_tell_before": []},
    )
    assert stale.status_code == 409, stale.text
    assert "changed after you opened it" in stale.json()["detail"]
    final = await async_client.get(log_url, headers=superuser_token_headers_async)
    assert final.json()["offices_to_tell"] == expected

    events = (
        (
            await db_async.execute(
                select(CapAuditEvent).where(CapAuditEvent.action == "settings.update")
            )
        )
        .scalars()
        .all()
    )
    listed = [
        change
        for event in events
        for change in (event.payload or {})["changes"]
        if change["field"].startswith("offices_to_tell")
    ]
    assert listed == [
        {"field": "offices_to_tell", "old": [], "new": expected, "sensitive": False}
    ]


async def test_a_save_waits_for_another_one_and_then_sees_its_list(
    async_client: AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    url = "/api/v1/cap/settings"
    await async_client.get(url, headers=superuser_token_headers_async)
    settings = (
        await db_async.execute(select(CapSettings).with_for_update())
    ).scalar_one()
    settings.offices_to_tell = [{"name": "Airport tower", "channel": "airport"}]
    await db_async.flush()

    # Read the list while it was still empty, and saves before the other commits.
    save = asyncio.create_task(
        async_client.patch(
            url,
            headers=superuser_token_headers_async,
            json={
                "offices_to_tell": [{"name": "Port office", "channel": "phone"}],
                "offices_to_tell_before": [],
            },
        )
    )
    await wait_until_blocked()
    await db_async.commit()
    assert (await save).status_code == 409


@pytest.mark.parametrize(
    "offices",
    [
        None,
        [{"name": "Tower", "channel": "phone"}, {"name": "tower ", "channel": "email"}],
        [{"name": "   ", "channel": "phone"}],
        [{"name": "Tower", "channel": "pigeon"}],
        [{"name": f"Office {n}", "channel": "phone"} for n in range(51)],
    ],
    ids=["null", "twice", "blank", "unknown channel", "too many"],
)
def test_a_list_of_offices_that_cannot_be_right_is_refused(offices: Any) -> None:
    with pytest.raises(ValidationError):
        CapSettingsUpdate.model_validate(
            {"offices_to_tell": offices, "offices_to_tell_before": []}
        )


def test_a_list_of_offices_needs_the_list_it_replaces() -> None:
    with pytest.raises(ValidationError, match="as it was before the change"):
        CapSettingsUpdate.model_validate({"offices_to_tell": []})
