"""The deletion of an account and a form, a decision or a reminder at the same moment take
turns. Whoever comes second waits for the first, and neither brings back what the deletion
clears."""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import date, timedelta
from types import ModuleType
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service, usernames
from src.auth.models import Role, RoleAssignmentScope, User
from src.database import async_session_factory
from src.exceptions import AppException
from src.hr import notifications as hr_notifications
from src.hr.absentee import service as absentee
from src.hr.dailystatus import service as dailystatus
from src.hr.dependencies import lock_form
from src.hr.exceptions import ParkingPermitNotFoundError
from src.hr.leave import service as leave
from src.hr.leave.schemas import LeaveRequestSubmit
from src.hr.models import RequestStatus
from src.hr.parking import service as parking
from src.hr.parking.models import ParkingPermit
from src.hr.parking.schemas import ParkingPermitIssue
from src.hr.payroll import access as payroll_access
from src.hr.payroll import service as payroll
from src.hr.payroll.models import PayPeriod
from src.hr.workflow import service as workflow
from src.hr.workflow.models import (
    ApprovalActionLog,
    WorkflowAction,
    WorkflowStepTemplate,
    WorkflowTemplate,
)
from src.hr.workflow.schemas import WorkflowActionRequest
from src.notifications import events, named_people, scheduler
from src.notifications import service as notification_service
from src.notifications.models import Notification
from src.notifications.named_people import ABOUT_DELETED
from src.organisations import grants
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.hr import payroll_setup
from tests.hr.test_form_locks import NAMES, _draft, _saved
from tests.utils.lock_waits import wait_until_blocked

GONE = "This account has been deleted"
NUMBER = "+14735550151"
NEW_NUMBER = "+14735550152"
SERVICES: dict[str, ModuleType] = {
    "leave": leave,
    "absence": absentee,
    "status": dailystatus,
    "parking": parking,
}
#: Where a form keeps the sender's phone number.
PHONE_FIELD = {"leave": "contact_phone", "parking": "phone"}


async def _delete(user_id: uuid.UUID) -> None:
    """Somebody else deletes the account, in a session of their own."""
    async with async_session_factory() as session:
        gone = await session.get_one(User, user_id)
        await service.delete_user(session=session, user=gone)


async def _start_deletion(user_id: uuid.UUID) -> asyncio.Task[None]:
    """Until the deletion waits for a lock, or has ended without waiting for any."""
    deletion = asyncio.create_task(_delete(user_id))
    while not deletion.done():
        try:
            await wait_until_blocked(within=0.2)
        except AssertionError:
            continue
        break
    return deletion


async def _approver_in(db: AsyncSession, department_id: str) -> User:
    """Holds the role of the department's approval step. Never a superuser here: every
    deletion locks the superusers, so it would wait for one who decides anyway."""
    role = await db.scalar(
        select(Role)
        .join(WorkflowStepTemplate, WorkflowStepTemplate.required_role_id == Role.id)
        .join(
            WorkflowTemplate,
            WorkflowTemplate.id == WorkflowStepTemplate.workflow_template_id,
        )
        .where(WorkflowTemplate.department_id == department_id)
    )
    assert role is not None
    sees_requests, _ = await make_role_with_permission(db, "workflow.instance.view")
    approver = await make_user(db)
    await make_employee(db, user=approver, department_id=department_id)
    for held in (role, sees_requests):
        await assign_role(db, user=approver, role=held, scope=RoleAssignmentScope.ALL)
    return approver


async def _draft_of_maria(
    db: AsyncSession, name: str
) -> tuple[User, uuid.UUID, Any, User]:
    """A draft with the sender's number, and somebody who is told when it is sent."""
    form = NAMES[name]
    user, form_id, payload = await _draft(db, form)
    user.first_name, user.last_name = "Maria", "Joseph"
    await db.commit()
    if name in PHONE_FIELD:
        payload = payload.model_copy(update={PHONE_FIELD[name]: NUMBER})
        await form.changes["edit"](db, user, form_id, payload)
    return user, form_id, payload, await _approver_in(db, payload.department_id)


