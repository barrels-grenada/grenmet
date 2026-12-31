"""Stores notifications: recipients, dedupe, opt-outs and transactional behaviour."""

import asyncio
import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import Role, RoleAssignmentScope, User
from src.database import async_session_factory
from src.notifications.models import Notification, NotificationDelivery
from src.notifications.named_people import ABOUT_DELETED
from src.organisations import grants
from src.stores import notifications
from src.stores.models import Requisition, RequisitionStatus
from tests.factories import (
    assign_role,
    drop_name,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.stores.test_stores import (
    API,
    auth,
    keeper,
    staff,
    stocked_item,
    submitted,
)
from tests.utils.lock_waits import wait_until_blocked


async def approver_with_role(db: AsyncSession, department_id: str) -> User:
    """A department approver who holds the seeded ``stores-approver`` role by name."""
    await make_department(db, department_id)
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    role = await db.scalar(select(Role).where(Role.name == "stores-approver"))
    if role is None:
        role, _ = await make_role_with_permission(
            db,
            "stores.view",
            "stores.request",
            "stores.approve",
            role_name="stores-approver",
        )
    view_role, _ = await make_role_with_permission(db, "stores.view")
    await assign_role(db, user=user, role=view_role, scope=RoleAssignmentScope.ALL)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return user


async def told(db: AsyncSession, user: User, event_key: str) -> list[Notification]:
    return list(
        (
            await db.scalars(
                select(Notification).where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == event_key,
                )
            )
        ).all()
    )


async def test_events_are_registered() -> None:
    from src.notifications import events

    for key in (
        notifications.SUBMITTED,
        notifications.APPROVED,
        notifications.REJECTED,
        notifications.PARTIALLY_DELIVERED,
        notifications.DELIVERED,
    ):
        assert events.get(key).key == key
    assert events.get(notifications.SUBMITTED).default_roles == ("stores-approver",)


