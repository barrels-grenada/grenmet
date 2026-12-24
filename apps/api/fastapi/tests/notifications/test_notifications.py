"""Notifications: workflow events, preferences, settings, email outbox, sweeps."""

import uuid
from collections.abc import AsyncIterator
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.auth.config import auth_settings
from src.auth.models import Role, RoleAssignmentScope, User
from src.config import settings
from src.email_config import email_settings
from src.exceptions import AppException
from src.feature_flags import service as flag_service
from src.feature_flags.keys import HR_APP_NOTIFICATION_LINKS
from src.feature_flags.models import FeatureFlag
from src.hr import notifications as hr_notifications
from src.hr.leave.schemas import LeaveRequestCreate
from src.hr.leave.service import create_leave_request
from src.hr.models import EmploymentRecord, EmploymentStatus, Organisation
from src.hr.training.models import TrainingRecord
from src.hr.workflow.models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowStepTemplate,
    WorkflowTemplate,
    WorkflowType,
)
from src.hr.workflow.schemas import WorkflowActionRequest
from src.hr.workflow.service import apply_workflow_action
from src.notifications import dispatch
from src.notifications import service as notification_service
from src.notifications.config import notification_settings
from src.notifications.models import (
    DeliveryStatus,
    Notification,
    NotificationDelivery,
    NotificationSetting,
)
from src.notifications.schemas import (
    NotificationParams,
    NotificationPreferenceUpdate,
    NotificationSettingUpdate,
)
from src.organisations.models import OrganisationKind, PlatformOrganisation
from src.push import service as push_service
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_ready_staff,
    make_role_with_permission,
    make_user,
)


async def _hr_admin_role(db: AsyncSession) -> Role:
    role = await db.scalar(select(Role).where(Role.name == "hr-admin"))
    if role is None:
        role, _ = await make_role_with_permission(
            db, "workflow.instance.view", role_name="hr-admin"
        )
    return role


async def _leave_setup(db: AsyncSession, department_id: str):
    """Requester, a department approver, and an organisation-wide HR admin."""
    dept = await make_department(db, department_id)
    approver_role, _ = await make_role_with_permission(
        db, "workflow.instance.action", "workflow.instance.view"
    )
    template = WorkflowTemplate(
        department_id=dept.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        name="Leave approval",
    )
    db.add(template)
    await db.flush()
    db.add(
        WorkflowStepTemplate(
            workflow_template_id=template.id,
            step_order=1,
            required_role_id=approver_role.id,
            label="Supervisor",
        )
    )
    await db.commit()

    requester = await make_user(db)
    create_role, _ = await make_role_with_permission(db, "leave.request.create.self")
    await assign_role(db, user=requester, role=create_role)
    await make_ready_staff(db, requester, dept.id)

    approver = await make_user(db)
    await make_employee(db, user=approver, department_id=dept.id)
    await assign_role(
        db,
        user=approver,
        role=approver_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=dept.id,
    )
    hr_admin = await make_user(db)
    await assign_role(
        db, user=hr_admin, role=await _hr_admin_role(db), scope=RoleAssignmentScope.ALL
    )
    return dept, requester, approver, hr_admin


async def _submit_leave(db: AsyncSession, requester: User, department_id: str):
    return await create_leave_request(
        session=db,
        current_user=requester,
        payload=LeaveRequestCreate(
            department_id=department_id,
            leave_type="VACATION",
            start_date="2026-10-12",
            end_date="2026-10-16",
            days_requested=Decimal("5.0"),
            reason="Family matter that must not be emailed",
        ),
    )


async def _inbox(db: AsyncSession, user: User) -> list[Notification]:
    rows = await db.execute(
        select(Notification).where(Notification.recipient_user_id == user.id)
    )
    return list(rows.scalars().all())


async def _deliveries(
    db: AsyncSession, notification: Notification
) -> list[NotificationDelivery]:
    rows = await db.execute(
        select(NotificationDelivery).where(
            NotificationDelivery.notification_id == notification.id
        )
    )
    return list(rows.scalars().all())