async def _told(user_id: uuid.UUID) -> list[str]:
    async with async_session_factory() as session:
        notices = await session.scalars(
            select(Notification).where(Notification.recipient_user_id == user_id)
        )
        return [f"{notice.title} | {notice.body}" for notice in notices]


@pytest.mark.parametrize(
    ("name", "change"),
    [
        (name, change)
        for name, form in NAMES.items()
        for change in ("file", *form.changes)
    ],
)
async def test_a_form_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession, name: str, change: str
) -> None:
    """The sender was let in before the deletion, so their rights are still loaded."""
    form = NAMES[name]
    user, form_id, late, _ = await _draft_of_maria(db_async, name)
    await _delete(user.id)

    async with async_session_factory() as waiting:
        write = (
            form.create(session=waiting, current_user=user, payload=late)
            if change == "file"
            else form.changes[change](waiting, user, form_id, late)
        )
        with pytest.raises(AppException) as refused:
            await write

    assert (refused.value.status_code, refused.value.message) == (409, GONE)
    async with async_session_factory() as session:
        [saved] = await session.scalars(select(form.model))
    assert saved.id == form_id
    assert saved.status == RequestStatus.DRAFT
    if name in PHONE_FIELD:
        assert getattr(saved, PHONE_FIELD[name]) is None


@pytest.mark.parametrize("change", ["file", "edit", "send", "issue"])
async def test_nobody_files_or_issues_a_permit_for_a_deleted_account(
    db_async: AsyncSession, change: str
) -> None:
    """A colleague files the permit, and an officer issues the decal. The number and the
    name typed there would be the deleted person's."""
    user, permit_id, late, _ = await _draft_of_maria(db_async, "parking")
    colleague = await make_user(db_async, superuser=True)
    permit = await db_async.get_one(ParkingPermit, permit_id)
    permit.submitted_by_user_id = colleague.id
    if change == "issue":
        permit.status = RequestStatus.APPROVED
        permit.workflow_instance_id = None
    await db_async.commit()
    await _delete(user.id)

    decal = ParkingPermitIssue(
        decal_number="D1",
        valid_from=local_today(),
        valid_to=local_today() + timedelta(days=30),
        received_by="Maria Joseph",
    )

    async with async_session_factory() as waiting:
        write: Awaitable[object]
        if change == "file":
            write = parking.create_parking_permit(
                session=waiting, current_user=colleague, payload=late
            )
        elif change == "issue":
            write = parking.issue_decal(
                session=waiting,
                current_user=colleague,
                permit_id=permit_id,
                payload=decal,
            )
        else:
            write = NAMES["parking"].changes[change](
                waiting, colleague, permit_id, late
            )
        with pytest.raises(AppException) as refused:
            await write

    assert (refused.value.status_code, refused.value.message) == (409, GONE)
    async with async_session_factory() as session:
        [saved] = await session.scalars(select(ParkingPermit))
    assert (saved.phone, saved.received_by) == (None, None)


