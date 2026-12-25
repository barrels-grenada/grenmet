"""Open work does not stay with a deleted account, and no typed signature does."""

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.inspections.models import Inspection, Plan, Template, TemplateVersion
from src.opslog.models import (
    OpsLog,
    OpsLogCategory,
    OpsLogCategoryFollower,
    OpsLogEntry,
    OpsLogSummarySubscriber,
)
from src.organisations.models import MembershipRole
from src.stores.models import BudgetDeputy
from src.utils.datetime import utc_now
from src.workorders.models import WorkOrder
from tests.factories import make_department, make_user
from tests.organisations.support import make_org

NOW = utc_now()


@pytest.fixture
async def people(db_async: AsyncSession) -> tuple[uuid.UUID, uuid.UUID, str]:
    gone, stays = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Open work",
        members=((stays, MembershipRole.OWNER), (gone, MembershipRole.MEMBER)),
    )
    return gone.id, stays.id, org.id


async def _delete(db: AsyncSession, user_id: uuid.UUID) -> None:
    user = await db.get(User, user_id)
    assert user is not None
    await auth_service.delete_user(session=db, user=user)
    db.expire_all()


async def test_work_orders(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, org = people
    ids = {}
    for number, (status, who) in enumerate(
        (
            ("assigned", gone),
            ("done", gone),
            ("closed", gone),
            ("assigned", stays),
        )
    ):
        row = WorkOrder(
            organisation_id=org,
            number=f"WO-2026-{number:04}",
            title="Repair light",
            description="",
            place="Stand 7",
            priority="normal",
            category="Maintenance",
            status=status,
            assigned_to=who,
        )
        db_async.add(row)
        await db_async.flush()
        ids[status, who] = row.id
    await db_async.commit()

    await _delete(db_async, gone)

    left = {
        row.id: row.assigned_to for row in await db_async.scalars(select(WorkOrder))
    }
    assert left == {
        ids["assigned", gone]: None,
        ids["done", gone]: None,
        ids["closed", gone]: gone,
        ids["assigned", stays]: stays,
    }


async def test_inspections(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, org = people
    template = Template(organisation_id=org, name="Runway", created_by=stays)
    db_async.add(template)
    await db_async.flush()
    version = TemplateVersion(
        organisation_id=org, template_id=template.id, number=1, sections=[]
    )
    db_async.add(version)
    await db_async.flush()
    for who in (gone, stays):
        db_async.add(
            Plan(
                organisation_id=org,
                template_id=template.id,
                name=f"Plan {who}",
                assignee_user_id=who,
                frequency="daily",
                times=["06:00"],
                weekdays=[],
                grace_minutes=15,
                close_minutes=60,
            )
        )
        db_async.add(
            Inspection(
                organisation_id=org,
                client_key=str(who),
                template_id=template.id,
                template_version_id=version.id,
                status="finished",
                started_by=who,
                began_at=NOW,
                finished_by=who,
                finished_at=NOW,
                ended_at=NOW,
                signature_name="Test Person",
            )
        )
    await db_async.commit()

    await _delete(db_async, gone)

    plans = {
        row.name: row.assignee_user_id for row in await db_async.scalars(select(Plan))
    }
    assert plans == {f"Plan {gone}": None, f"Plan {stays}": stays}
    signed = {
        row.finished_by: row.signature_name
        for row in await db_async.scalars(select(Inspection))
    }
    assert signed == {gone: None, stays: "Test Person"}


async def test_operations_log_actions(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, org = people
    log = OpsLog(organisation_id=org, name="Tower")
    db_async.add(log)
    await db_async.flush()
    for text, who, closed in (
        ("open", gone, None),
        ("closed", gone, NOW),
        ("other", stays, None),
    ):
        db_async.add(
            OpsLogEntry(
                organisation_id=org,
                log_id=log.id,
                author_id=stays,
                text=text,
                occurred_at=NOW,
                follow_up_at=NOW,
                follow_up_by=stays,
                follow_up_closed_at=closed,
                follow_up_closed_by=stays if closed else None,
                follow_up_owner_id=who,
            )
        )
    await db_async.commit()

    await _delete(db_async, gone)

    owners = {
        row.text: row.follow_up_owner_id
        for row in await db_async.scalars(select(OpsLogEntry))
    }
    assert owners == {"open": None, "closed": gone, "other": stays}


async def test_operations_log_category_follows(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, org = people
    log = OpsLog(organisation_id=org, name="Tower")
    db_async.add(log)
    await db_async.flush()
    category = OpsLogCategory(
        organisation_id=org, log_id=log.id, name="Airside", depth=1
    )
    db_async.add(category)
    await db_async.flush()
    for who in (gone, stays):
        db_async.add(
            OpsLogCategoryFollower(
                category_id=category.id, user_id=who, organisation_id=org
            )
        )
    await db_async.commit()

    await _delete(db_async, gone)

    left = set(await db_async.scalars(select(OpsLogCategoryFollower.user_id)))
    assert left == {stays}


async def test_operations_log_summary_subscriptions(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, org = people
    log = OpsLog(organisation_id=org, name="Tower")
    db_async.add(log)
    await db_async.flush()
    for who in (gone, stays):
        db_async.add(
            OpsLogSummarySubscriber(log_id=log.id, user_id=who, organisation_id=org)
        )
    await db_async.commit()

    await _delete(db_async, gone)

    left = set(await db_async.scalars(select(OpsLogSummarySubscriber.user_id)))
    assert left == {stays}


async def test_budget_deputies(
    db_async: AsyncSession, people: tuple[uuid.UUID, uuid.UUID, str]
) -> None:
    gone, stays, _ = people
    department = await make_department(db_async)
    db_async.add(
        BudgetDeputy(
            organisation_id=department.organisation_id,
            user_id=gone,
            named_by_user_id=stays,
        )
    )
    await db_async.commit()

    await _delete(db_async, gone)

    assert list(await db_async.scalars(select(BudgetDeputy))) == []