async def _set_link_flag(db: AsyncSession, *, on: bool) -> None:
    await db.execute(
        delete(FeatureFlag).where(FeatureFlag.key == HR_APP_NOTIFICATION_LINKS)
    )
    if on:
        db.add(
            FeatureFlag(
                key=HR_APP_NOTIFICATION_LINKS,
                enabled=True,
                audience={"everyone": True},
            )
        )
    await db.commit()
    flag_service.clear_cache()


@pytest.fixture(autouse=True)
async def _hr_app(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> AsyncIterator[None]:
    """The HR app base URL, its launch flag and the slug its links use."""
    monkeypatch.setattr(auth_settings, "HR_APP_URL", "https://hr.test.example/")
    await _set_link_flag(db_async, on=True)
    if await db_async.get(PlatformOrganisation, "gaa") is None:
        db_async.add(
            PlatformOrganisation(
                id="gaa",
                slug="gaa",
                name="Grenada Airports Authority",
                kind=OrganisationKind.BUSINESS.value,
                status="active",
            )
        )
        await db_async.commit()
    yield
    await _set_link_flag(db_async, on=False)


@pytest.mark.parametrize(
    ("portal_path", "page"),
    [
        ("/hr/leave", "/me/leave"),
        ("/hr/absentee", "/forms/absentee"),
        ("/hr/shift", "/forms/shift-exchange"),
        ("/hr/status", "/forms/status"),
        ("/hr/timesheet", "/me/timesheets"),
        ("/hr/parking", "/me/parking"),
        ("/hr/payroll", "/payroll"),
        ("/hr/documents", "/me/documents"),
        ("/hr/training", "/training"),
        ("/roster", "/roster"),
    ],
)
async def test_hr_link_points_at_the_hr_app_page(
    db_async: AsyncSession, portal_path: str, page: str
) -> None:
    link = await hr_notifications.hr_link(db_async, "gaa", portal_path)
    assert link == f"https://hr.test.example/gaa{page}"


async def test_hr_link_keeps_the_portal_where_the_hr_app_has_no_page(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    for portal_path in ("/hr/approvals", "/hr"):
        assert await hr_notifications.hr_link(db_async, "gaa", portal_path) == (
            portal_path
        )
    # No organisation, an organisation without a slug row, or no HR app URL.
    assert await hr_notifications.hr_link(db_async, None, "/hr/leave") == "/hr/leave"
    assert await hr_notifications.hr_link(db_async, "nope", "/hr/leave") == (
        "/hr/leave"
    )
    monkeypatch.setattr(auth_settings, "HR_APP_URL", "")
    assert await hr_notifications.hr_link(db_async, "gaa", "/hr/leave") == "/hr/leave"


async def test_hr_link_keeps_the_portal_while_the_launch_flag_is_off(
    db_async: AsyncSession,
) -> None:
    await _set_link_flag(db_async, on=False)
    assert await hr_notifications.hr_link(db_async, "gaa", "/hr/leave") == "/hr/leave"


@pytest.mark.parametrize(
    "url",
    ["", "http://localhost:3016", "http://127.0.0.1:3016/", "http://[::1]:3016"],
)
async def test_hr_link_ignores_an_unusable_url_outside_local(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, url: str
) -> None:
    """The worker has no HR_APP_URL and falls back to the localhost default."""
    monkeypatch.setattr(auth_settings, "HR_APP_URL", url)
    for environment in ("staging", "production"):
        monkeypatch.setattr(auth_settings, "ENVIRONMENT", environment)
        assert await hr_notifications.hr_link(db_async, "gaa", "/hr/leave") == (
            "/hr/leave"
        )


async def test_hr_link_allows_a_local_url_in_local_development(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_settings, "HR_APP_URL", "http://localhost:3016")
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", "local")
    assert await hr_notifications.hr_link(db_async, "gaa", "/hr/leave") == (
        "http://localhost:3016/gaa/me/leave"
    )


async def test_owner_gets_their_page_and_officers_the_officer_link(
    db_async: AsyncSession,
) -> None:
    dept = await make_department(db_async, "dept_ntf_split")
    owner = await make_user(db_async)
    officer = await make_user(db_async)
    await make_employee(db_async, user=owner, department_id=dept.id)
    await assign_role(
        db_async,
        user=officer,
        role=await _hr_admin_role(db_async),
        scope=RoleAssignmentScope.ALL,
    )
    await hr_notifications._notify_owner_and_officers(
        db_async,
        owner_id=owner.id,
        owner_link="https://hr.test.example/gaa/me/documents",
        officer_link="/hr/documents",
        organisation_id="gaa",
        event_key="document.expiring",
        context={
            "document_title": "Passport",
            "employee_name": "A B",
            "expiry_date": "01 Jan 2027",
            "days_left": 5,
        },
    )
    await db_async.commit()
    [mine] = await _inbox(db_async, owner)
    [theirs] = await _inbox(db_async, officer)
    assert mine.link_path == "https://hr.test.example/gaa/me/documents"
    assert theirs.link_path == "/hr/documents"


async def test_training_expiry_links_the_employee_to_the_portal_and_hr_to_the_hr_app(
    db_async: AsyncSession,
) -> None:
    dept = await make_department(db_async, "dept_ntf_train_links")
    employee = await make_user(db_async)
    officer = await make_user(db_async)
    await make_employee(db_async, user=employee, department_id=dept.id)
    await assign_role(
        db_async,
        user=officer,
        role=await _hr_admin_role(db_async),
        scope=RoleAssignmentScope.ALL,
    )
    db_async.add(
        TrainingRecord(
            organisation_id="gaa",
            department_id=dept.id,
            user_id=employee.id,
            course_name="First aid",
            provider="GRC",
            completed_on=date(2024, 1, 1),
            result="completed",
            expires_on=hr_notifications.today() + timedelta(days=5),
            created_by=employee.id,
        )
    )
    await db_async.commit()
    await hr_notifications.sweep_training_expiry(db_async)
    await db_async.commit()
    [mine] = await _inbox(db_async, employee)
    assert mine.link_path == "/hr/training"  # the HR page is the officers' list
    officer_links = {
        n.link_path for n in await _inbox(db_async, officer) if "First aid" in n.title
    }
    assert officer_links == {"https://hr.test.example/gaa/training"}


async def test_email_link_only_passes_our_own_app_origins() -> None:
    assert dispatch.link_url("https://evil.example/gaa/me/leave") is None
    assert dispatch.link_url("http://hr.test.example.evil.example/x") is None
    assert dispatch.link_url("//evil.example/x") is not None  # joined as a path
    assert dispatch.link_url("https://hr.test.example/gaa/me/leave") == (
        "https://hr.test.example/gaa/me/leave"
    )
    portal = notification_settings.NOTIFICATIONS_WEB_BASE_URL.rstrip("/")
    assert dispatch.link_url(f"{portal}/hr/leave") == f"{portal}/hr/leave"


async def test_email_link_is_not_joined_to_the_portal_for_an_hr_app_link() -> None:
    url = "https://hr.test.example/gaa/me/leave"
    assert dispatch.link_url(url) == url
    assert dispatch.link_url("/hr/approvals") == (
        f"{notification_settings.NOTIFICATIONS_WEB_BASE_URL.rstrip('/')}/hr/approvals"
    )


async def test_submit_notifies_approver_not_requester(db_async: AsyncSession) -> None:
    dept, requester, approver, _ = await _leave_setup(db_async, "dept_ntf_submit")
    await _submit_leave(db_async, requester, dept.id)

    [waiting] = await _inbox(db_async, approver)
    assert waiting.event_key == "workflow.step_awaiting"
    assert waiting.title == "Leave request waiting for your approval"
    assert "12 Oct 2026 to 16 Oct 2026" in waiting.body
    assert "Family matter" not in waiting.body  # reasons never leave the portal
    assert waiting.link_path == "/hr/approvals"
    assert len(await _deliveries(db_async, waiting)) == 1
    assert await _inbox(db_async, requester) == []


async def test_final_approval_notifies_requester_and_hr(db_async: AsyncSession) -> None:
    dept, requester, approver, hr_admin = await _leave_setup(db_async, "dept_ntf_ok")
    leave = await _submit_leave(db_async, requester, dept.id)

    await apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=leave.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )

    [approved] = await _inbox(db_async, requester)
    assert approved.event_key == "workflow.approved"
    assert approved.title == "Your leave request was approved"
    # The HR app has the requester's leave page; approvals stay on the portal.
    assert approved.link_path == "https://hr.test.example/gaa/me/leave"
    hr_events = {n.event_key for n in await _inbox(db_async, hr_admin)}
    assert "workflow.final_approved_hr" in hr_events
    # The approver caused the event and is not told about their own action.
    assert {n.event_key for n in await _inbox(db_async, approver)} == {
        "workflow.step_awaiting"
    }


async def test_rejection_and_return_notify_requester(db_async: AsyncSession) -> None:
    dept, requester, approver, _ = await _leave_setup(db_async, "dept_ntf_reject")
    leave = await _submit_leave(db_async, requester, dept.id)
    await apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=leave.workflow_instance_id,
        action_in=WorkflowActionRequest(
            action=WorkflowAction.RETURN, comments="Attach the form"
        ),
    )
    inbox = await _inbox(db_async, requester)
    assert [n.event_key for n in inbox] == ["workflow.returned"]
    assert "Attach the form" in inbox[0].body


