"""GMS notifications raised by the CAP lifecycle: review requested, warning changed."""

import copy
import uuid
from datetime import UTC, date, datetime
from urllib.parse import quote

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.baseline.models import ApprovalPolicy
from src.cap.models import (
    CapAlert,
    CapAuditEvent,
    CapLifecycleState,
    CapMessageType,
    CapScope,
)
from src.cap.notifications import notify_review_requested, notify_warning_changed
from src.cap.publish.content import format_time
from src.cap.schemas import CapAlertAction, CapAlertCreate, CapPublishAction
from src.cap.service import (
    approve_alert,
    cancel_alert,
    create_alert,
    publish_alert,
    submit_alert,
)
from src.hazard_library.cap_codes import CapSeverity
from src.notifications import events, gms
from src.notifications.models import Notification, NotificationSetting
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA
from tests.cap.parts import add_part, cancel_of_two, message, now_and_later, refer
from tests.cap.test_cap_state_machine import _VALID_PAYLOAD_DICT
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.notifications.test_gms_sweeps import _on_roster


@pytest.fixture
def roster_day(monkeypatch: pytest.MonkeyPatch) -> date:
    now = datetime(2026, 12, 30, 12, tzinfo=UTC)
    duty_roster = gms.duty_roster

    async def roster(session: AsyncSession) -> tuple[set[uuid.UUID], bool]:
        return await duty_roster(session, now)

    monkeypatch.setattr(gms, "duty_roster", roster)
    return now.astimezone(GRENADA).date()


async def _gms_staff(db: AsyncSession) -> User:
    user = await make_user(db)
    await make_department(db, "gms")
    await make_employee(db, user=user, department_id="gms")
    return user


async def _alert(db: AsyncSession, author: User, *, status: str = "Actual"):
    if await db.get(ApprovalPolicy, "cap") is None:
        db.add(ApprovalPolicy(key="cap", allow_self_approval=True))
        await db.commit()
    payload = copy.deepcopy(_VALID_PAYLOAD_DICT)
    payload["status"] = status
    return await create_alert(
        session=db, current_user=author, payload=CapAlertCreate(**payload)
    )


async def _inbox(db: AsyncSession, user: User, key: str) -> list[Notification]:
    return list(
        (
            await db.execute(
                select(Notification).where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == key,
                )
            )
        ).scalars()
    )


async def _publish(db: AsyncSession, author: User, alert_id) -> None:
    await submit_alert(
        session=db, current_user=author, alert_id=alert_id, payload=CapPublishAction()
    )
    await approve_alert(
        session=db, current_user=author, alert_id=alert_id, payload=CapPublishAction()
    )
    await publish_alert(
        session=db, current_user=author, alert_id=alert_id, payload=CapPublishAction()
    )


async def test_publishing_tells_all_gms_staff_but_not_the_publisher(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author)

    await _publish(db_async, author, alert.id)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.title == "Warning issued: Heavy rain warning"
    # A published public warning opens on the public page; colons are encoded.
    assert told.link_path == f"/cap/alerts/{quote(alert.identifier, safe='')}"
    assert "%3A" in told.link_path
    assert told.in_bell
    assert await _inbox(db_async, author, gms.WARNING_CHANGED) == []


async def test_cancelling_tells_gms_staff_with_the_original_headline(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author)
    await _publish(db_async, author, alert.id)

    await cancel_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(note="Threat passed"),
    )

    titles = {n.title for n in await _inbox(db_async, staff, gms.WARNING_CHANGED)}
    assert "Warning cancelled: Heavy rain warning" in titles


async def test_staff_hear_of_the_strongest_part_also_before_its_start(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    warning, start = await now_and_later(db_async)
    identifier = warning.identifier

    await notify_warning_changed(session=db_async, alert=warning, actor=author)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.title == "Warning issued: Extreme rain in the South"
    # A long title is cut; this must not be lost with it.
    assert told.body == (
        f"{identifier} was issued. It starts {format_time(start)}. "
        "Other parts have their own area, level or time. Read the full warning."
    )


async def test_a_translation_is_no_other_area(db_async: AsyncSession) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    warning = await message(db_async)
    identifier = warning.identifier
    now = utc_now()
    for language in ("en", "fr"):
        await add_part(
            db_async,
            warning,
            "North",
            CapSeverity.SEVERE,
            -1,
            6,
            language=language,
            now=now,
        )

    await notify_warning_changed(session=db_async, alert=warning, actor=author)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.body == f"{identifier} was issued."


async def test_staff_hear_what_a_cancel_ended(db_async: AsyncSession) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    warning = await message(db_async)
    await add_part(db_async, warning, "North", CapSeverity.SEVERE, -4, -1)
    await add_part(db_async, warning, "South", CapSeverity.SEVERE, -1, 6)
    cancel = await message(db_async, CapMessageType.CANCEL)
    await refer(db_async, cancel, warning, hours_ago=2)
    identifier = cancel.identifier

    await notify_warning_changed(
        session=db_async, alert=cancel, actor=author, about=warning
    )

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.title == "Warning cancelled: Severe rain in the North"
    assert told.body == (
        f"{identifier} was cancelled. The warning is cancelled for all its areas."
    )


async def test_a_test_warning_does_not_notify(db_async: AsyncSession) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author, status="Test")

    await _publish(db_async, author, alert.id)

    assert await _inbox(db_async, staff, gms.WARNING_CHANGED) == []