async def test_lifecycle_notifies_the_right_people_once(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    store = await keeper(db_async)
    item_id, location_id = await stocked_item(async_client, store)
    requester = await staff(db_async, "dept_n", "stores.view", "stores.request")
    approver = await approver_with_role(db_async, "dept_n")
    other_dept_approver = await approver_with_role(db_async, "dept_other")

    # A draft tells nobody.
    draft = await async_client.post(
        f"{API}/requisitions",
        headers=auth(requester),
        json={"lines": [{"item_id": item_id, "quantity": 5}]},
    )
    rid = draft.json()["id"]
    assert await told(db_async, approver, notifications.SUBMITTED) == []

    sub = await async_client.post(
        f"{API}/requisitions/{rid}/submit", headers=auth(requester)
    )
    assert sub.status_code == 200, sub.text
    waiting = await told(db_async, approver, notifications.SUBMITTED)
    assert len(waiting) == 1
    assert waiting[0].entity_id == rid
    assert "REQ-" in waiting[0].title
    assert await told(db_async, requester, notifications.SUBMITTED) == []
    assert await told(db_async, other_dept_approver, notifications.SUBMITTED) == []

    # Submitting again is refused and does not notify twice.
    again = await async_client.post(
        f"{API}/requisitions/{rid}/submit", headers=auth(requester)
    )
    assert again.status_code == 409
    assert len(await told(db_async, approver, notifications.SUBMITTED)) == 1

    approved = await async_client.post(
        f"{API}/requisitions/{rid}/approve",
        headers=auth(approver),
        json={"note": "private reason"},
    )
    assert approved.status_code == 200, approved.text
    approvals = await told(db_async, requester, notifications.APPROVED)
    assert len(approvals) == 1
    assert "private reason" not in approvals[0].title + approvals[0].body
    assert await told(db_async, approver, notifications.APPROVED) == []

    line = approved.json()["lines"][0]

    async def deliver(quantity: int) -> httpx.Response:
        return await async_client.post(
            f"{API}/requisitions/{rid}/deliver",
            headers=auth(store),
            json={
                "location_id": location_id,
                "lines": [{"line_id": line["id"], "quantity": quantity}],
            },
        )

    assert (await deliver(2)).status_code == 200
    assert len(await told(db_async, requester, notifications.PARTIALLY_DELIVERED)) == 1
    assert (await deliver(3)).status_code == 200
    assert len(await told(db_async, requester, notifications.DELIVERED)) == 1
    assert len(await told(db_async, requester, notifications.PARTIALLY_DELIVERED)) == 1


async def test_direct_submit_and_rejection_notify(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    store = await keeper(db_async)
    item_id, _ = await stocked_item(async_client, store)
    requester = await staff(db_async, "dept_r", "stores.view", "stores.request")
    approver = await approver_with_role(db_async, "dept_r")

    created = await submitted(async_client, requester, item_id, 1)
    assert len(await told(db_async, approver, notifications.SUBMITTED)) == 1

    rejected = await async_client.post(
        f"{API}/requisitions/{created['id']}/reject",
        headers=auth(approver),
        json={"note": "Over budget"},
    )
    assert rejected.status_code == 200, rejected.text
    notices = await told(db_async, requester, notifications.REJECTED)
    assert len(notices) == 1
    assert "Over budget" not in notices[0].title + notices[0].body


async def test_delivered_email_respects_opt_out_but_approval_waiting_does_not(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    from src.notifications.models import NotificationPreference

    store = await keeper(db_async)
    item_id, location_id = await stocked_item(async_client, store)
    requester = await staff(db_async, "dept_o", "stores.view", "stores.request")
    approver = await approver_with_role(db_async, "dept_o")
    db_async.add_all(
        [
            NotificationPreference(
                user_id=requester.id,
                event_key=notifications.DELIVERED,
                email_enabled=False,
            ),
            NotificationPreference(
                user_id=approver.id,
                event_key=notifications.SUBMITTED,
                email_enabled=False,
            ),
        ]
    )
    await db_async.commit()

    created = await submitted(async_client, requester, item_id, 1)
    approved = await async_client.post(
        f"{API}/requisitions/{created['id']}/approve",
        headers=auth(approver),
        json={},
    )
    line = approved.json()["lines"][0]
    done = await async_client.post(
        f"{API}/requisitions/{created['id']}/deliver",
        headers=auth(store),
        json={
            "location_id": location_id,
            "lines": [{"line_id": line["id"], "quantity": 1}],
        },
    )
    assert done.status_code == 200, done.text

    async def deliveries(user: User, event_key: str) -> int:
        return (
            await db_async.scalar(
                select(func.count())
                .select_from(NotificationDelivery)
                .join(
                    Notification,
                    Notification.id == NotificationDelivery.notification_id,
                )
                .where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == event_key,
                )
            )
            or 0
        )

    # The in-app notification still arrives; only the email is muted.
    assert len(await told(db_async, requester, notifications.DELIVERED)) == 1
    assert await deliveries(requester, notifications.DELIVERED) == 0
    # Approval-waiting emails cannot be muted.
    assert await deliveries(approver, notifications.SUBMITTED) == 1


async def test_unknown_requisition_does_not_notify(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    requester = await staff(db_async, "dept_u", "stores.view", "stores.request")
    missing = await async_client.post(
        f"{API}/requisitions/{uuid.uuid4()}/submit", headers=auth(requester)
    )
    assert missing.status_code == 404


async def test_a_notice_reads_the_name_of_whoever_asked_as_it_is_now(
    db_async: AsyncSession,
) -> None:
    """The requester was loaded with the requisition, and the account is deleted before the
    approvers are told."""
    approver = await approver_with_role(db_async, "dept_late")
    requester = await make_user(db_async)
    requester.first_name, requester.last_name = "Maria", "Joseph"
    requisition = Requisition(
        organisation_id="gaa",
        requester_user_id=requester.id,
        department_id="dept_late",
        status=RequisitionStatus.SUBMITTED,
    )
    db_async.add(requisition)
    await db_async.commit()
    async with async_session_factory() as other:
        gone = await other.get_one(User, requester.id)
        await auth_service.delete_user(session=other, user=gone)
    assert requester.full_name == "Maria Joseph"

    await notifications.submitted(db_async, requisition, "REQ-1")
    await db_async.commit()

    [told_now] = await told(db_async, approver, notifications.SUBMITTED)
    assert "REQ-1" in told_now.title
    assert "Maria" not in told_now.title + told_now.body


@pytest.mark.parametrize("step", ["submitted", "decided"])
async def test_a_requisition_and_the_deletion_of_whoever_asked_take_turns(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
) -> None:
    """The requisition is written and nobody is told yet when the deletion starts. Both go
    through, and nobody keeps a notice with the name."""
    store = await keeper(db_async)
    item_id, _ = await stocked_item(async_client, store)
    requester = await staff(db_async, "dept_turns", "stores.view", "stores.request")
    requester.first_name, requester.last_name = "Maria", "Joseph"
    await db_async.commit()
    approver = await approver_with_role(db_async, "dept_turns")
    deletions: list[asyncio.Task[None]] = []

    async def delete() -> None:
        async with async_session_factory() as other:
            gone = await other.get_one(User, requester.id)
            await auth_service.delete_user(session=other, user=gone)

    tell = getattr(notifications, step)

    async def the_deletion_starts(
        session: AsyncSession, *args: Any, **told: Any
    ) -> int:
        await session.flush()
        deletions.append(asyncio.create_task(delete()))
        await wait_until_blocked()
        return await tell(session, *args, **told)

    monkeypatch.setattr(notifications, step, the_deletion_starts)
    filed = await async_client.post(
        f"{API}/requisitions",
        headers=auth(requester),
        json={"lines": [{"item_id": item_id, "quantity": 1}], "submit": True},
    )
    assert filed.status_code == 201, filed.text
    if step == "decided":
        approved = await async_client.post(
            f"{API}/requisitions/{filed.json()['id']}/approve",
            headers=auth(approver),
            json={},
        )
        assert approved.status_code == 200, approved.text
    await asyncio.wait_for(deletions[0], 20)

    texts = await db_async.execute(select(Notification.title, Notification.body))
    left = str(texts.all())
    assert "Maria" not in left
    assert ABOUT_DELETED in left


@pytest.mark.parametrize("change", ["file", "edit", "send", "cancel"])
async def test_a_change_of_a_requisition_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    """The requester was let in, and the account is deleted before the change is saved."""
    store = await keeper(db_async)
    item_id, _ = await stocked_item(async_client, store)
    requester = await staff(db_async, "dept_gone", "stores.view", "stores.request")
    requester_id = requester.id
    lines = [{"item_id": item_id, "quantity": 1}]
    draft = await async_client.post(
        f"{API}/requisitions", headers=auth(requester), json={"lines": lines}
    )
    assert draft.status_code == 201, draft.text
    url = f"{API}/requisitions/{draft.json()['id']}"
    hold = grants.hold_accounts

    async def deleted_meanwhile(session: AsyncSession, *user_ids: uuid.UUID) -> None:
        monkeypatch.setattr(grants, "hold_accounts", hold)
        async with async_session_factory() as other:
            gone = await other.get_one(User, requester_id)
            await auth_service.delete_user(session=other, user=gone)
        await hold(session, *user_ids)

    monkeypatch.setattr(grants, "hold_accounts", deleted_meanwhile)
    if change == "file":
        late = await async_client.post(
            f"{API}/requisitions", headers=auth(requester), json={"lines": lines}
        )
    elif change == "edit":
        late = await async_client.patch(
            url, headers=auth(requester), json={"lines": lines, "purpose": "Too late"}
        )
    else:
        step = "submit" if change == "send" else "cancel"
        late = await async_client.post(f"{url}/{step}", headers=auth(requester))

    assert late.status_code == 409, late.text
    assert late.json()["detail"] == "This account has been deleted"
    saved = await db_async.get_one(
        Requisition, uuid.UUID(draft.json()["id"]), populate_existing=True
    )
    assert (saved.status, saved.purpose) == (RequisitionStatus.DRAFT, None)
    count = await db_async.scalar(select(func.count()).select_from(Requisition))
    assert count == 1


@pytest.mark.parametrize("signed_up_with", ["nothing", "the address"])
async def test_a_requester_without_a_name_is_not_named_by_the_address(
    db_async: AsyncSession, signed_up_with: str
) -> None:
    """A sign-up without a name can leave the start of the address as the first name."""
    approver = await approver_with_role(db_async, "dept_unnamed")
    requester = await make_user(db_async)
    start = await drop_name(db_async, requester)
    if signed_up_with == "nothing":
        requester.first_name = ""
    requisition = Requisition(
        organisation_id="gaa",
        requester_user_id=requester.id,
        department_id="dept_unnamed",
        status=RequisitionStatus.SUBMITTED,
    )
    db_async.add(requisition)
    await db_async.commit()

    await notifications.submitted(db_async, requisition, "REQ-2")
    await db_async.commit()

    [notice] = await told(db_async, approver, notifications.SUBMITTED)
    assert notice.body.startswith("A staff member (")
    assert start not in notice.title + notice.body