async def test_muted_email_keeps_in_app(db_async: AsyncSession) -> None:
    dept, requester, approver, _ = await _leave_setup(db_async, "dept_ntf_mute")
    await notification_service.update_preferences(
        session=db_async,
        user=requester,
        payload=[
            NotificationPreferenceUpdate(
                event_key="workflow.approved", email_enabled=False
            )
        ],
    )
    leave = await _submit_leave(db_async, requester, dept.id)
    await apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=leave.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    [approved] = await _inbox(db_async, requester)
    assert await _deliveries(db_async, approved) == []


async def test_approval_emails_cannot_be_muted(db_async: AsyncSession) -> None:
    # An employee: approvals reach staff only, so a non-employee would get the
    # "unknown notification" refusal instead (#2362).
    user = await make_user(db_async)
    department = await make_department(db_async, "dept_ntf_approval_mute")
    await make_employee(db_async, user=user, department_id=department.id)
    with pytest.raises(AppException, match="cannot be turned off"):
        await notification_service.update_preferences(
            session=db_async,
            user=user,
            payload=[
                NotificationPreferenceUpdate(
                    event_key="workflow.step_awaiting", email_enabled=False
                )
            ],
        )


async def test_disabled_event_creates_nothing(db_async: AsyncSession) -> None:
    dept, requester, approver, _ = await _leave_setup(db_async, "dept_ntf_off")
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="workflow.step_awaiting",
            enabled=False,
            recipient_roles=[],
            params={},
        )
    )
    await db_async.commit()
    await _submit_leave(db_async, requester, dept.id)
    assert await _inbox(db_async, approver) == []