def test_review_requested_audience_describes_eligibility_for_added_roles() -> None:
    event = events.get(gms.REVIEW_REQUESTED)

    assert (
        "people in added roles are told about a warning only if they can "
        "read and approve that warning" in event.audience
    )


async def test_a_review_request_without_eligible_reviewers_logs_one_warning(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    author = await make_user(db_async, superuser=True)
    alert = await _alert(db_async, author)
    stored = await db_async.get_one(CapAlert, alert.id)

    sent = await notify_review_requested(
        session=db_async, alert=stored, actor=author, ineligible_authors=(author.id,)
    )

    assert sent == 0
    assert [
        (record.levelname, record.getMessage())
        for record in caplog.records
        if record.name == "src.cap.notifications"
    ] == [("WARNING", "No eligible reviewers for a warning review request")]


async def test_submitting_asks_approvers_who_can_open_the_warning(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    role, _ = await make_role_with_permission(
        db_async, "cap.alert.approve", "cap.alert.read"
    )
    approver = await make_user(db_async)
    await assign_role(db_async, user=approver, role=role, scope=RoleAssignmentScope.ALL)
    approve_only, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    other = await make_user(db_async)
    await assign_role(
        db_async, user=other, role=approve_only, scope=RoleAssignmentScope.ALL
    )
    alert = await _alert(db_async, author)

    await submit_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )

    (asked,) = await _inbox(db_async, approver, gms.REVIEW_REQUESTED)
    assert "Heavy rain warning" in asked.title
    # Not public yet: the public page would say "not found", so open the staff page.
    assert asked.link_path == f"/cap/admin/{alert.id}"
    assert await _inbox(db_async, author, gms.REVIEW_REQUESTED) == []
    assert await _inbox(db_async, other, gms.REVIEW_REQUESTED) == []


@pytest.mark.parametrize(
    ("other_on_duty", "off_duty_count"),
    [
        pytest.param(False, 2, id="falls-back-to-off-duty-approvers"),
        pytest.param(True, 2, id="only-tells-other-on-duty-approver"),
        pytest.param(False, 0, id="no-other-approver"),
    ],
)
async def test_review_notice_prefers_on_duty_colleagues(
    db_async: AsyncSession, other_on_duty: bool, off_duty_count: int, roster_day: date
) -> None:
    submitter = await make_user(db_async, superuser=True)
    role, _ = await make_role_with_permission(
        db_async, "cap.alert.approve", "cap.alert.read"
    )
    on_duty = [await make_user(db_async)] if other_on_duty else []
    off_duty = [await make_user(db_async) for _ in range(off_duty_count)]
    for approver in [submitter, *on_duty, *off_duty]:
        await assign_role(
            db_async, user=approver, role=role, scope=RoleAssignmentScope.ALL
        )
    for approver in [submitter, *on_duty]:
        await _on_roster(db_async, approver, roster_day, "00:00", "00:00")
    alert = await _alert(db_async, submitter)
    stored = await db_async.get_one(CapAlert, alert.id)

    sent = await notify_review_requested(
        session=db_async, alert=stored, actor=submitter, ineligible_authors=()
    )

    expected = {approver.id for approver in on_duty or off_duty or [submitter]}
    recipients = await db_async.scalars(
        select(Notification.recipient_user_id).where(
            Notification.event_key == gms.REVIEW_REQUESTED,
            Notification.entity_id == str(alert.id),
        )
    )
    assert sent == len(expected)
    assert set(recipients) == expected


async def test_review_notice_falls_back_to_an_eligible_off_duty_approver(
    db_async: AsyncSession, roster_day: date
) -> None:
    author = await make_user(db_async, superuser=True)
    alert = await _alert(db_async, author)
    policy = await db_async.get_one(ApprovalPolicy, "cap")
    policy.allow_self_approval = False

    role, _ = await make_role_with_permission(
        db_async, "cap.alert.approve", "cap.alert.read"
    )
    editor = await make_user(db_async)
    off_duty = await make_user(db_async)
    for approver in (editor, off_duty):
        await assign_role(
            db_async, user=approver, role=role, scope=RoleAssignmentScope.ALL
        )
    db_async.add(
        CapAuditEvent(alert_id=alert.id, actor_user_id=editor.id, action="update")
    )
    scoped = await _gms_staff(db_async)
    await assign_role(
        db_async,
        user=scoped,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id="gms",
    )
    for approver in (editor, scoped):
        await _on_roster(db_async, approver, roster_day, "00:00", "00:00")

    extra_role, _ = await make_role_with_permission(db_async, "cap.alert.read")
    extra = await make_user(db_async)
    await assign_role(
        db_async, user=extra, role=extra_role, scope=RoleAssignmentScope.ALL
    )
    db_async.add(
        NotificationSetting(
            organisation_id=gms.organisation_id(),
            event_key=gms.REVIEW_REQUESTED,
            recipient_roles=[extra_role.name],
        )
    )
    await db_async.commit()

    await submit_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    assert len(await _inbox(db_async, off_duty, gms.REVIEW_REQUESTED)) == 1
    for user in (author, editor, scoped, extra):
        assert await _inbox(db_async, user, gms.REVIEW_REQUESTED) == []


@pytest.mark.parametrize("msg_type", [CapMessageType.ACK, CapMessageType.ERROR])
async def test_publishing_an_ack_or_error_message_sends_no_warning_notice(
    db_async: AsyncSession, msg_type: CapMessageType
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author)
    stored = await db_async.get(CapAlert, alert.id)
    assert stored is not None
    stored.msg_type = msg_type

    # publish_alert calls this; Ack and Error used to raise KeyError (HTTP 500).
    sent = await notify_warning_changed(session=db_async, alert=stored, actor=author)

    assert sent == 0

    assert await _inbox(db_async, staff, gms.WARNING_CHANGED) == []


async def test_warning_links_encode_a_reserved_character_in_the_identifier(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author)
    stored = await db_async.get(CapAlert, alert.id)
    assert stored is not None
    stored.identifier = "GD/2026#10?x y"
    stored.lifecycle_state = CapLifecycleState.PUBLISHED
    stored.scope = CapScope.PUBLIC

    await notify_warning_changed(session=db_async, alert=stored, actor=author)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.link_path == "/cap/alerts/GD%2F2026%2310%3Fx%20y"


@pytest.mark.parametrize(
    ("state", "scope", "public"),
    [
        (CapLifecycleState.PUBLISHED, CapScope.PUBLIC, True),
        (CapLifecycleState.CANCELLED, CapScope.PUBLIC, True),
        (CapLifecycleState.PUBLISHED, CapScope.RESTRICTED, False),
        (CapLifecycleState.APPROVED, CapScope.PUBLIC, False),
        (CapLifecycleState.DRAFT, CapScope.PUBLIC, False),
    ],
)
async def test_a_warning_notice_opens_the_public_page_only_when_the_alert_is_public(
    db_async: AsyncSession,
    state: CapLifecycleState,
    scope: CapScope,
    public: bool,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    alert = await _alert(db_async, author)
    stored = await db_async.get(CapAlert, alert.id)
    assert stored is not None
    stored.lifecycle_state, stored.scope = state, scope

    await notify_warning_changed(session=db_async, alert=stored, actor=author)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    expected = (
        f"/cap/alerts/{quote(stored.identifier, safe='')}"
        if public
        else f"/cap/admin/{stored.id}"
    )
    assert told.link_path == expected


async def test_tell_reaches_configured_roles_when_no_recipient_is_found(
    db_async: AsyncSession,
) -> None:
    role, _ = await make_role_with_permission(db_async)
    holder = await make_user(db_async)
    await assign_role(
        db_async,
        user=holder,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id=gms.organisation_id(),
    )
    db_async.add(
        NotificationSetting(
            organisation_id=gms.organisation_id(),
            event_key=gms.FORECAST_OVERDUE,
            recipient_roles=[role.name],
        )
    )
    await db_async.commit()

    told = await gms.tell(
        db_async,
        gms.FORECAST_OVERDUE,
        set(),
        {"product": "Land", "due": "06:00"},
        link_path=None,
    )
    await db_async.commit()

    assert told == 1
    assert len(await _inbox(db_async, holder, gms.FORECAST_OVERDUE)) == 1


async def test_staff_hear_every_warning_that_one_cancel_ended(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    cancel = await cancel_of_two(db_async)

    await notify_warning_changed(session=db_async, alert=cancel, actor=author)

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert told.title == (
        "Warning cancelled: Severe rain in the South; Moderate rain in the North"
    )
    assert "Also cancelled: Heavy rain for North." in told.body


async def test_staff_hear_that_the_all_clear_was_withdrawn(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    clear = await message(db_async)
    await add_part(db_async, clear, "North", CapSeverity.MINOR, -1, 6, all_clear=True)
    cancel = await message(db_async, CapMessageType.CANCEL)
    await refer(db_async, cancel, clear, hours_ago=0)

    await notify_warning_changed(
        session=db_async, alert=cancel, actor=author, about=clear
    )

    (told,) = await _inbox(db_async, staff, gms.WARNING_CHANGED)
    assert "All Clear withdrawn: Heavy rain" in told.title
    assert "Minor rain" not in told.title
    assert "Check the warnings now in force" in told.body