@pytest.mark.parametrize("name", list(NAMES))
async def test_a_form_that_is_being_sent_and_the_deletion_take_turns(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """The form is locked and not signed yet when the deletion starts. Both go through, one
    after the other, and the approver keeps a notice without the name."""
    form = NAMES[name]
    user, form_id, _, approver = await _draft_of_maria(db_async, name)
    user_id = user.id
    deletions: list[asyncio.Task[None]] = []

    async def lock_then_wait(*args: Any) -> Any:
        locked = await lock_form(*args)
        deletions.append(await _start_deletion(user_id))
        return locked

    monkeypatch.setattr(SERVICES[name], "lock_form", lock_then_wait)
    await form.changes["send"](db_async, user, form_id, None)
    await asyncio.wait_for(deletions[0], 20)

    saved = await _saved(form, form_id)
    assert saved.status == RequestStatus.SUBMITTED
    if name in PHONE_FIELD:
        assert getattr(saved, PHONE_FIELD[name]) is None
    told = await _told(approver.id)
    assert len(told) == 1
    assert ABOUT_DELETED in told[0]
    assert "Maria" not in told[0]


@pytest.mark.parametrize("name", ["leave", "parking"])
async def test_a_decision_and_the_deletion_of_whoever_asked_take_turns(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    """A rejection changes the form, then tells the person. The deletion starts between."""
    form = NAMES[name]
    user, form_id, _, decider = await _draft_of_maria(db_async, name)
    user_id = user.id
    await form.changes["send"](db_async, user, form_id, None)
    sent = await _saved(form, form_id)
    deletions: list[asyncio.Task[None]] = []
    tell = hr_notifications.workflow_transitioned

    async def save_then_tell(session: AsyncSession, **told: Any) -> None:
        await session.flush()
        deletions.append(await _start_deletion(user_id))
        await tell(session, **told)

    monkeypatch.setattr(hr_notifications, "workflow_transitioned", save_then_tell)
    await workflow.apply_workflow_action(
        session=db_async,
        current_user=decider,
        workflow_instance_id=sent.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.REJECT),
    )
    await asyncio.wait_for(deletions[0], 20)

    saved = await _saved(form, form_id)
    assert saved.status == RequestStatus.REJECTED
    assert getattr(saved, PHONE_FIELD[name]) is None


async def _officer(db: AsyncSession, department_id: str) -> User:
    """Holds the role that HR's reminders and final approvals go to."""
    role = await db.scalar(select(Role).where(Role.name == "hr-admin"))
    if role is None:
        role, _ = await make_role_with_permission(
            db, "workflow.instance.action", role_name="hr-admin"
        )
    officer = await make_user(db)
    await make_employee(db, user=officer, department_id=department_id)
    await assign_role(db, user=officer, role=role, scope=RoleAssignmentScope.ALL)
    return officer


@pytest.mark.parametrize(
    ("action", "status"),
    [
        (WorkflowAction.APPROVE, RequestStatus.APPROVED),
        (WorkflowAction.REJECT, RequestStatus.REJECTED),
    ],
)
async def test_a_superuser_can_still_decide_the_leave_of_a_deleted_person(
    db_async: AsyncSession, action: WorkflowAction, status: RequestStatus
) -> None:
    """The notices read the name as it is now, also when the person was loaded before the
    deletion."""
    user, form_id, payload, _ = await _draft_of_maria(db_async, "leave")
    officer = await _officer(db_async, payload.department_id)
    await NAMES["leave"].changes["send"](db_async, user, form_id, None)
    decider = await make_user(db_async, superuser=True)
    sent = await _saved(NAMES["leave"], form_id)
    await _delete(user.id)
    assert (await db_async.get_one(User, user.id)).full_name == "Maria Joseph"

    await workflow.apply_workflow_action(
        session=db_async,
        current_user=decider,
        workflow_instance_id=sent.workflow_instance_id,
        action_in=WorkflowActionRequest(action=action),
    )

    assert (await _saved(NAMES["leave"], form_id)).status == status
    told = await _told(officer.id)
    assert len(told) == (1 if action == WorkflowAction.APPROVE else 0)
    assert "Maria" not in "".join(told)


@pytest.mark.parametrize("named", [True, False])
async def test_an_approver_decides_the_leave_of_a_deleted_person_only_when_named(
    db_async: AsyncSession, named: bool
) -> None:
    """A role covers people who work here, and the deletion ends that. An approver whom the
    sender named on the step is not looked up by a role."""
    user, form_id, _, approver = await _draft_of_maria(db_async, "leave")
    await leave.submit_leave_request(
        session=db_async,
        current_user=user,
        leave_request_id=form_id,
        payload=LeaveRequestSubmit(co_approver_user_ids=[approver.id] if named else []),
    )
    sent = await _saved(NAMES["leave"], form_id)
    await _delete(user.id)

    decision = workflow.apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=sent.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.REJECT),
    )
    if named:
        await decision
    else:
        with pytest.raises(AppException) as refused:
            await decision
        assert refused.value.status_code == 403

    saved = await _saved(NAMES["leave"], form_id)
    assert saved.status == (
        RequestStatus.REJECTED if named else RequestStatus.SUBMITTED
    )