async def test_settings_validate_and_apply_custom_wording(
    db_async: AsyncSession,
) -> None:
    dept, requester, approver, _ = await _leave_setup(db_async, "dept_ntf_words")
    admin = await make_user(db_async, superuser=True)
    with pytest.raises(AppException):
        await notification_service.update_setting(
            session=db_async,
            actor=admin,
            organisation_id="gaa",
            event_key="workflow.step_awaiting",
            payload=NotificationSettingUpdate(
                enabled=True, email_enabled=True, title_template="{{ broken "
            ),
        )
    saved = await notification_service.update_setting(
        session=db_async,
        actor=admin,
        organisation_id="gaa",
        event_key="workflow.step_awaiting",
        payload=NotificationSettingUpdate(
            enabled=True,
            email_enabled=True,
            title_template="Please approve: {{ requester_name }}",
        ),
    )
    assert saved.customised is True
    await _submit_leave(db_async, requester, dept.id)
    [waiting] = await _inbox(db_async, approver)
    assert waiting.title == f"Please approve: {requester.full_name}"


async def test_settings_require_manage_permission(db_async: AsyncSession) -> None:
    await make_department(db_async, "dept_ntf_perm")
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "workflow.instance.view")
    await assign_role(db_async, user=user, role=role, scope=RoleAssignmentScope.ALL)
    with pytest.raises(AppException):
        await notification_service.read_settings(
            session=db_async, actor=user, organisation_id="gaa"
        )


