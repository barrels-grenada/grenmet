"""Replies about staff carry what the reader's task needs, nothing from other records."""

import uuid
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.baseline.console_guard import TRUSTED
from src.config import settings
from src.database import async_session_factory
from src.hr.models import EmploymentRecord, UserAddress, UserProfile
from src.hr.roster.models import RosterRevision, ShiftCatalog, ShiftCategory
from src.hr.roster.schemas import (
    RosterAssignmentBulkCreate,
    RosterAssignmentInput,
    RosterPeriodCreate,
)
from src.hr.roster.service import (
    bulk_upsert_roster_assignments,
    create_roster_period,
    publish_roster_period,
)
from src.hr.schemas import EmploymentRecordPublic, EmploymentUpdate
from src.hr.service import update_employment_for_user
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.utils.user import user_authentication_headers_async

HR = f"{settings.API_V1_STR}/hr"
REASON = "Cover while a colleague is away"


async def _headers(client: httpx.AsyncClient, user: User) -> dict[str, str]:
    return await user_authentication_headers_async(
        client=client, email=user.email, password="password123"
    )


async def _colleague(db: AsyncSession, department_id: str, *keys: str) -> User:
    """An employee of the department holding ``keys`` over it."""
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


@pytest.mark.parametrize(
    "body",
    [{}, {"employment": {}}, {"employment": {"position": "Senior Officer"}}],
    ids=["nothing sent", "empty change", "a change"],
)
async def test_an_employment_change_answers_with_the_employment_record(
    db_async: AsyncSession, async_client: httpx.AsyncClient, body: dict[str, Any]
) -> None:
    department = await make_department(db_async)
    manager = await _colleague(db_async, department.id, "hr.employment.manage")
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=department.id)
    db_async.add_all(
        [
            UserProfile(
                user_id=person.id,
                date_of_birth=date(1981, 3, 4),
                emergency_contact_name="Kin Example",
                emergency_contact_phone="+14735550123",
            ),
            UserAddress(user_id=person.id, line_1="12 Example Lane"),
        ]
    )
    await db_async.commit()
    headers = await _headers(async_client, manager)

    changed = await async_client.patch(
        f"{HR}/employment/{person.id}", headers=headers, json=body
    )

    assert changed.status_code == 200, changed.text
    assert set(changed.json()) == set(EmploymentRecordPublic.model_fields)
    read = await async_client.get(f"{HR}/employment/{person.id}", headers=headers)
    assert changed.json() == read.json()
    expected = body.get("employment", {}).get("position", "Officer")
    assert changed.json()["position"] == expected


async def test_an_employment_change_answers_with_what_it_saved(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Someone else moves the person right after this change is saved: the answer
    stays with the department this manager may read."""
    first, second = await make_department(db_async), await make_department(db_async)
    first_id, second_id = first.id, second.id
    manager = await _colleague(db_async, first_id, "hr.employment.manage")
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id=first_id)
    person_id = person.id
    save = db_async.commit

    async def save_then_someone_moves_the_person() -> None:
        await save()
        async with async_session_factory() as other:
            await other.execute(
                update(EmploymentRecord)
                .where(EmploymentRecord.user_id == person_id)
                .values(department_id=second_id, position="Moved")
            )
            await other.commit()

    monkeypatch.setattr(db_async, "commit", save_then_someone_moves_the_person)

    answer = await update_employment_for_user(
        session=db_async,
        current_user=manager,
        target_user_id=person_id,
        employment_update=EmploymentUpdate(position="Senior Officer"),
        console_guard=TRUSTED,
    )

    assert (answer.department_id, answer.position) == (first_id, "Senior Officer")


async def test_roster_history_leaves_the_override_reason_to_the_override_log(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    department = await make_department(db_async)
    manager = await _colleague(
        db_async,
        department.id,
        "roster.view",
        "roster.manage",
        "roster.period.publish",
    )
    reader = await _colleague(db_async, department.id, "roster.view")
    if await db_async.get(ShiftCatalog, "D") is None:
        db_async.add(
            ShiftCatalog(
                code="D",
                label="Day",
                category=ShiftCategory.WORK,
                start_time="08:00",
                end_time="16:00",
            )
        )
        await db_async.commit()
    start = local_today() + timedelta(days=60)
    period = await create_roster_period(
        session=db_async,
        current_user=manager,
        period_in=RosterPeriodCreate(
            department_id=department.id,
            period_start=start,
            period_end=start + timedelta(days=9),
        ),
    )
    await bulk_upsert_roster_assignments(
        session=db_async,
        current_user=manager,
        payload=RosterAssignmentBulkCreate(
            roster_period_id=period.id,
            assignments=[
                RosterAssignmentInput(
                    user_id=reader.id,
                    assignment_date=start + timedelta(days=day),
                    shift_code="D",
                )
                for day in range(9)
            ],
        ),
    )
    period_id: uuid.UUID = period.id
    await publish_roster_period(
        session=db_async,
        current_user=manager,
        period_id=period_id,
        rule_override_reason=REASON,
    )
    # The record itself keeps the reason, as every earlier snapshot does.
    kept = await db_async.scalars(
        select(RosterRevision).where(RosterRevision.roster_period_id == period_id)
    )
    assert REASON in [row.snapshot.get("rule_override_reason") for row in kept]

    for person in (reader, manager):
        history = await async_client.get(
            f"{HR}/rosters/periods/{period_id}/revisions",
            headers=await _headers(async_client, person),
        )
        assert history.status_code == 200, history.text
        published = history.json()["data"][-1]
        assert published["action"] == "PUBLISHED"
        assert published["snapshot"]["rule_warnings"]
        assert published["snapshot"]["assignments"]
        assert "rule_override_reason" not in published["snapshot"]
        assert REASON not in history.text

    log = f"{HR}/rosters/departments/{department.id}/rule-overrides"
    refused = await async_client.get(log, headers=await _headers(async_client, reader))
    assert refused.status_code == 403
    allowed = await async_client.get(log, headers=await _headers(async_client, manager))
    assert allowed.status_code == 200, allowed.text
    assert [row["reason"] for row in allowed.json()["data"]] == [REASON]
