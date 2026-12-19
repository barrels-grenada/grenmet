"""#2362: preferences list only the notifications a person can receive.

Each event names who can receive it (``EventDef.receivers``, the rule its sender
uses); ``GET /notifications/preferences`` lists only those events and ``PUT``
refuses the others as unknown.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.exceptions import AppException
from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.models import NotificationPreference
from src.notifications.schemas import NotificationPreferenceUpdate
from src.organisations.models import Membership, MembershipRole, MembershipStatus
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

PREFERENCES = "/api/v1/notifications/preferences"
TICKET_ISSUED = "events.ticket_issued"
LISTING_PUBLISHED = "events.listing_published"
ORGANISER_APPROVED = "events.organiser_approved"
WORKFLOW_APPROVED = "workflow.approved"
STORES_APPROVED = "stores.requisition_approved"
INCIDENT_OPENED = "incidents.opened"
GMS_WARNING = "gms.warning_changed"
NHC_PULL_FAILED = "nhc.pull_failed"


async def _listed(db: AsyncSession, user: User) -> set[str]:
    return {
        p.event_key
        for p in await notification_service.list_preferences(session=db, user=user)
    }


def _staff_keys(keys: set[str]) -> set[str]:
    prefixes = ("workflow.", "stores.", "gms.", "incidents.", "cases.", "nhc.")
    return {key for key in keys if key.startswith(prefixes)}


def test_every_registered_event_names_who_can_receive_it() -> None:
    catalogue = events.all_events()
    assert {TICKET_ISSUED, WORKFLOW_APPROVED, GMS_WARNING} <= {e.key for e in catalogue}
    for event in catalogue:
        assert event.receivers != events.Audience(), event.key


async def test_member_of_the_public_sees_only_public_notifications(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)

    listed = await _listed(db_async, person)

    assert {TICKET_ISSUED, LISTING_PUBLISHED} <= listed
    assert _staff_keys(listed) == set()
    assert ORGANISER_APPROVED not in listed
    assert all(events.get(key).receivers.everyone for key in listed)


async def test_employee_sees_hr_notifications_but_not_gms_ones(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    department = await make_department(db_async, "dept_pref_audience")
    await make_employee(db_async, user=person, department_id=department.id)

    listed = await _listed(db_async, person)

    assert {WORKFLOW_APPROVED, STORES_APPROVED, TICKET_ISSUED} <= listed
    assert GMS_WARNING not in listed
    assert INCIDENT_OPENED not in listed


async def test_gms_staff_see_gms_notifications(db_async: AsyncSession) -> None:
    person = await make_user(db_async)
    department = await make_department(db_async, "gms")
    await make_employee(db_async, user=person, department_id=department.id)

    listed = await _listed(db_async, person)

    assert {GMS_WARNING, NHC_PULL_FAILED, WORKFLOW_APPROVED} <= listed


async def test_a_role_carrying_a_sender_permission_is_enough(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "eregister.observe")
    await assign_role(db_async, user=person, role=role, scope=RoleAssignmentScope.ALL)

    listed = await _listed(db_async, person)

    assert GMS_WARNING in listed
    assert WORKFLOW_APPROVED not in listed


async def test_ended_employment_stops_staff_notifications(
    db_async: AsyncSession,
) -> None:
    from src.hr.models import EmploymentStatus

    person = await make_user(db_async)
    department = await make_department(db_async, "dept_pref_ended")
    record = await make_employee(db_async, user=person, department_id=department.id)
    record.status = EmploymentStatus.TERMINATED
    await db_async.commit()

    assert WORKFLOW_APPROVED not in await _listed(db_async, person)


async def test_organisation_member_sees_organisation_notifications(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    db_async.add(
        Membership(
            id=uuid.uuid4().hex,
            organisation_id="gaa",
            user_id=person.id,
            role=MembershipRole.MEMBER.value,
            status=MembershipStatus.ACTIVE.value,
        )
    )
    await db_async.commit()

    listed = await _listed(db_async, person)

    assert {INCIDENT_OPENED, ORGANISER_APPROVED} <= listed
    assert WORKFLOW_APPROVED not in listed


async def test_superuser_sees_every_notification(db_async: AsyncSession) -> None:
    admin = await make_user(db_async, superuser=True)

    assert await _listed(db_async, admin) == {e.key for e in events.all_events()}


async def test_saving_a_notification_outside_the_audience_is_refused(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    person_id = person.id

    with pytest.raises(AppException) as refused:
        await notification_service.update_preferences(
            session=db_async,
            user=person,
            payload=[
                NotificationPreferenceUpdate(
                    event_key=WORKFLOW_APPROVED, email_enabled=False
                )
            ],
        )
    assert refused.value.status_code == 400
    await db_async.rollback()
    stored = await db_async.scalar(
        select(NotificationPreference).where(
            NotificationPreference.user_id == person_id,
            NotificationPreference.event_key == WORKFLOW_APPROVED,
        )
    )
    assert stored is None
    await db_async.refresh(person)

    saved = await notification_service.update_preferences(
        session=db_async,
        user=person,
        payload=[
            NotificationPreferenceUpdate(
                event_key=LISTING_PUBLISHED, email_enabled=False
            )
        ],
    )
    listing = next(p for p in saved if p.event_key == LISTING_PUBLISHED)
    assert listing.email_enabled is False
    assert _staff_keys({p.event_key for p in saved}) == set()


@pytest.mark.usefixtures("db_async")
async def test_the_route_lists_only_receivable_notifications(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    listed = await async_client.get(
        PREFERENCES, headers=normal_user_token_headers_async
    )
    assert listed.status_code == 200, listed.text
    assert LISTING_PUBLISHED in {p["event_key"] for p in listed.json()}


# ── Receivers cover the senders' recipient queries (review of #2380) ─────────


async def _can_receive(db: AsyncSession, user: User, key: str) -> bool:
    return key in {
        e.key
        for e in await notification_service.receivable_events(session=db, user=user)
    }


async def _every_recipient_can_see_it(db: AsyncSession) -> int:
    """Each queued notification's recipient lists that notification's event."""
    from src.notifications.models import Notification

    rows = (await db.execute(select(Notification))).scalars().all()
    for row in rows:
        recipient = await db.get(User, row.recipient_user_id)
        assert recipient is not None
        assert await _can_receive(db, recipient, row.event_key), (
            row.event_key,
            recipient.id,
        )
    return len(rows)


async def test_role_only_approver_and_hr_admin_see_and_mute_hr_events(
    db_async: AsyncSession,
) -> None:
    """``pending_approvers`` and ``hr-admin`` reach people with no employment."""
    from src.auth.models import RoleAssignmentScope
    from src.hr.workflow.models import WorkflowAction
    from src.hr.workflow.schemas import WorkflowActionRequest
    from src.hr.workflow.service import apply_workflow_action
    from tests.notifications.test_notifications import _leave_setup, _submit_leave

    dept, requester, approver, hr_admin = await _leave_setup(
        db_async, "dept_pref_role_only"
    )
    # A second approver who holds the step role organisation-wide and has no
    # employment record at all.
    from src.auth.models import Role
    from src.hr.workflow.models import WorkflowStepTemplate, WorkflowTemplate

    role_id = await db_async.scalar(
        select(WorkflowStepTemplate.required_role_id)
        .join(
            WorkflowTemplate,
            WorkflowTemplate.id == WorkflowStepTemplate.workflow_template_id,
        )
        .where(WorkflowTemplate.department_id == dept.id)
    )
    step_role = await db_async.get(Role, role_id)
    outsider = await make_user(db_async)
    await assign_role(
        db_async, user=outsider, role=step_role, scope=RoleAssignmentScope.ALL
    )

    leave = await _submit_leave(db_async, requester, dept.id)
    from src.notifications.models import Notification

    awaiting = set(
        (
            await db_async.scalars(
                select(Notification.recipient_user_id).where(
                    Notification.event_key == "workflow.step_awaiting"
                )
            )
        ).all()
    )
    assert outsider.id in awaiting
    await apply_workflow_action(
        session=db_async,
        current_user=approver,
        workflow_instance_id=leave.workflow_instance_id,
        action_in=WorkflowActionRequest(action=WorkflowAction.APPROVE),
    )
    assert await _every_recipient_can_see_it(db_async) >= 3

    assert {"workflow.step_awaiting", "workflow.step_overdue"} <= await _listed(
        db_async, outsider
    )
    assert "workflow.final_approved_hr" in await _listed(db_async, hr_admin)
    saved = await notification_service.update_preferences(
        session=db_async,
        user=outsider,
        payload=[
            NotificationPreferenceUpdate(
                event_key="workflow.step_awaiting", bell_enabled=False
            )
        ],
    )
    awaiting_pref = next(p for p in saved if p.event_key == "workflow.step_awaiting")
    assert awaiting_pref.bell_enabled is False


async def test_default_role_holders_without_employment_see_the_event(
    db_async: AsyncSession,
) -> None:
    """``users_with_roles`` reaches holders of an event's roles (``hr-admin``,
    ``stores-approver``, ...) whatever their employment, so they see it."""
    from src.auth.models import Role, RoleAssignmentScope
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    with_roles = [e for e in events.all_events() if e.default_roles]
    assert {"workflow.final_approved_hr", "stores.requisition_submitted"} <= {
        e.key for e in with_roles
    }
    for event in with_roles:
        holder = await make_user(db_async)
        for name in event.default_roles:
            role = await db_async.scalar(select(Role).where(Role.name == name))
            assert role is not None, name
            await assign_role(
                db_async, user=holder, role=role, scope=RoleAssignmentScope.ALL
            )
        reached = await notification_service.users_with_roles(
            db_async, event.default_roles, organisation_id="gaa"
        )
        assert holder.id in reached, event.key
        assert await _can_receive(db_async, holder, event.key), event.key


async def test_organisation_chosen_roles_make_the_event_visible(
    db_async: AsyncSession,
) -> None:
    from src.auth.models import RoleAssignmentScope
    from src.notifications.models import NotificationSetting

    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "calendar.view")
    await assign_role(db_async, user=person, role=role, scope=RoleAssignmentScope.ALL)
    assert not await _can_receive(db_async, person, STORES_APPROVED)
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=STORES_APPROVED,
            recipient_roles=[role.name],
        )
    )
    await db_async.commit()

    assert await _can_receive(db_async, person, STORES_APPROVED)


async def test_an_existing_choice_stays_listed(db_async: AsyncSession) -> None:
    """A person whose employment ended keeps seeing (and can undo) a muted row."""
    from src.hr.models import EmploymentStatus

    person = await make_user(db_async)
    department = await make_department(db_async, "dept_pref_kept_row")
    record = await make_employee(db_async, user=person, department_id=department.id)
    await notification_service.update_preferences(
        session=db_async,
        user=person,
        payload=[
            NotificationPreferenceUpdate(
                event_key=WORKFLOW_APPROVED, email_enabled=False
            )
        ],
    )
    record.status = EmploymentStatus.TERMINATED
    await db_async.commit()

    listed = await _listed(db_async, person)
    assert WORKFLOW_APPROVED in listed
    assert "workflow.rejected" not in listed
    saved = await notification_service.update_preferences(
        session=db_async,
        user=person,
        payload=[
            NotificationPreferenceUpdate(
                event_key=WORKFLOW_APPROVED, email_enabled=True
            )
        ],
    )
    assert next(p for p in saved if p.event_key == WORKFLOW_APPROVED).email_enabled


async def test_roles_chosen_by_another_organisation_do_not_show_the_event(
    db_async: AsyncSession,
) -> None:
    """A same-named role held in organisation A does not see what B configured (#2382)."""
    from src.auth.models import RoleAssignmentScope
    from src.hr.models import Organisation
    from src.notifications.models import NotificationSetting

    db_async.add(
        Organisation(id="org_pref_other", code="PREFO", name="Other organisation")
    )
    await db_async.commit()
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "calendar.view")
    await assign_role(db_async, user=person, role=role, scope=RoleAssignmentScope.ALL)
    db_async.add(
        NotificationSetting(
            organisation_id="org_pref_other",
            event_key=STORES_APPROVED,
            recipient_roles=[role.name],
        )
    )
    await db_async.commit()

    assert not await _can_receive(db_async, person, STORES_APPROVED)

    await assign_role(
        db_async,
        user=person,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="org_pref_other",
    )
    assert await _can_receive(db_async, person, STORES_APPROVED)


async def test_gms_staff_past_their_end_date_are_not_senders_targets(
    db_async: AsyncSession,
) -> None:
    """The sender query uses the same live-employment rule as the audience (#2382)."""
    from datetime import timedelta

    from src.notifications import gms
    from src.utils.timezones import local_today

    person = await make_user(db_async)
    await make_department(db_async, "gms")
    record = await make_employee(db_async, user=person, department_id="gms")
    assert person.id in await gms.gms_staff(db_async)

    record.end_date = local_today() - timedelta(days=1)
    await db_async.commit()

    assert person.id not in await gms.gms_staff(db_async)
    assert GMS_WARNING not in await _listed(db_async, person)