# ── Email outbox ──────────────────────────────────────────────────────────────


@pytest.fixture
def email_on(monkeypatch: pytest.MonkeyPatch, production_delivery: None) -> None:
    _ = production_delivery
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@barrels.gd")
    monkeypatch.setattr(email_settings, "SMTP_HOST", "mailpit")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", ""
    )


async def _queued(db: AsyncSession, user: User) -> NotificationDelivery:
    await notification_service.notify(
        db,
        event_key="workflow.approved",
        organisation_id="gaa",
        recipients=(user.id,),
        context={"request_type": "Leave request", "summary": "12 Oct <b>x</b>"},
        link_path="/hr/leave",
    )
    await db.commit()
    [notification] = await _inbox(db, user)
    [delivery] = await _deliveries(db, notification)
    return delivery


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("event_key", ["notifications.notice", "gms.warning_changed"])
async def test_the_bell_rings_while_the_email_and_the_browser_alert_are_held(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, event_key: str
) -> None:
    """Somebody who is not on the list sees a notice in the portal, and nowhere else."""
    person = await make_user(db_async)
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(
        email_settings, "NON_PRODUCTION_RECIPIENTS", "somebody.else@example.test"
    )
    count = await notification_service.notify(
        db_async,
        event_key=event_key,
        organisation_id="gaa",
        recipients=(person.id,),
        context={"title": "Notice", "headline": "Warning"},
    )
    await db_async.commit()
    assert count == 1
    inbox = await notification_service.list_inbox(session=db_async, user=person)
    assert inbox.count == 1
    [notice] = await _inbox(db_async, person)
    assert notice.in_bell
    assert recipients.HELD not in notice.title

    await dispatch.process_due_deliveries(session=db_async)
    [delivery] = await _deliveries(db_async, notice)
    await db_async.refresh(delivery)
    assert (delivery.status, delivery.last_error) == (
        DeliveryStatus.SKIPPED.value,
        recipients.HELD,
    )
    browser = push_service.PushTarget(
        id=uuid.uuid4(), endpoint="https://push.example.test/1", p256dh="", auth=""
    )
    outcome = await push_service.send(browser, {"title": notice.title})
    assert outcome.held


@pytest.mark.usefixtures("email_on")
@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_staff_who_hear_of_a_ticket_too_did_not_ask_for_the_mail(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    """The member who claims a ticket gets the mail everywhere. A role that the
    organisation added gets it from production, and elsewhere only from the list."""
    await make_department(db_async, "dept_ntf_ticket")
    member, listed, other = [await make_user(db_async) for _ in range(3)]
    for person in (listed, other):
        await assign_role(
            db_async,
            user=person,
            role=await _hr_admin_role(db_async),
            scope=RoleAssignmentScope.ALL,
        )
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="events.ticket_issued",
            enabled=True,
            email_enabled=True,
            recipient_roles=["hr-admin"],
            params={},
        )
    )
    await db_async.commit()
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", listed.email)

    told = await notification_service.notify(
        db_async,
        event_key="events.ticket_issued",
        organisation_id="gaa",
        recipients=iter([member.id]),
        context={"title": "Concert", "count": "2", "starts": "Friday"},
    )
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async)

    assert told == 3
    outcome = {}
    for person in (member, listed, other):
        [notice] = await _inbox(db_async, person)
        assert notice.in_bell
        [delivery] = await _deliveries(db_async, notice)
        await db_async.refresh(delivery)
        outcome[person.id] = (delivery.status, delivery.last_error)
    sent = (DeliveryStatus.SENT.value, None)
    held = (DeliveryStatus.SKIPPED.value, recipients.HELD)
    assert outcome == {
        member.id: sent,
        listed.id: sent,
        other.id: sent if environment == "production" else held,
    }


