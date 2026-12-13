"""Roster form follow-ups (#3869): the caller's department-scoped actions, and
the notice to staff whose shifts change on a published roster."""

from datetime import date

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.config import settings
from src.hr.roster import service as roster_service
from src.hr.roster.models import RosterPeriodStatus, ShiftCatalog, ShiftCategory
from src.hr.roster.schemas import (
    RosterAssignmentBulkCreate,
    RosterAssignmentInput,
    RosterPeriodCreate,
)
from src.notifications.models import Notification
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

START = date(2027, 5, 3)
END = date(2027, 5, 30)


async def _holder(db: AsyncSession, department_id: str, *keys: str):
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return user


async def test_caller_actions_follow_the_keys_in_that_department(
    db_async: AsyncSession,
) -> None:
    here = await make_department(db_async, "ux_actions_here")
    there = await make_department(db_async, "ux_actions_there")
    viewer = await _holder(db_async, here.id, "roster.view")
    editor = await _holder(db_async, here.id, "roster.view", "roster.manage")
    publisher = await _holder(
        db_async,
        here.id,
        "roster.view",
        "roster.manage",
        "roster.period.publish",
    )
    closer = await _holder(
        db_async, here.id, "roster.view", "roster.manage", "roster.period.close"
    )
    elsewhere = await _holder(db_async, there.id, "roster.view", "roster.manage")

    async def actions(user, department_id):
        return await roster_service.caller_roster_actions(db_async, user, department_id)

    assert await actions(viewer, here.id) == []
    assert await actions(editor, here.id) == ["edit"]
    assert await actions(publisher, here.id) == ["edit", "publish"]
    assert await actions(closer, here.id) == ["edit", "close"]
    # roster.manage held for another department gives nothing here.
    assert await actions(elsewhere, here.id) == []
    assert await actions(elsewhere, there.id) == ["edit"]


async def _published_period(db: AsyncSession, department_id: str):
    if not await db.get(ShiftCatalog, "UXD"):
        for code in ("UXD", "UXE"):
            db.add(
                ShiftCatalog(
                    code=code,
                    label=code,
                    category=ShiftCategory.WORK,
                    start_time="08:00",
                    end_time="16:00",
                )
            )
        await db.commit()
    manager = await _holder(
        db,
        department_id,
        "roster.view",
        "roster.manage",
        "roster.period.publish",
    )
    period = await roster_service.create_roster_period(
        session=db,
        current_user=manager,
        period_in=RosterPeriodCreate(
            department_id=department_id, period_start=START, period_end=END
        ),
    )
    return manager, period


def _bulk(period, user, code: str, day: int = START.day):
    return RosterAssignmentBulkCreate(
        roster_period_id=period.id,
        assignments=[
            RosterAssignmentInput(
                user_id=user.id,
                assignment_date=date(START.year, START.month, day),
                shift_code=code,
            )
        ],
    )


async def _told(db: AsyncSession, user, event_key: str) -> list[Notification]:
    return list(
        await db.scalars(
            select(Notification).where(
                Notification.recipient_user_id == user.id,
                Notification.event_key == event_key,
            )
        )
    )


async def test_editing_a_published_roster_tells_only_the_changed_staff(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "ux_notify_changed")
    manager, period = await _published_period(db_async, department.id)
    moved = await make_user(db_async)
    same = await make_user(db_async)
    for person in (moved, same):
        await make_employee(db_async, user=person, department_id=department.id)
    for person in (moved, same):
        await roster_service.bulk_upsert_roster_assignments(
            session=db_async,
            current_user=manager,
            payload=_bulk(period, person, "UXD"),
        )
    await roster_service.publish_roster_period(
        session=db_async, current_user=manager, period_id=period.id
    )
    await db_async.refresh(period)
    assert period.status == RosterPeriodStatus.PUBLISHED

    await roster_service.bulk_upsert_roster_assignments(
        session=db_async,
        current_user=manager,
        payload=RosterAssignmentBulkCreate(
            roster_period_id=period.id,
            assignments=[
                RosterAssignmentInput(
                    user_id=moved.id, assignment_date=START, shift_code="UXE"
                ),
                RosterAssignmentInput(
                    user_id=same.id, assignment_date=START, shift_code="UXD"
                ),
            ],
            rule_override_reason="Cover for sickness",
        ),
    )

    [notice] = await _told(db_async, moved, "roster.changed")
    assert "roster" in notice.title.lower()
    assert await _told(db_async, same, "roster.changed") == []
    # The editor is not told about their own change.
    assert await _told(db_async, manager, "roster.changed") == []
    # First publish told both once; the edit did not repeat that event.
    assert len(await _told(db_async, moved, "roster.published")) == 1


async def test_two_saves_in_a_row_tell_a_person_once(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async, "ux_notify_twice")
    manager, period = await _published_period(db_async, department.id)
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=department.id)
    await roster_service.bulk_upsert_roster_assignments(
        session=db_async, current_user=manager, payload=_bulk(period, person, "UXD")
    )
    await roster_service.publish_roster_period(
        session=db_async, current_user=manager, period_id=period.id
    )
    for code in ("UXE", "UXD"):
        await roster_service.bulk_upsert_roster_assignments(
            session=db_async,
            current_user=manager,
            payload=_bulk(period, person, code).model_copy(
                update={"rule_override_reason": "Cover for sickness"}
            ),
        )
    assert len(await _told(db_async, person, "roster.changed")) == 1


async def test_publish_key_held_only_in_another_department_is_not_offered(
    db_async: AsyncSession,
) -> None:
    here = await make_department(db_async, "ux_split_here")
    there = await make_department(db_async, "ux_split_there")
    user = await make_user(db_async)
    await make_employee(db_async, user=user, department_id=here.id)
    manage, _ = await make_role_with_permission(db_async, "roster.manage")
    publish, _ = await make_role_with_permission(
        db_async, "roster.manage", "roster.period.publish"
    )
    await assign_role(
        db_async,
        user=user,
        role=manage,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=here.id,
    )
    await assign_role(
        db_async,
        user=user,
        role=publish,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=there.id,
    )
    assert await roster_service.caller_roster_actions(db_async, user, here.id) == [
        "edit"
    ]
    assert await roster_service.caller_roster_actions(db_async, user, there.id) == [
        "edit",
        "publish",
    ]


async def test_periods_route_returns_caller_actions(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    department = await make_department(db_async, "ux_route_actions")
    response = await async_client.get(
        f"{settings.API_V1_STR}/hr/rosters/periods",
        params={"department_id": department.id},
        headers=superuser_token_headers_async,
    )
    assert response.status_code == 200, response.text
    assert response.json()["caller_actions"] == ["edit", "publish", "close"]


async def test_editing_a_draft_roster_tells_nobody(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "ux_notify_draft")
    manager, period = await _published_period(db_async, department.id)
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=department.id)
    await roster_service.bulk_upsert_roster_assignments(
        session=db_async, current_user=manager, payload=_bulk(period, person, "UXD")
    )
    await roster_service.bulk_upsert_roster_assignments(
        session=db_async, current_user=manager, payload=_bulk(period, person, "UXE")
    )
    assert await _told(db_async, person, "roster.changed") == []