async def test_a_deleted_person_decides_nothing(db_async: AsyncSession) -> None:
    user, form_id, _, _ = await _draft_of_maria(db_async, "leave")
    await NAMES["leave"].changes["send"](db_async, user, form_id, None)
    decider = await make_user(db_async, superuser=True)
    await make_user(db_async, superuser=True)  # the last one cannot be deleted
    sent = await _saved(NAMES["leave"], form_id)
    await _delete(decider.id)

    async with async_session_factory() as waiting:
        with pytest.raises(AppException) as refused:
            await workflow.apply_workflow_action(
                session=waiting,
                current_user=decider,
                workflow_instance_id=sent.workflow_instance_id,
                action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
            )

    assert (refused.value.status_code, refused.value.message) == (409, GONE)
    saved = await _saved(NAMES["leave"], form_id)
    assert saved.status == RequestStatus.SUBMITTED


async def test_a_decision_takes_both_accounts_in_one_order(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two people who decide on each other's requests at the same moment do not stop each
    other: whoever asked, both take the two accounts by id."""
    people = [await _draft_of_maria(db_async, "leave") for _ in range(2)]
    for user, form_id, _, _ in people:
        user.is_superuser = True
        await db_async.commit()
        await NAMES["leave"].changes["send"](db_async, user, form_id, None)
    taken: list[uuid.UUID] = []
    take = grants._take_account_lock

    async def record(session: AsyncSession, user_id: uuid.UUID) -> None:
        taken.append(user_id)
        await take(session, user_id)

    monkeypatch.setattr(grants, "_take_account_lock", record)
    (one, form_of_one, *_), (other, form_of_other, *_) = people
    for decider, form_id in ((one, form_of_other), (other, form_of_one)):
        taken.clear()
        sent = await _saved(NAMES["leave"], form_id)
        await workflow.apply_workflow_action(
            session=db_async,
            current_user=decider,
            workflow_instance_id=sent.workflow_instance_id,
            action_in=WorkflowActionRequest(action=WorkflowAction.REJECT),
        )
        assert taken[:2] == sorted([one.id, other.id])


async def test_a_number_that_is_being_saved_on_a_moved_permit_stays(
    db_async: AsyncSession,
) -> None:
    """The permit moved with the first person's number on it. The second person's number is
    being saved when the first one's account is deleted."""
    first = await make_user(db_async)
    second = await make_user(db_async)
    department = await make_department(db_async)
    permit = ParkingPermit(
        user_id=first.id,
        department_id=department.id,
        submitted_by_user_id=second.id,
        vehicle_registration_no="PLATE6",
        phone=NUMBER,
    )
    db_async.add(permit)
    await db_async.commit()
    permit.user_id = second.id
    await db_async.commit()

    async with async_session_factory() as editing:
        locked = await lock_form(
            editing, ParkingPermit, permit.id, ParkingPermitNotFoundError
        )
        deletion = await _start_deletion(first.id)
        locked.phone = NEW_NUMBER
        await editing.commit()
    await asyncio.wait_for(deletion, 20)

    async with async_session_factory() as session:
        saved = await session.get_one(ParkingPermit, permit.id)
        trail = await session.scalars(
            select(AuditEntry.changes).where(
                AuditEntry.entity_type == "parking_permit",
                AuditEntry.entity_id == str(permit.id),
            )
        )
        written = str(trail.all())
    assert saved.phone == NEW_NUMBER
    assert NEW_NUMBER in written
    assert NUMBER not in written


async def _insured_until_soon(db: AsyncSession) -> tuple[uuid.UUID, User]:
    """Maria's insurance ends in five days, so the officer gets a reminder with her name."""
    user = await make_user(db)
    user.first_name, user.last_name = "Maria", "Joseph"
    department = await make_department(db)
    await make_employee(db, user=user, department_id=department.id)
    officer = await _officer(db, department.id)
    db.add(
        ParkingPermit(
            user_id=user.id,
            department_id=department.id,
            submitted_by_user_id=user.id,
            vehicle_registration_no="PLATE7",
            decal_number="D7",
            issued_at=utc_now(),
            vehicle_insurance_expiry_date=local_today() + timedelta(days=5),
        )
    )
    await db.commit()
    return user.id, officer


async def _sweep() -> int:
    async with async_session_factory() as session:
        return await scheduler.run_sweeps(session)


async def test_a_reminder_that_is_being_written_is_cleared_by_the_deletion(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The approver is reminded of a request that waits for three days. Nothing is written
    for the sender, so only the lock of the sweep makes the deletion wait."""
    user, form_id, _, approver = await _draft_of_maria(db_async, "leave")
    user_id = user.id
    await NAMES["leave"].changes["send"](db_async, user, form_id, None)
    await db_async.execute(
        update(ApprovalActionLog).values(created_at=utc_now() - timedelta(days=3))
    )
    await db_async.commit()
    deletions: list[asyncio.Task[None]] = []

    async def write_then_wait(session: AsyncSession) -> int:
        written = await hr_notifications.sweep_overdue_approvals(session)
        await session.flush()
        words = await session.execute(
            select(Notification.title, Notification.body).where(
                Notification.recipient_user_id == approver.id,
                Notification.event_key == "workflow.step_overdue",
            )
        )
        assert "Maria Joseph" in str(words.all())
        deletions.append(await _start_deletion(user_id))
        return written

    monkeypatch.setattr(events, "sweeps", lambda: [write_then_wait])
    assert await _sweep() == 1
    await asyncio.wait_for(deletions[0], 20)

    told = await _told(approver.id)
    assert len(told) == 2  # when it was sent, and the reminder
    assert all(ABOUT_DELETED in text for text in told)
    assert "Maria" not in "".join(told)


async def test_a_sweep_that_comes_second_reads_the_new_name(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id, officer = await _insured_until_soon(db_async)
    monkeypatch.setattr(
        events, "sweeps", lambda: [hr_notifications.sweep_parking_insurance]
    )
    sweeps: list[asyncio.Task[int]] = []
    lock = usernames.lock_for_deletion

    async def sweep_starts(session: AsyncSession, user: User) -> None:
        sweeps.append(asyncio.create_task(_sweep()))
        await wait_until_blocked()
        await lock(session, user)

    monkeypatch.setattr(usernames, "lock_for_deletion", sweep_starts)
    await _delete(user_id)
    assert await asyncio.wait_for(sweeps[0], 20) >= 1

    [told] = await _told(officer.id)
    assert "D7" in told
    assert "Maria" not in told


async def test_deletions_do_not_wait_for_each_other_as_for_a_sweep(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async)
    monkeypatch.setattr(named_people, "_PATIENCE", "100ms")
    async with async_session_factory() as another_deletion:
        await named_people.wait_for_sweeps(another_deletion)
        await _delete(user.id)

    async with async_session_factory() as session:
        assert not (await session.get_one(User, user.id)).is_active


async def test_the_deletion_waits_for_a_sweep_only_for_a_short_time(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async)
    monkeypatch.setattr(named_people, "_PATIENCE", "100ms")
    async with async_session_factory() as sweeping:
        await named_people.hold_for_a_sweep(sweeping)

        with pytest.raises(AppException) as refused:
            await _delete(user.id)

    assert refused.value.status_code == 503
    assert refused.value.headers == {"Retry-After": "60"}
    async with async_session_factory() as session:
        still = await session.get_one(User, user.id)
        assert still.is_active
        assert still.email == user.email
        # The limit was for that one wait.
        await named_people.wait_for_sweeps(session)
        assert await session.scalar(select(func.current_setting("lock_timeout"))) == "0"


async def _sent_pay_period(
    db: AsyncSession, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> tuple[User, str, Callable[[], Awaitable[object]]]:
    ops, _, accounts = await payroll_setup.departments(db)
    await payroll_setup.approval_setup(db, accounts.id)
    preparer = await payroll_setup.payroll_user(
        db, "hr.payroll.prepare", department_id=ops.id
    )
    headers = await payroll_setup.headers_for(db, preparer)
    _, period_id = await payroll_setup.calendar_and_period(
        client, headers, accounts.id, date(2026, 9, 1)
    )
    sent = await client.post(
        f"{payroll_setup.API}/periods/{period_id}/submission", headers=headers
    )
    assert sent.status_code == 200, sent.text

    async def second_step_passed(*_args: object) -> None:
        return None

    monkeypatch.setattr(payroll_access, "require_mfa", second_step_passed)
    decider = await _approver_in(db, accounts.id)

    async def approve() -> object:
        return await payroll.approve(
            db,
            decider,
            uuid.UUID(period_id),
            comments=None,
            token="any",
            workflow_instance_id=None,
        )

    return preparer, accounts.id, approve


async def _sent_attendance(
    db: AsyncSession,
) -> tuple[User, str, Callable[[], Awaitable[object]]]:
    department = await make_department(db)
    employee = await payroll_setup.employee_in(db, department)
    record = await payroll_setup.worked_shift(
        db,
        employee,
        department,
        day=date(2026, 9, 21),
        arrive="2026-09-21T08:00:00-04:00",
        depart="2026-09-21T16:00:00-04:00",
        approve=False,
    )
    instance_id = record.workflow_instance_id
    assert instance_id is not None
    decider = await _approver_in(db, department.id)

    async def approve() -> object:
        return await workflow.apply_workflow_action(
            session=db,
            current_user=decider,
            workflow_instance_id=instance_id,
            action_in=WorkflowActionRequest(
                action=WorkflowAction.APPROVE, rule_override_reason="Synthetic shift"
            ),
        )

    return employee, department.id, approve


@pytest.mark.parametrize("what", ["a pay period", "attendance"])
async def test_an_approval_and_the_deletion_of_the_sender_take_turns(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    what: str,
) -> None:
    """HR gets a notice of each final approval. The deletion starts when the name is read
    and nobody is told yet, and leaves the notice without it."""
    sender, department_id, approve = (
        await _sent_pay_period(db_async, async_client, monkeypatch)
        if what == "a pay period"
        else await _sent_attendance(db_async)
    )
    sender.first_name, sender.last_name = "Maria", "Joseph"
    await db_async.commit()
    sender_id = sender.id
    officer = await _officer(db_async, department_id)
    deletions: list[asyncio.Task[None]] = []
    notify = notification_service.notify

    async def start_then_tell(session: AsyncSession, **told: Any) -> int:
        if not deletions:
            deletions.append(await _start_deletion(sender_id))
        return await notify(session, **told)

    monkeypatch.setattr(notification_service, "notify", start_then_tell)
    await approve()
    await asyncio.wait_for(deletions[0], 20)

    [told] = await _told(officer.id)
    assert ABOUT_DELETED in told
    assert "Maria" not in told


async def test_a_pay_period_that_was_sent_again_meanwhile_is_not_decided(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The decision held the account of the sender it knew. Another one sent the period
    while it waited."""
    sender, _, approve = await _sent_pay_period(db_async, async_client, monkeypatch)
    another = await make_user(db_async)
    hold = grants.hold_accounts

    async def sent_again_meanwhile(session: AsyncSession, *ids: uuid.UUID) -> None:
        monkeypatch.setattr(grants, "hold_accounts", hold)
        async with async_session_factory() as other:
            await other.execute(
                update(PayPeriod)
                .where(PayPeriod.submitted_by_user_id == sender.id)
                .values(submitted_by_user_id=another.id)
            )
            await other.commit()
        await hold(session, *ids)

    monkeypatch.setattr(grants, "hold_accounts", sent_again_meanwhile)
    with pytest.raises(AppException) as refused:
        await approve()

    assert refused.value.status_code == 409
    assert "sent again" in refused.value.message