@pytest.mark.usefixtures("email_on")
async def test_unlisted_staff_mail_is_held_without_a_retry(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    delivery = await _queued(db_async, await make_user(db_async))
    await dispatch.process_due_deliveries(session=db_async)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.SKIPPED.value
    assert delivery.last_error == "Held: test environment"
    assert delivery.sent_at is delivery.next_retry_at is None


@pytest.mark.usefixtures("email_on")
async def test_listed_staff_address_does_not_need_a_whole_domain(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", "other.test"
    )
    user = await make_user(db_async)
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", user.email)
    delivery = await _queued(db_async, user)
    await dispatch.process_due_deliveries(session=db_async)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.SENT.value


@pytest.mark.usefixtures("email_on")
async def test_dispatch_sends_escaped_email_with_link(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    delivery = await _queued(db_async, user)
    sent: list[dict[str, str]] = []

    handled = await dispatch.process_due_deliveries(
        session=db_async, sender=lambda **kwargs: sent.append(kwargs)
    )

    assert handled == 1
    assert sent[0]["email_to"] == user.email
    assert sent[0]["subject"] == "Your leave request was approved"
    assert "/hr/leave" in sent[0]["html_content"]
    assert "&lt;b&gt;x&lt;/b&gt;" in sent[0]["html_content"]
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.SENT.value
    assert (
        await dispatch.process_due_deliveries(session=db_async, sender=sent.append) == 0
    )


@pytest.mark.usefixtures("email_on")
async def test_dispatch_skips_disallowed_domain(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", "barrels.gd"
    )
    user = await make_user(db_async, email="someone@example.com")
    delivery = await _queued(db_async, user)
    sent: list[object] = []
    await dispatch.process_due_deliveries(session=db_async, sender=sent.append)
    await db_async.refresh(delivery)
    assert sent == []
    assert delivery.status == DeliveryStatus.SKIPPED.value
    assert "domain" in (delivery.last_error or "")


@pytest.mark.usefixtures("email_on")
async def test_dispatch_failure_backs_off(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    delivery = await _queued(db_async, user)

    def boom(**_kwargs: object) -> None:
        raise RuntimeError("provider down")

    await dispatch.process_due_deliveries(session=db_async, sender=boom)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.FAILED.value
    assert delivery.attempts == 1
    assert delivery.next_retry_at is not None
    assert delivery.next_retry_at > utc_now()
    # Not due yet: the next run leaves it alone.
    assert await dispatch.process_due_deliveries(session=db_async, sender=boom) == 0


@pytest.mark.usefixtures("email_on")
async def test_a_retried_notification_email_keeps_its_key_and_no_address(
    db_async: AsyncSession,
) -> None:
    """A send that timed out after Resend accepted it is retried with the same
    idempotency key, so the person gets one email; the stored error is the class
    only, because a provider message can quote the address (audit 28 Nov 2026)."""
    user = await make_user(db_async)
    delivery = await _queued(db_async, user)
    keys: list[object] = []

    def flaky(**kwargs: object) -> None:
        if kwargs["email_to"] != user.email:
            return
        keys.append(kwargs["idempotency_key"])
        if len(keys) == 1:
            raise RuntimeError(f"read timed out sending to {kwargs['email_to']}")

    await dispatch.process_due_deliveries(session=db_async, sender=flaky)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.FAILED.value
    assert delivery.last_error == "Delivery failed: RuntimeError"
    delivery.next_retry_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async, sender=flaky)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.SENT.value
    assert keys == [f"notification-delivery/{delivery.id}"] * 2


@pytest.mark.parametrize(
    ("attempts", "seconds"),
    [(1, 10), (2, 20), (3, 40), (4, 80), (9, 2560), (10, 3600), (20, 3600)],
)
def test_email_retry_delay_doubles_from_ten_seconds_and_caps_at_an_hour(
    attempts: int, seconds: int
) -> None:
    assert dispatch._retry_delay_seconds(attempts) == seconds


@pytest.mark.usefixtures("email_on")
async def test_email_delivery_waits_then_stops_when_attempts_run_out(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    delivery = await _queued(db_async, user)

    def boom(**_kwargs: object) -> None:
        raise RuntimeError("provider down")

    async def make_due() -> None:
        # The cron run only picks a failed row once its wait has passed.
        await db_async.execute(
            update(NotificationDelivery)
            .where(NotificationDelivery.id == delivery.id)
            .values(next_retry_at=utc_now() - timedelta(days=1))
        )
        await db_async.commit()

    # Three attempts allowed: the waits after each failure are 10 s, 20 s, 40 s.
    for attempt, seconds in ((1, 10), (2, 20), (3, 40)):
        await make_due()
        before = utc_now()
        assert (
            await dispatch.process_due_deliveries(
                session=db_async, sender=boom, max_attempts=3
            )
            == 1
        )
        await db_async.refresh(delivery)
        assert delivery.attempts == attempt
        assert timedelta(seconds=seconds - 5) <= delivery.next_retry_at - before
        assert delivery.next_retry_at - before <= timedelta(seconds=seconds + 5)

    # Exhausted: still FAILED, but no attempt is left, so even a due row is not picked.
    await make_due()
    assert (
        await dispatch.process_due_deliveries(
            session=db_async, sender=boom, max_attempts=3
        )
        == 0
    )
    await db_async.refresh(delivery)
    assert (delivery.status, delivery.attempts) == (DeliveryStatus.FAILED.value, 3)


# ── Sweeps ────────────────────────────────────────────────────────────────────


def test_reminder_lead_picks_tightest_window() -> None:
    assert hr_notifications.reminder_lead(40, [30, 7]) is None
    assert hr_notifications.reminder_lead(30, [30, 7]) == 30
    assert hr_notifications.reminder_lead(12, [30, 7]) == 30
    assert hr_notifications.reminder_lead(5, [30, 7]) == 7
    assert hr_notifications.reminder_lead(-1, [30, 7]) is None


async def test_training_expiry_reminds_once(db_async: AsyncSession) -> None:
    dept = await make_department(db_async, "dept_ntf_expiry")
    employee = await make_user(db_async)
    await make_employee(db_async, user=employee, department_id=dept.id)
    db_async.add(
        TrainingRecord(
            organisation_id="gaa",
            department_id=dept.id,
            user_id=employee.id,
            course_name="Fire warden",
            provider="GFD",
            completed_on=date(2024, 1, 1),
            result="completed",
            expires_on=hr_notifications.today() + timedelta(days=5),
            created_by=employee.id,
        )
    )
    await db_async.commit()

    assert await hr_notifications.sweep_training_expiry(db_async) >= 1
    await db_async.commit()
    assert await hr_notifications.sweep_training_expiry(db_async) == 0
    [reminder] = await _inbox(db_async, employee)
    assert reminder.title.startswith("Fire warden expires on")


async def _overdue_under(
    db: AsyncSession,
    supervisor: User,
    requester: User,
    approver: User,
    department_id: str,
) -> None:
    """A request that has waited six days for ``approver``, who reports to ``supervisor``."""
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == approver.id)
        .values(supervisor_id=supervisor.id)
    )
    leave = await _submit_leave(db, requester, department_id)
    await db.execute(
        update(ApprovalActionLog)
        .where(ApprovalActionLog.workflow_instance_id == leave.workflow_instance_id)
        .values(created_at=utc_now() - timedelta(days=6))
    )
    await db.commit()


async def test_overdue_approval_reminds_then_escalates(db_async: AsyncSession) -> None:
    dept, requester, approver, hr_admin = await _leave_setup(db_async, "dept_ntf_late")
    supervisor = await make_user(db_async)
    await make_employee(db_async, user=supervisor, department_id=dept.id)
    await _overdue_under(db_async, supervisor, requester, approver, dept.id)

    await hr_notifications.sweep_overdue_approvals(db_async)
    await db_async.commit()
    assert "workflow.step_overdue" in {
        n.event_key for n in await _inbox(db_async, approver)
    }
    assert [n.event_key for n in await _inbox(db_async, supervisor)] == [
        "workflow.step_escalated"
    ]
    assert "workflow.step_escalated" in {
        n.event_key for n in await _inbox(db_async, hr_admin)
    }
    # Idempotent: a second run the same day adds nothing.
    assert await hr_notifications.sweep_overdue_approvals(db_async) == 0


@pytest.mark.parametrize("left", ["last day passed", "ended", "another organisation"])
async def test_an_escalation_skips_a_supervisor_who_no_longer_works_there(
    db_async: AsyncSession, left: str
) -> None:
    dept, requester, approver, hr_admin = await _leave_setup(db_async, "dept_ntf_left")
    if left == "another organisation":
        db_async.add(Organisation(id="elsewhere", name="Elsewhere", code="ELSE"))
        await db_async.commit()
        place = await make_department(db_async, organisation_id="elsewhere")
    else:
        place = dept
    supervisor = await make_user(db_async)
    employment = await make_employee(db_async, user=supervisor, department_id=place.id)
    if left == "last day passed":
        employment.end_date = local_today() - timedelta(days=1)
    elif left == "ended":
        employment.status = EmploymentStatus.TERMINATED
    await _overdue_under(db_async, supervisor, requester, approver, dept.id)

    await hr_notifications.sweep_overdue_approvals(db_async)
    await db_async.commit()

    assert await _inbox(db_async, supervisor) == []
    # The approver and HR still hear about it, each with the message of this sweep.
    assert "workflow.step_overdue" in {
        n.event_key for n in await _inbox(db_async, approver)
    }
    assert "workflow.step_escalated" in {
        n.event_key for n in await _inbox(db_async, hr_admin)
    }


# ── API ───────────────────────────────────────────────────────────────────────


async def test_inbox_endpoints(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    superuser = await db_async.scalar(
        select(User).where(User.email == str(settings.FIRST_SUPERUSER))
    )
    assert superuser is not None
    await notification_service.notify(
        db_async,
        event_key="roster.published",
        organisation_id="gaa",
        recipients=(superuser.id,),
        context={"department": "Met", "period": "October"},
        link_path="/roster",
    )
    await db_async.commit()

    count = await async_client.get(
        "/api/v1/notifications/unread-count", headers=superuser_token_headers_async
    )
    assert count.json() == {"count": 1}
    inbox = await async_client.get(
        "/api/v1/notifications", headers=superuser_token_headers_async
    )
    [item] = inbox.json()["data"]
    assert item["title"] == "Met roster published"
    read = await async_client.post(
        f"/api/v1/notifications/{item['id']}/read",
        headers=superuser_token_headers_async,
    )
    assert read.status_code == 200
    assert read.json()["read_at"] is not None
    count = await async_client.get(
        "/api/v1/notifications/unread-count", headers=superuser_token_headers_async
    )
    assert count.json() == {"count": 0}

    prefs = await async_client.get(
        "/api/v1/notifications/preferences", headers=superuser_token_headers_async
    )
    assert any(
        p["event_key"] == "workflow.step_awaiting" and not p["email_mutable"]
        for p in prefs.json()
    )

    settings_response = await async_client.get(
        "/api/v1/notifications/settings?organisation_id=gaa",
        headers=superuser_token_headers_async,
    )
    assert settings_response.status_code == 200
    overdue = next(
        e
        for e in settings_response.json()["events"]
        if e["event_key"] == "workflow.step_overdue"
    )
    assert overdue["params"]["remind_after_days"] == 2


async def test_other_users_notification_is_not_found(db_async: AsyncSession) -> None:
    owner = await make_user(db_async)
    other = await make_user(db_async)
    await notification_service.notify(
        db_async,
        event_key="roster.published",
        organisation_id="gaa",
        recipients=(owner.id,),
        context={"department": "Met", "period": "October"},
    )
    await db_async.commit()
    [notification] = await _inbox(db_async, owner)
    with pytest.raises(AppException):
        await notification_service.mark_read(
            session=db_async, user=other, notification_id=notification.id
        )


def test_params_model_rejects_out_of_range() -> None:
    with pytest.raises(ValueError, match="Input should be greater than or equal to 1"):
        NotificationParams(remind_after_days=0)
