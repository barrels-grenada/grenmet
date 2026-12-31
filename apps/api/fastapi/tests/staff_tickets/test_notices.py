"""Who hears of a ticket, and that no notice repeats what somebody typed."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.hr.roster.models import (
    RosterAssignment,
    RosterPeriod,
    RosterPeriodStatus,
    ShiftCatalog,
    ShiftCategory,
)
from src.notifications.models import Notification
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.utils.timezones import local_today
from tests.staff_tickets.support import (
    API,
    DUTY,
    IT,
    auth,
    message,
    reported,
    staff,
    step,
    told,
)


async def rostered(
    db: AsyncSession,
    user: User,
    *,
    status: RosterPeriodStatus = RosterPeriodStatus.PUBLISHED,
    category: ShiftCategory = ShiftCategory.WORK,
    days_ago: int = 0,
) -> None:
    """A shift with no printed hours covers its whole day."""
    day = local_today() - timedelta(days=days_ago)
    code = uuid.uuid4().hex[:8]
    db.add(ShiftCatalog(code=code, label="Test shift", category=category))
    period = RosterPeriod(
        department_id="tickets_dept",
        period_start=day,
        period_end=day,
        status=status,
        created_by_user_id=user.id,
    )
    db.add(period)
    await db.flush()
    db.add(
        RosterAssignment(
            roster_period_id=period.id,
            user_id=user.id,
            assignment_date=day,
            shift_code=code,
        )
    )
    await db.commit()


async def test_everybody_in_it_hears_and_the_reporter_when_it_is_done(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    one, two = await staff(db_async, IT), await staff(db_async, IT)
    duty, reporter = await staff(db_async, DUTY), await staff(db_async)
    # On shift or not makes no difference for IT Services.
    await rostered(db_async, one)
    ticket = await reported(async_client, reporter)
    assert await told(db_async, one) == ["staff_tickets.received"]
    assert await told(db_async, two) == ["staff_tickets.received"]
    assert await told(db_async, duty) == []
    assert await told(db_async, reporter) == []

    given = await step(async_client, one, ticket, "assign", person_id=str(two.id))
    assert (await told(db_async, two))[-1] == "staff_tickets.assigned"
    await step(async_client, two, given.json(), "finish", text="Secret words")
    assert await told(db_async, reporter) == ["staff_tickets.finished"]
    notices = (
        await db_async.scalars(
            select(Notification).where(Notification.entity_id == ticket["id"])
        )
    ).all()
    for notice in notices:
        text = f"{notice.title} {notice.body}"
        assert "printer" not in text
        assert "counter" not in text
        assert "Secret" not in text
        assert ticket["reference"] in text
        assert (notice.link_path or "").endswith(f"/tickets/{ticket['id']}")


async def test_something_else_goes_to_the_duty_manager_on_shift(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    on_shift, at_home = await staff(db_async, DUTY), await staff(db_async, DUTY)
    # On shift, but no duty manager.
    colleague = await staff(db_async)
    await rostered(db_async, on_shift)
    await rostered(db_async, colleague)
    await reported(async_client, await staff(db_async), "other")
    assert await told(db_async, on_shift) == ["staff_tickets.received"]
    assert await told(db_async, at_home) == []
    assert await told(db_async, colleague) == []


@pytest.mark.parametrize(
    "shift",
    [
        None,
        (RosterPeriodStatus.DRAFT, ShiftCategory.WORK, 0),
        (RosterPeriodStatus.PUBLISHED, ShiftCategory.OFF, 0),
        (RosterPeriodStatus.PUBLISHED, ShiftCategory.WORK, 1),
    ],
)
async def test_with_nobody_known_on_shift_every_duty_manager_hears(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    shift: tuple[RosterPeriodStatus, ShiftCategory, int] | None,
) -> None:
    one, two = await staff(db_async, DUTY), await staff(db_async, DUTY)
    if shift is not None:
        status, category, days_ago = shift
        await rostered(
            db_async, one, status=status, category=category, days_ago=days_ago
        )

    async def these(*_args: object) -> set[uuid.UUID]:
        return {one.id, two.id}

    # Duty managers of other tests may be on shift.
    monkeypatch.setattr("src.staff_tickets.access.team_of", these)
    await reported(async_client, await staff(db_async), "other")
    assert await told(db_async, one) == ["staff_tickets.received"]
    assert await told(db_async, two) == ["staff_tickets.received"]


async def test_a_message_goes_to_the_other_side(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    one, two = await staff(db_async, IT), await staff(db_async, IT)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    await step(async_client, one, ticket, "assign", person_id=str(one.id))

    async def say(user: User) -> None:
        await async_client.post(
            f"{API}/{ticket['id']}/messages",
            headers=auth(user),
            json=message("A question"),
        )

    await say(one)
    assert await told(db_async, reporter) == ["staff_tickets.answered"]
    await say(reporter)
    assert (await told(db_async, one))[-1] == "staff_tickets.answered"
    # Who does not have it is left in peace.
    assert await told(db_async, two) == ["staff_tickets.received"]


async def test_passing_on_and_opening_again_tell_the_team(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, duty = await staff(db_async, IT), await staff(db_async, DUTY)
    await rostered(db_async, duty)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter, "other")
    passed = await step(async_client, duty, ticket, "pass-on", kind="computers")
    assert passed.json() is None
    assert await told(db_async, technician) == ["staff_tickets.received"]
    seen = (
        await async_client.get(f"{API}/{ticket['id']}", headers=auth(technician))
    ).json()
    done = await step(async_client, technician, seen, "finish", text="Done")
    await step(async_client, reporter, done.json(), "reopen", text="Still broken")
    assert (await told(db_async, technician))[-1] == "staff_tickets.reopened"


async def test_the_only_duty_manager_on_shift_reports_and_the_others_hear(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    on_shift, at_home = await staff(db_async, DUTY), await staff(db_async, DUTY)
    await rostered(db_async, on_shift)

    async def these(*_args: object) -> set[uuid.UUID]:
        return {on_shift.id, at_home.id}

    # Duty managers of other tests may be on shift.
    monkeypatch.setattr("src.staff_tickets.access.team_of", these)
    await reported(async_client, on_shift, "other")
    assert await told(db_async, on_shift) == []
    assert await told(db_async, at_home) == ["staff_tickets.received"]


async def leave(db: AsyncSession, user: User) -> None:
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user.id)
        .values(status=EmploymentStatus.INACTIVE)
    )
    await db.commit()


async def test_who_left_hears_nothing_more(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    await leave(db_async, reporter)
    said = await async_client.post(
        f"{API}/{ticket['id']}/messages",
        headers=auth(technician),
        json=message("Which printer?"),
    )
    assert said.status_code == 201
    await step(async_client, technician, ticket, "finish", text="Done")
    assert await told(db_async, reporter) == []


async def test_a_team_role_without_a_job_there_counts_for_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, gone = await staff(db_async, IT), await staff(db_async, IT)
    await leave(db_async, gone)
    ticket = await reported(async_client, await staff(db_async))
    assert await told(db_async, gone) == []
    people = await async_client.get(
        f"{API}/team/computers/people", headers=auth(technician)
    )
    listed = {row["id"] for row in people.json()["data"]}
    assert str(technician.id) in listed
    assert str(gone.id) not in listed
    given = await step(
        async_client, technician, ticket, "assign", person_id=str(gone.id)
    )
    assert given.status_code == 409
