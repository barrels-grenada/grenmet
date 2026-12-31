"""Overdue corrective action reminders (#2227): daily, once per action, org-scoped."""

import uuid
from datetime import date, timedelta
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps
from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.cases import overdue
from src.cases.case_links import case_link
from src.cases.models import Case, CaseAction, CaseActionStatus, CaseStatus
from src.notifications.models import Notification
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    OrganisationApp,
    OrganisationStatus,
    PlatformOrganisation,
    new_grant_id,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

API = "/api/v1/cases/org/safety"
TODAY = date(2026, 12, 17)
OWNER_EVENT = "cases.action_overdue"
APPROVER_EVENT = "cases.action_overdue_approvers"


class World:
    def __init__(self, org_id: str, owner: User, manager: User) -> None:
        self.org_id = org_id
        self.owner = owner
        self.manager = manager


async def _world(db: AsyncSession) -> World:
    owner, manager = await make_user(db), await make_user(db)
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.MEMBER), (manager, MembershipRole.MEMBER)),
        apps=("safety",),
    )
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org.id, Membership.user_id == manager.id
        )
    )
    assert membership is not None
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=membership.id,
            organisation_id=org.id,
            role_key="safety-manager",
            granted_at=utc_now(),
        )
    )
    await db.commit()
    return World(org.id, owner, manager)


async def _action(
    db: AsyncSession,
    world: World,
    *,
    days_overdue: int = 1,
    status: str = CaseActionStatus.OPEN.value,
    case_status: str = CaseStatus.ACTIONS.value,
) -> CaseAction:
    case = Case(
        organisation_id=world.org_id,
        programme="safety",
        reference=f"SAF-{uuid.uuid4().hex[:8]}",
        title="Loose pavement",
        status=case_status,
        reported_by=world.owner.id,
        closed_at=utc_now() if case_status == CaseStatus.CLOSED.value else None,
    )
    db.add(case)
    await db.flush()
    stamp = utc_now() if status == CaseActionStatus.VERIFIED.value else None
    action = CaseAction(
        case_id=case.id,
        organisation_id=world.org_id,
        programme="safety",
        title="Repair pavement",
        owner_user_id=world.owner.id,
        due_date=TODAY - timedelta(days=days_overdue),
        status=status,
        verified_by=world.manager.id if stamp else None,
        verified_at=stamp,
        created_by=world.manager.id,
    )
    db.add(action)
    await db.commit()
    return action


async def _told(
    db: AsyncSession, event_key: str, user: User | uuid.UUID | None = None
) -> int:
    query = (
        select(func.count())
        .select_from(Notification)
        .where(Notification.event_key == event_key)
    )
    if user is not None:
        query = query.where(Notification.recipient_user_id == getattr(user, "id", user))
    return int(await db.scalar(query) or 0)


async def test_overdue_open_action_is_reminded_once_a_day(
    db_async: AsyncSession,
) -> None:
    world = await _world(db_async)
    action = await _action(db_async, world)

    first = await overdue.remind_overdue_actions(db_async, today=TODAY)
    again = await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert first.notified == 1
    assert again.notified == 0
    assert await _told(db_async, OWNER_EVENT, world.owner) == 1
    # Inside the grace period the approvers are not told.
    assert await _told(db_async, APPROVER_EVENT) == 0

    await overdue.remind_overdue_actions(db_async, today=TODAY + timedelta(days=1))
    assert await _told(db_async, OWNER_EVENT, world.owner) == 2
    row = await db_async.scalar(
        select(Notification).where(Notification.entity_id == action.id)
    )
    assert row is not None
    assert row.organisation_id == world.org_id


@pytest.mark.parametrize(
    ("environment", "url", "has_link"),
    [
        ("local", "http://localhost:3044", True),
        ("staging", "https://ops.test", True),
        ("staging", "http://localhost:3044", False),
        ("staging", "", False),
    ],
)
async def test_a_reminder_leads_to_the_case_in_the_operations_app(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    url: str,
    has_link: bool,
) -> None:
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(apps, "get_app", lambda _key: SimpleNamespace(url=url))
    world = await _world(db_async)
    action = await _action(db_async, world, days_overdue=overdue.APPROVER_GRACE_DAYS)
    await overdue.remind_overdue_actions(db_async, today=TODAY)
    org = await db_async.get(PlatformOrganisation, world.org_id)
    assert org is not None
    links = await db_async.scalars(
        select(Notification.link_path).where(Notification.entity_id == action.id)
    )
    page = f"{url}/{org.slug}/safety/safety/{action.case_id}" if has_link else None
    assert links.all() == [page, page]


async def test_a_programme_without_pages_has_no_link() -> None:
    assert (
        case_link("https://ops.test/airport/safety", "aviation_security", "c") is None
    )


async def test_approvers_are_told_after_the_grace_period(
    db_async: AsyncSession,
) -> None:
    world = await _world(db_async)
    await _action(db_async, world, days_overdue=overdue.APPROVER_GRACE_DAYS)

    await overdue.remind_overdue_actions(db_async, today=TODAY)
    await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert await _told(db_async, OWNER_EVENT, world.owner) == 1
    assert await _told(db_async, APPROVER_EVENT, world.manager) == 1
    assert await _told(db_async, APPROVER_EVENT, world.owner) == 0


async def test_not_due_done_verified_closed_and_suspended_are_skipped(
    db_async: AsyncSession,
) -> None:
    world = await _world(db_async)
    await _action(db_async, world, days_overdue=0)
    await _action(db_async, world, status=CaseActionStatus.DONE.value)
    await _action(db_async, world, status=CaseActionStatus.VERIFIED.value)
    await _action(db_async, world, case_status=CaseStatus.CLOSED.value)
    assert (await overdue.remind_overdue_actions(db_async, today=TODAY)).notified == 0

    suspended = await _world(db_async)
    await _action(db_async, suspended)
    org = await db_async.get(PlatformOrganisation, suspended.org_id)
    assert org is not None
    org.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    assert (await overdue.remind_overdue_actions(db_async, today=TODAY)).notified == 0
    assert await _told(db_async, OWNER_EVENT) == 0


async def test_one_organisation_failing_does_not_stop_the_others(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    bad, good = await _world(db_async), await _world(db_async)
    bad_owner, good_owner = bad.owner.id, good.owner.id
    bad_org = bad.org_id
    await _action(db_async, bad)
    await _action(db_async, good)
    real = overdue._sweep_organisation

    async def flaky(session: AsyncSession, organisation_id: str, today: date) -> int:
        if organisation_id == bad_org:
            msg = "boom"
            raise RuntimeError(msg)
        return await real(session, organisation_id, today)

    monkeypatch.setattr(overdue, "_sweep_organisation", flaky)
    result = await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert result.failed_organisations == 1
    assert result.notified == 1
    assert await _told(db_async, OWNER_EVENT, good_owner) == 1
    assert await _told(db_async, OWNER_EVENT, bad_owner) == 0


async def test_approvers_never_come_from_another_organisation(
    db_async: AsyncSession,
) -> None:
    world, other = await _world(db_async), await _world(db_async)
    await _action(db_async, world, days_overdue=5)

    await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert await _told(db_async, APPROVER_EVENT, other.manager) == 0
    assert await _told(db_async, OWNER_EVENT, other.owner) == 0


async def test_removed_member_and_inactive_user_are_not_reminded(
    db_async: AsyncSession,
) -> None:
    removed, inactive = await _world(db_async), await _world(db_async)
    await _action(db_async, removed)
    await _action(db_async, inactive)
    removed_owner, inactive_owner = removed.owner.id, inactive.owner.id
    membership = await db_async.scalar(
        select(Membership).where(
            Membership.organisation_id == removed.org_id,
            Membership.user_id == removed_owner,
        )
    )
    assert membership is not None
    membership.status = MembershipStatus.REMOVED.value
    user = await db_async.get(User, inactive_owner)
    assert user is not None
    user.is_active = False
    await db_async.commit()

    result = await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert result.notified == 0
    assert await _told(db_async, OWNER_EVENT, removed_owner) == 0
    assert await _told(db_async, OWNER_EVENT, inactive_owner) == 0


async def test_disabled_product_gets_no_reminders(db_async: AsyncSession) -> None:
    world = await _world(db_async)
    await _action(db_async, world, days_overdue=5)
    app = await db_async.get(OrganisationApp, (world.org_id, "safety"))
    assert app is not None
    app.enabled = False
    await db_async.commit()

    result = await overdue.remind_overdue_actions(db_async, today=TODAY)

    assert result.notified == 0
    assert await _told(db_async, OWNER_EVENT) == 0
    assert await _told(db_async, APPROVER_EVENT) == 0


async def test_an_action_of_a_deleted_owner_stays_in_the_offices_sight(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The action keeps the id of an account without a name; the office still reads it
    as overdue and is reminded, so that it can give it to somebody else."""
    world = await _world(db_async)
    action = await _action(db_async, world, days_overdue=overdue.APPROVER_GRACE_DAYS)
    case_id, action_id, manager_id = action.case_id, action.id, world.manager.id
    headers = headers_for(world.manager, world.org_id)
    await auth_service.delete_user(session=db_async, user=world.owner)
    db_async.expire_all()

    listed = await async_client.get(f"{API}/cases", headers=headers)
    assert listed.status_code == 200, listed.text
    assert [(c["id"], c["overdue_actions"]) for c in listed.json()["data"]] == [
        (case_id, 1)
    ]
    detail = await async_client.get(f"{API}/cases/{case_id}", headers=headers)
    [shown] = detail.json()["actions"]
    assert (shown["id"], shown["overdue"]) == (action_id, True)

    await overdue.remind_overdue_actions(db_async, today=TODAY)
    assert await _told(db_async, APPROVER_EVENT, manager_id) == 1
