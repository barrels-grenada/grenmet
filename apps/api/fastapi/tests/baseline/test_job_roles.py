"""Roles that a job suggests (ADR-0055): suggested by the grade, given by a person."""

import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import app_connections, assignments
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import DEFAULT_ROLES
from src.auth.utils import create_access_token
from src.baseline import add_staff, job_roles
from src.baseline.models import GradeRoleTemplate
from src.baseline.organisation import CATALOGUE
from src.baseline.schemas import StaffAddInput
from src.exceptions import AppException
from src.feature_flags import service as flags
from src.organisations import role_bundles
from src.staff.models import EmploymentRecord, EmploymentStatus, Grade
from src.utils.datetime import utc_now
from tests.auth.test_step_up import make_admin
from tests.auth.test_step_up import setup as setup
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

BASE = "/api/v1/hr/setup"
JOBS = f"{BASE}/job-roles"
PLAN = f"{JOBS}/plan"
DEPT = "dept_job_roles"
OTHER_DEPT = "dept_job_roles_other"
SENIOR = "GRADE_JOB_SENIOR"
JUNIOR = "GRADE_JOB_JUNIOR"
ELSEWHERE = "GRADE_JOB_ELSEWHERE"


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
async def admin(db_async: AsyncSession) -> dict[str, str]:
    """Two departments, three jobs, and a superuser's headers."""
    for department in (DEPT, OTHER_DEPT):
        await make_department(db_async, department)
    for rank, (grade, department) in enumerate(
        ((SENIOR, DEPT), (JUNIOR, DEPT), (ELSEWHERE, OTHER_DEPT)), start=1
    ):
        db_async.add(
            Grade(
                id=grade, department_id=department, code=grade, label=grade, rank=rank
            )
        )
    await db_async.commit()
    return _headers(await make_user(db_async, superuser=True))


async def _person(
    db: AsyncSession, grade_id: str | None = SENIOR, *, position: str = "Officer"
) -> User:
    user = await make_user(db)
    record = await make_employee(db, user=user, department_id=DEPT, position=position)
    record.grade_id = grade_id
    await db.commit()
    return user


async def _role(db: AsyncSession, *keys: str) -> Role:
    role, _ = await make_role_with_permission(db, *(keys or ("cap.alert.read",)))
    return role


async def _save(
    client: httpx.AsyncClient,
    admin: dict[str, str],
    grade_id: str,
    *roles: Role,
    ask_first: bool = False,
) -> None:
    response = await client.put(
        f"{JOBS}/{grade_id}",
        headers=admin,
        json={"roles": [{"role_id": str(r.id), "ask_first": ask_first} for r in roles]},
    )
    assert response.status_code == 200, response.text


async def _plan(
    client: httpx.AsyncClient,
    admin: dict[str, str],
    grade_id: str,
    user: User | None = None,
) -> dict:
    params = {"grade_id": grade_id} | ({"user_id": str(user.id)} if user else {})
    response = await client.get(PLAN, headers=admin, params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def _confirm(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    user: User,
    grade_id: str,
    *,
    add: tuple[uuid.UUID | str, ...] = (),
    remove: tuple[str, ...] = (),
) -> httpx.Response:
    params = {"grade_id": grade_id, "user_id": str(user.id)}
    shown = await client.get(PLAN, headers=headers, params=params)
    revision = shown.json().get("revision") if shown.is_success else None
    return await client.post(
        f"{BASE}/staff/{user.id}/job-roles",
        headers=headers,
        json={
            "grade_id": grade_id,
            "add_role_ids": [str(i) for i in add],
            "remove_assignment_ids": list(remove),
            "revision": revision or "none",
        },
    )


async def _live(db: AsyncSession, user: User) -> list[UserRoleAssignment]:
    now = utc_now()
    rows = await db.scalars(
        select(UserRoleAssignment)
        .where(UserRoleAssignment.user_id == user.id)
        .execution_options(populate_existing=True)
    )
    return [a for a in rows if a.effective_to is None or a.effective_to > now]


async def test_choosing_roles_and_reading_a_plan_change_nobodys_access(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)

    await _save(async_client, admin, SENIOR, role)
    plan = await _plan(async_client, admin, SENIOR, person)

    assert [r["name"] for r in plan["add"]] == [role.name]
    assert plan["configured"] is True
    assert await _live(db_async, person) == []


async def test_stale_editor_cannot_overwrite_a_saved_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    first, second = await _role(db_async), await _role(db_async)
    listing = await async_client.get(
        JOBS, headers=admin, params={"organisation_id": "gaa"}
    )
    assert listing.status_code == 200, listing.text
    before = next(job for job in listing.json()["jobs"] if job["grade_id"] == SENIOR)
    revision = before.get("revision", "old")
    for role, status in ((first, 200), (second, 409)):
        response = await async_client.put(
            f"{JOBS}/{SENIOR}",
            headers=admin,
            json={"revision": revision, "roles": [{"role_id": str(role.id)}]},
        )
        assert response.status_code == status, response.text
    plan = await _plan(async_client, admin, SENIOR)
    assert [role["role_id"] for role in plan["add"]] == [str(first.id)]


async def test_the_free_text_title_suggests_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    await _save(async_client, admin, SENIOR, await _role(db_async))
    person = await _person(db_async, JUNIOR, position=SENIOR)

    plan = await _plan(async_client, admin, JUNIOR, person)

    assert plan["configured"] is False
    assert plan["add"] == []


async def test_confirming_gives_the_role_records_its_job_and_the_audit(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)

    response = await _confirm(async_client, admin, person, SENIOR, add=(role.id,))

    assert response.status_code == 200, response.text
    assert response.json() == {"added": [role.name], "removed": []}
    [assignment] = await _live(db_async, person)
    line = await db_async.scalar(
        select(GradeRoleTemplate).where(GradeRoleTemplate.role_id == role.id)
    )
    assert line is not None
    assert assignment.grade_template_id == line.id
    entry = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.record_type == "staff.job_roles",
            AuditEntry.entity_id == str(person.id),
        )
    )
    assert entry is not None
    plan = await _plan(async_client, admin, SENIOR, person)
    assert plan["add"] == []
    assert [r["name"] for r in plan["keep"]] == [role.name]


async def test_another_job_proposes_the_old_roles_and_spares_the_hand_given_ones(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    old, new, by_hand = [await _role(db_async) for _ in range(3)]
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, old)
    await _save(async_client, admin, JUNIOR, new)
    await _confirm(async_client, admin, person, SENIOR, add=(old.id,))
    await assign_role(db_async, user=person, role=by_hand)

    # Seen before the job is saved.
    plan = await _plan(async_client, admin, JUNIOR, person)
    assert [r["name"] for r in plan["add"]] == [new.name]
    assert [r["name"] for r in plan["remove"]] == [old.name]
    assert [r["name"] for r in plan["review"]] == [by_hand.name]

    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == person.id)
    )
    assert record is not None
    record.grade_id = JUNIOR
    await db_async.commit()
    # The new job alone ends nothing.
    assert {a.role_id for a in await _live(db_async, person)} == {old.id, by_hand.id}

    response = await _confirm(
        async_client,
        admin,
        person,
        JUNIOR,
        add=(new.id,),
        remove=(plan["remove"][0]["assignment_id"],),
    )
    assert response.status_code == 200, response.text
    assert {a.role_id for a in await _live(db_async, person)} == {new.id, by_hand.id}


async def test_a_role_given_by_hand_cannot_be_removed_as_part_of_a_job(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, await _role(db_async))
    kept = await assign_role(db_async, user=person, role=await _role(db_async))

    response = await _confirm(
        async_client, admin, person, SENIOR, remove=(str(kept.id),)
    )

    assert response.status_code == 409
    assert len(await _live(db_async, person)) == 1


async def test_a_job_without_a_list_proposes_no_removal(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)
    await _confirm(async_client, admin, person, SENIOR, add=(role.id,))

    plan = await _plan(async_client, admin, JUNIOR, person)

    assert plan["remove"] == []
    assert [r["name"] for r in plan["review"]] == [role.name]


async def test_a_job_in_another_department_shows_what_the_move_ends(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)
    await _save(async_client, admin, ELSEWHERE, role)
    await _confirm(async_client, admin, person, SENIOR, add=(role.id,))

    plan = await _plan(async_client, admin, ELSEWHERE, person)

    assert [r["name"] for r in plan["ends_with_move"]] == [role.name]
    assert [r["name"] for r in plan["add"]] == [role.name]
    assert plan["remove"] == []


async def test_a_job_that_changed_meanwhile_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async, JUNIOR)
    await _save(async_client, admin, SENIOR, role)

    response = await _confirm(async_client, admin, person, SENIOR, add=(role.id,))

    assert response.status_code == 409
    assert await _live(db_async, person) == []


async def test_one_role_that_is_not_suggested_refuses_all_of_them(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role, other = await _role(db_async), await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)

    response = await _confirm(
        async_client, admin, person, SENIOR, add=(role.id, other.id)
    )

    assert response.status_code == 409
    assert await _live(db_async, person) == []


@pytest.mark.parametrize("change", ["ask_first", "permissions"])
async def test_confirm_refuses_changed_terms(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    change: str,
) -> None:
    role, other = await _role(db_async), await _role(db_async, "cap.alert.create")
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role, other)
    before = await _plan(async_client, admin, SENIOR, person)
    if change == "ask_first":
        await _save(async_client, admin, SENIOR, role, other, ask_first=True)
    else:
        await db_async.refresh(role, ["permissions"])
        await db_async.refresh(other, ["permissions"])
        role.permissions.extend(other.permissions)
        await db_async.commit()
    response = await async_client.post(
        f"{BASE}/staff/{person.id}/job-roles",
        headers=admin,
        json={
            "grade_id": SENIOR,
            "add_role_ids": [str(role.id), str(other.id)],
            "revision": before.get("revision", "old"),
        },
    )
    assert response.status_code == 409, response.text
    assert not await _live(db_async, person)


async def test_a_failed_grant_leaves_nothing_behind(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = await _role(db_async), await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, first, second)
    real, calls = assignments.create_user_role_assignment, 0

    async def fails_second(**kwargs: Any) -> UserRoleAssignment:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise AppException("no", 409)
        return await real(**kwargs)

    monkeypatch.setattr(assignments, "create_user_role_assignment", fails_second)
    response = await _confirm(
        async_client, admin, person, SENIOR, add=(first.id, second.id)
    )

    assert response.status_code == 409
    assert calls == 2
    assert await _live(db_async, person) == []


async def test_high_risk_roles_are_marked_and_never_ready_to_tick(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    risky = await _role(db_async, "cap.alert.approve")
    ordinary = await _role(db_async, "cap.alert.create")
    await _save(async_client, admin, SENIOR, risky, ordinary)

    plan = await _plan(async_client, admin, SENIOR)
    shown = {r["name"]: r for r in plan["add"]}

    assert shown[risky.name]["high_risk"] is True
    assert shown[risky.name]["ask_first"] is True
    assert shown[risky.name]["high_risk_permissions"]
    assert shown[ordinary.name]["high_risk"] is False
    assert shown[ordinary.name]["ask_first"] is False


@pytest.mark.parametrize("key", sorted(job_roles.NEVER_SUGGESTED_KEYS))
async def test_private_records_and_the_console_are_never_suggested(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    key: str,
) -> None:
    role = await _role(db_async, key)

    refused = await async_client.put(
        f"{JOBS}/{SENIOR}", headers=admin, json={"roles": [{"role_id": str(role.id)}]}
    )
    listed = await async_client.get(
        JOBS, headers=admin, params={"organisation_id": "gaa"}
    )

    assert refused.status_code == 400
    assert role.name not in {r["name"] for r in listed.json()["choices"]}


async def test_a_member_role_for_private_data_is_refused(
    async_client: httpx.AsyncClient, admin: dict[str, str]
) -> None:
    assert "requests-footage" in job_roles.NEVER_SUGGESTED_MEMBERSHIP_ROLES
    for key in (*job_roles.NEVER_SUGGESTED_MEMBERSHIP_ROLES, "no-such-role"):
        response = await async_client.put(
            f"{JOBS}/{SENIOR}", headers=admin, json={"membership_role_keys": [key]}
        )
        assert response.status_code == 400
    assert set(role_bundles.ROLE_BUNDLES) >= job_roles.NEVER_SUGGESTED_MEMBERSHIP_ROLES


async def test_nobody_confirms_their_own_roles(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    await _save(async_client, admin, SENIOR, role)
    person = await _person(db_async)
    person.is_superuser = True
    await db_async.commit()

    response = await _confirm(
        async_client, _headers(person), person, SENIOR, add=(role.id,)
    )

    assert response.status_code in (403, 409)
    assert await _live(db_async, person) == []


async def test_platform_accounts_and_ended_staff_get_no_suggestion(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    await _save(async_client, admin, SENIOR, role)
    platform = await _person(db_async)
    platform.is_superuser = True
    ended = await _person(db_async)
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == ended.id)
    )
    assert record is not None
    record.status = EmploymentStatus.TERMINATED
    await db_async.commit()

    for person, reason in ((platform, "platform_account"), (ended, "not_employed")):
        plan = await _plan(async_client, admin, SENIOR, person)
        assert plan["blocked"] == reason
        assert plan["add"] == []
        response = await _confirm(async_client, admin, person, SENIOR, add=(role.id,))
        assert response.status_code == 409


@pytest.mark.usefixtures("admin")
async def test_only_superusers_may_use_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    hr = await make_user(db_async)
    role = await _role(db_async, "hr.setup.manage", "user.roles.assign")
    await assign_role(db_async, user=hr, role=role, scope=RoleAssignmentScope.ALL)
    person = await _person(db_async)
    headers = _headers(hr)

    answers = [
        await async_client.get(
            JOBS, headers=headers, params={"organisation_id": "gaa"}
        ),
        await async_client.get(PLAN, headers=headers, params={"grade_id": SENIOR}),
        await async_client.put(f"{JOBS}/{SENIOR}", headers=headers, json={}),
        await async_client.post(
            f"{JOBS}/starter", headers=headers, json={"department_id": "gms"}
        ),
        await _confirm(async_client, headers, person, SENIOR),
    ]

    assert [a.status_code for a in answers] == [403] * 5


@pytest.mark.real_step_up
async def test_every_write_needs_a_fresh_step_up(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    person = await _person(db_async)

    answers = [
        await async_client.put(f"{JOBS}/{SENIOR}", headers=admin, json={}),
        await async_client.post(
            f"{JOBS}/starter", headers=admin, json={"department_id": "gms"}
        ),
        await _confirm(async_client, admin, person, SENIOR),
    ]

    assert [a.status_code for a in answers] == [403] * 3


@pytest.mark.real_step_up
@pytest.mark.usefixtures("admin")
@pytest.mark.parametrize(
    ("app_name", "stepped_up", "opens"),
    [
        ("hr", True, True),
        ("hr", False, False),
        ("gaa-admin", True, True),
        ("bookings", True, False),
        ("ops", True, False),
    ],
)
async def test_the_fresh_code_counts_on_the_session_of_barrels_hr(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    app_name: str,
    stepped_up: bool,
    opens: bool,
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    actor = await make_admin(db_async, app_name=app_name, stepped_up=stepped_up)

    answers = [
        await async_client.put(
            f"{JOBS}/{SENIOR}",
            headers=actor.headers,
            json={"roles": [{"role_id": str(role.id)}]},
        ),
        # No such list: it says so only to somebody whose code was accepted.
        await async_client.post(
            f"{JOBS}/starter", headers=actor.headers, json={"department_id": DEPT}
        ),
        await _confirm(async_client, actor.headers, person, SENIOR, add=(role.id,)),
    ]

    refused = [a.json().get("code") == "step_up_required" for a in answers]
    assert refused == [not opens] * 3, [a.text for a in answers]
    assert [a.is_success for a in answers] == [opens, False, opens]
    assert len(await _live(db_async, person)) == int(opens)


@pytest.mark.real_step_up
async def test_a_code_in_barrels_hr_opens_no_other_role_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    actor = await make_admin(db_async, app_name="hr", stepped_up=True)

    response = await async_client.delete(
        f"/api/v1/auth/role-assignments/{uuid.uuid4()}", headers=actor.headers
    )

    assert response.status_code == 403, response.text
    assert response.json()["code"] == "step_up_required"


async def test_everything_is_missing_while_the_switch_is_off(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    person = await _person(db_async)
    monkeypatch.setattr(flags.settings, "ENVIRONMENT", "production")
    flags.clear_cache()

    answers = [
        await async_client.get(JOBS, headers=admin, params={"organisation_id": "gaa"}),
        await async_client.get(PLAN, headers=admin, params={"grade_id": SENIOR}),
        await async_client.put(f"{JOBS}/{SENIOR}", headers=admin, json={}),
        await async_client.post(
            f"{JOBS}/starter", headers=admin, json={"department_id": "gms"}
        ),
        await _confirm(async_client, admin, person, SENIOR),
    ]

    assert [a.status_code for a in answers] == [404] * 5


async def _include(
    client: httpx.AsyncClient, admin: dict[str, str], grade_id: str, *others: str
) -> httpx.Response:
    return await client.put(
        f"{JOBS}/{grade_id}", headers=admin, json={"includes_grade_ids": list(others)}
    )


async def test_a_job_includes_everything_of_the_job_below(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    lower, later = await _role(db_async), await _role(db_async)
    await _save(async_client, admin, JUNIOR, lower)
    assert (await _include(async_client, admin, SENIOR, JUNIOR)).status_code == 200
    person = await _person(db_async)

    [shown] = (await _plan(async_client, admin, SENIOR, person))["add"]
    assert (shown["name"], shown["from_job"]) == (lower.name, JUNIOR)
    given = await _confirm(async_client, admin, person, SENIOR, add=(lower.id,))
    assert given.status_code == 200, given.text

    # A change at the lower level carries upwards, as a suggestion only.
    await _save(async_client, admin, JUNIOR, later)
    plan = await _plan(async_client, admin, SENIOR, person)
    assert [r["name"] for r in plan["add"]] == [later.name]
    assert [r["name"] for r in plan["remove"]] == [lower.name]
    assert [a.role_id for a in await _live(db_async, person)] == [lower.id]


async def test_an_inactive_job_gives_nothing_and_can_be_unlinked(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    await _save(async_client, admin, JUNIOR, role)
    linked = await _include(async_client, admin, SENIOR, JUNIOR)
    assert linked.status_code == 200, linked.text
    assert (await _plan(async_client, admin, SENIOR))["add"]

    grade = await db_async.get(Grade, JUNIOR)
    assert grade is not None
    grade.is_active = False
    await db_async.commit()

    assert (await _plan(async_client, admin, SENIOR))["add"] == []
    kept = await _include(async_client, admin, SENIOR, JUNIOR)
    assert kept.status_code == 200, kept.text
    removed = await _include(async_client, admin, SENIOR)
    assert removed.status_code == 200, removed.text
    refused = await _include(async_client, admin, SENIOR, JUNIOR)
    assert refused.status_code == 400, refused.text


async def test_the_nearest_job_decides_whether_a_shared_role_is_ticked(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    await _save(async_client, admin, JUNIOR, role, ask_first=True)
    response = await async_client.put(
        f"{JOBS}/{SENIOR}",
        headers=admin,
        json={"roles": [{"role_id": str(role.id)}], "includes_grade_ids": [JUNIOR]},
    )
    assert response.status_code == 200, response.text

    [shown] = (await _plan(async_client, admin, SENIOR))["add"]

    assert shown["ask_first"] is False
    assert shown["from_job"] is None


async def test_a_job_cannot_include_itself_a_loop_or_another_department(
    async_client: httpx.AsyncClient, admin: dict[str, str]
) -> None:
    assert (await _include(async_client, admin, SENIOR, JUNIOR)).status_code == 200

    for grade, other in ((SENIOR, SENIOR), (JUNIOR, SENIOR), (SENIOR, ELSEWHERE)):
        response = await _include(async_client, admin, grade, other)
        assert response.status_code == 400


async def test_moving_down_to_the_lowest_level_proposes_what_to_take_away(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    response = await async_client.put(
        f"{JOBS}/{SENIOR}",
        headers=admin,
        json={"roles": [{"role_id": str(role.id)}], "includes_grade_ids": [JUNIOR]},
    )
    assert response.status_code == 200, response.text
    await _confirm(async_client, admin, person, SENIOR, add=(role.id,))

    plan = await _plan(async_client, admin, JUNIOR, person)

    assert plan["configured"] is True
    assert [r["name"] for r in plan["remove"]] == [role.name]


async def test_a_role_that_a_wider_role_already_allows_says_so(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    small = await _role(db_async, "roster.read")
    wide = await _role(db_async, "roster.read", "profile.read")
    await _save(async_client, admin, SENIOR, small, wide)

    shown = {
        r["name"]: r["covered_by"]
        for r in (await _plan(async_client, admin, SENIOR))["add"]
    }

    assert shown == {small.name: [wide.name], wide.name: []}


def _everything(unit: str, code: str) -> set[str]:
    jobs = job_roles.STARTERS[unit]
    names = {
        line.get("role") or line.get("membership_role", "")
        for line in jobs[code]["lines"]
    }
    return names.union(
        *(_everything(unit, c) for c in jobs[code]["includes"] if c in jobs)
    )


def test_the_ready_made_lists_name_real_jobs_and_roles() -> None:
    known = {(p.unit_id, p.grade_code) for p in CATALOGUE.positions}
    for unit, jobs in job_roles.STARTERS.items():
        for code, job in jobs.items():
            assert {(unit, code), *((unit, c) for c in job["includes"])} <= known
            for line in job["lines"]:
                if "role" in line:
                    assert line["role"] in DEFAULT_ROLES
                else:
                    key = line["membership_role"]
                    assert role_bundles.bundle_keys(key)
                    assert key not in job_roles.NEVER_SUGGESTED_MEMBERSHIP_ROLES


def test_each_met_level_has_everything_of_the_level_below() -> None:
    cadet, entry, mid, senior, assistant, manager = (
        _everything("gms", code)
        for code in (
            "CADET",
            "ENTRY_TECH",
            "MID_TECH",
            "SENIOR_TECH",
            "ASSISTANT_MANAGER",
            "MANAGER",
        )
    )
    # A cadet records nothing until a senior can approve each entry.
    assert cadet == set()
    assert entry == mid == {"eregister-observer"}
    assert mid < senior < assistant
    assert manager - assistant == {"department-manager"}
    assert assistant - manager == {"department-assistant-manager"}


def test_only_those_who_give_out_maintenance_work_can_close_it() -> None:
    can_close = {
        code
        for code in job_roles.STARTERS["maint"]
        if "workorders-manager" in _everything("maint", code)
    }
    assert can_close == {
        "AC_REFRIGERATION_SUPERVISOR",
        "ASSISTANT_MANAGER",
        "ELECTRICAL_SUPERVISOR",
        "FIELDS_GROUNDS_SUPERVISOR",
        "MAINTENANCE_PLANNER",
        "MANAGER",
        "MECHANIC_SUPERVISOR",
        "PLUMBING_SUPERVISOR",
        "TRADES_SUPERVISOR",
    }


@pytest.mark.parametrize("cadet", ["ATC_CADET", "AIS_CADET"])
def test_an_air_traffic_cadet_starts_with_nothing(cadet: str) -> None:
    assert _everything("ats", cadet) == set()


async def test_the_ready_made_list_leaves_a_chosen_job_alone(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    present = set(await db_async.scalars(select(Role.name)))
    names = {
        line["role"]
        for job in job_roles.STARTERS["gms"].values()
        for line in job["lines"]
        if "role" in line
    }
    for name in sorted(names - present):
        _, keys = DEFAULT_ROLES[name]
        await make_role_with_permission(db_async, *keys, role_name=name)
    await make_department(db_async, "gms")
    codes = {
        g.code: g.id
        for g in await db_async.scalars(
            select(Grade).where(Grade.department_id == "gms")
        )
    }
    # No mid level here: the senior level then includes the entry level.
    for code in ("SENIOR_TECH", "ENTRY_TECH"):
        if code not in codes:
            codes[code] = f"GMS_{code}"
            db_async.add(
                Grade(
                    id=codes[code], department_id="gms", code=code, label=code, rank=9
                )
            )
    await db_async.commit()
    chosen = await _role(db_async)
    await _save(async_client, admin, codes["ENTRY_TECH"], chosen)
    before = await db_async.scalar(select(func.count()).select_from(UserRoleAssignment))

    response = await async_client.post(
        f"{JOBS}/starter", headers=admin, json={"department_id": "gms"}
    )

    assert response.status_code == 200, response.text
    listed = await async_client.get(
        JOBS, headers=admin, params={"organisation_id": "gaa"}
    )
    jobs = {j["grade_id"]: j for j in listed.json()["jobs"]}
    assert [r["name"] for r in jobs[codes["ENTRY_TECH"]]["roles"]] == [chosen.name]
    senior = jobs[codes["SENIOR_TECH"]]
    assert {r["name"] for r in senior["roles"] if not r["ask_first"]} == {
        "gms-forecast-author",
        "cap-author",
    }
    assert [r["name"] for r in senior["included_roles"]] == [chosen.name]
    assert [m["role_key"] for m in senior["membership_roles"]] == [
        "aviationmet-forecaster"
    ]
    assert "gms" not in listed.json()["starter_department_ids"]
    after = await db_async.scalar(select(func.count()).select_from(UserRoleAssignment))
    assert after == before


#: Duties of two people. The products do not compare who did the first step with who
#: does the second, so no ready-made list may give both to one job.
TWO_PEOPLE = [
    ("tenancies-drafter", "tenancies-decider"),
    ("tenancies-handovers", "tenancies-handover-confirmer"),
    ("passes-security-manager", "passes-security-desk"),
    ("stores-keeper", "stores-approver"),
]


@pytest.mark.parametrize("pair", TWO_PEOPLE, ids=lambda pair: "+".join(pair))
def test_no_ready_made_job_does_both_steps_of_two_people(pair: tuple[str, str]) -> None:
    both = [
        (unit, code)
        for unit, jobs in job_roles.STARTERS.items()
        for code in jobs
        if set(pair) <= _everything(unit, code)
    ]
    assert both == []


def test_drafting_and_starting_a_tenancy_are_two_jobs() -> None:
    drafts, starts = (
        {code for code in job_roles.STARTERS["bdc"] if role in _everything("bdc", code)}
        for role in ("tenancies-drafter", "tenancies-decider")
    )
    assert drafts == {"PROPERTIES_CONCESSIONS_OFFICER"}
    assert starts == {"PROPERTIES_CONCESSIONS_MANAGER"}


def test_only_the_storekeeper_is_marked_for_the_whole_organisation() -> None:
    marked = {
        (unit, code, line.get("role"))
        for unit, jobs in job_roles.STARTERS.items()
        for code, job in jobs.items()
        for line in job["lines"]
        if line.get("organisation_wide")
    }
    assert marked == {("fin", "STORES_ASSISTANT", "stores-keeper")}


KEEPER = "JOB_STORES_ASSISTANT"
CLERK = "JOB_ACCOUNTS_OFFICER"


@pytest.fixture
async def keeper(db_async: AsyncSession, admin: dict[str, str]) -> Role:
    """Finance with a stores job that the ready-made list marks and one it does not."""
    _ = admin
    await make_department(db_async, "fin")
    for grade, code in ((KEEPER, "STORES_ASSISTANT"), (CLERK, "ACCOUNTS_OFFICER")):
        db_async.add(
            Grade(id=grade, department_id="fin", code=code, label=code, rank=1)
        )
    role = await db_async.scalar(select(Role).where(Role.name == "stores-keeper"))
    if role is None:
        _, keys = DEFAULT_ROLES["stores-keeper"]
        role, _ = await make_role_with_permission(
            db_async, *keys, role_name="stores-keeper"
        )
    await db_async.commit()
    return role


async def _finance_person(db: AsyncSession, grade_id: str) -> User:
    user = await make_user(db)
    record = await make_employee(db, user=user, department_id="fin", position="Clerk")
    record.grade_id = grade_id
    await db.commit()
    return user


@pytest.mark.parametrize(
    ("grade_id", "scope"),
    [(KEEPER, RoleAssignmentScope.ALL), (CLERK, RoleAssignmentScope.DEPARTMENT)],
)
async def test_only_the_marked_job_gives_a_department_role_everywhere(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
    grade_id: str,
    scope: RoleAssignmentScope,
) -> None:
    await _save(async_client, admin, grade_id, keeper)
    person = await _finance_person(db_async, grade_id)
    wide = scope == RoleAssignmentScope.ALL

    [shown] = (await _plan(async_client, admin, grade_id, person))["add"]
    response = await _confirm(async_client, admin, person, grade_id, add=(keeper.id,))

    assert shown["reach"] == ("organisation" if wide else "department")
    assert shown["wider_than_department"] is wide
    # It is said, and never ticked in advance.
    assert shown["ask_first"] or not wide
    assert response.status_code == 200, response.text
    [given] = await _live(db_async, person)
    assert given.scope == scope
    assert given.department_id == (None if wide else "fin")


@pytest.mark.parametrize("days", [None, 9])
@pytest.mark.parametrize("by_hand", [False, True])
async def test_a_narrower_job_offers_to_end_the_wider_role_it_came_with(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
    by_hand: bool,
    days: int | None,
) -> None:
    await _save(async_client, admin, KEEPER, keeper)
    await _save(async_client, admin, CLERK, keeper)
    person = await _finance_person(db_async, KEEPER)
    given = await _confirm(async_client, admin, person, KEEPER, add=(keeper.id,))
    assert given.status_code == 200, given.text
    [wide] = await _live(db_async, person)
    if by_hand:
        wide.grade_template_id = None
    end = utc_now() + timedelta(days=days) if days else None
    wide.effective_to = end
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == person.id)
    )
    assert record is not None
    record.grade_id = CLERK
    await db_async.commit()

    plan = await _plan(async_client, admin, CLERK, person)

    assert plan["keep"] == []
    if by_hand:  # named, never touched
        assert [r["reach"] for r in plan["review"]] == ["organisation"]
        assert plan["remove"] == plan["add"] == []
        return
    [old], [new] = plan["remove"], plan["add"]
    assert (old["reach"], new["reach"]) == ("organisation", "department")
    assert old["ends_at"] == new["ends_at"]
    assert (new["ends_at"] is None) is (end is None)
    moved = await _confirm(
        async_client,
        admin,
        person,
        CLERK,
        add=(keeper.id,),
        remove=(old["assignment_id"],),
    )
    assert moved.status_code == 200, moved.text
    [now] = await _live(db_async, person)
    assert (now.scope, now.department_id) == (RoleAssignmentScope.DEPARTMENT, "fin")
    assert now.effective_to == end  # access for a time stays access for a time


@pytest.mark.parametrize(
    ("narrow_days", "wide_days", "offered", "ends_in"),
    [
        (3, [9], True, 9),  # the narrow one would end first
        (3, [None], True, None),
        (3, [5, 9], True, 9),  # the last of two wide ones counts
        (3, [9, None], True, None),
        (9, [9], False, 9),
        (12, [5, 9], False, 12),
        (None, [9], False, None),
        (-1, [9], True, 9),  # an expired one covers nothing
        (3, [-1], False, 3),  # an expired wide one is not replaced
    ],
)
async def test_ending_a_wide_role_never_shortens_the_access_of_the_job(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
    narrow_days: int | None,
    wide_days: list[int | None],
    offered: bool,
    ends_in: int | None,
) -> None:
    await _save(async_client, admin, CLERK, keeper)
    person = await _finance_person(db_async, CLERK)
    line = await db_async.scalar(
        select(GradeRoleTemplate.id).where(GradeRoleTemplate.grade_id == CLERK)
    )
    now = utc_now()

    def until(days: int | None) -> datetime | None:
        return now + timedelta(days=days) if days is not None else None

    for days, wide in [(narrow_days, False), *((d, True) for d in wide_days)]:
        db_async.add(
            UserRoleAssignment(
                user_id=person.id,
                role_id=keeper.id,
                organisation_id="gaa",
                scope=RoleAssignmentScope.ALL
                if wide
                else RoleAssignmentScope.DEPARTMENT,
                department_id=None if wide else "fin",
                effective_from=now - timedelta(days=30),
                effective_to=until(days),
                grade_template_id=line,
            )
        )
    await db_async.commit()

    plan = await _plan(async_client, admin, CLERK, person)

    assert len(plan["remove"]) == sum(d is None or d > 0 for d in wide_days)
    assert bool(plan["add"]) is offered
    response = await _confirm(
        async_client,
        admin,
        person,
        CLERK,
        add=tuple(r["role_id"] for r in plan["add"]),
        remove=tuple(r["assignment_id"] for r in plan["remove"]),
    )
    assert response.status_code == 200, response.text
    live = await _live(db_async, person)
    assert {a.scope for a in live} == {RoleAssignmentScope.DEPARTMENT}
    dates = [a.effective_to for a in live]
    last = None if None in dates else max(d for d in dates if d is not None)
    assert last == until(ends_in)


async def test_a_list_that_was_emptied_still_counts_as_chosen(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
) -> None:
    await _save(async_client, admin, CLERK, keeper)
    person = await _finance_person(db_async, CLERK)
    given = await _confirm(async_client, admin, person, CLERK, add=(keeper.id,))
    assert given.status_code == 200, given.text

    await _save(async_client, admin, CLERK)
    plan = await _plan(async_client, admin, CLERK, person)

    assert plan["configured"] is True
    assert [r["name"] for r in plan["remove"]] == ["stores-keeper"]
    assert plan["review"] == plan["add"] == []
    assert len(await _live(db_async, person)) == 1  # nothing ended by itself


async def test_the_mark_belongs_to_the_department_and_the_role(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
) -> None:
    other = await _role(db_async, "stores.approve")
    await _save(async_client, admin, KEEPER, keeper, other)
    grade = await db_async.get(Grade, SENIOR)
    assert grade is not None
    grade.code = "STORES_ASSISTANT"  # the same code in another department
    await db_async.commit()
    await _save(async_client, admin, SENIOR, keeper)

    here = (await _plan(async_client, admin, KEEPER))["add"]
    there = (await _plan(async_client, admin, SENIOR))["add"]

    assert {r["name"]: r["reach"] for r in here} == {
        keeper.name: "organisation",
        other.name: "department",
    }
    assert [r["reach"] for r in there] == ["department"]


@pytest.mark.parametrize(
    ("grade_id", "asked", "status", "scope"),
    [
        (KEEPER, True, 200, RoleAssignmentScope.ALL),
        # Not named as shown for the whole organisation: the department, as today.
        (KEEPER, False, 200, RoleAssignmentScope.DEPARTMENT),
        (CLERK, True, 409, None),
    ],
)
async def test_add_staff_gives_the_whole_organisation_only_when_it_was_shown(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    keeper: Role,
    grade_id: str,
    asked: bool,
    status: int,
    scope: RoleAssignmentScope | None,
) -> None:
    if not await db_async.scalar(select(Role).where(Role.name == "staff")):
        await make_role_with_permission(db_async, "profile.read", role_name="staff")
    await _save(async_client, admin, grade_id, keeper)
    account = await make_user(db_async)

    response = await _add_keeper(async_client, admin, account, grade_id, keeper, asked)

    assert response.status_code == status, response.text
    rows = [a for a in await _live(db_async, account) if a.role_id == keeper.id]
    assert [a.scope for a in rows] == ([scope] if scope else [])


async def _add_keeper(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    account: User,
    grade_id: str,
    role: Role,
    asked: bool,
) -> httpx.Response:
    return await client.post(
        "/api/v1/hr/org/staff",
        headers=headers,
        json={
            "email": account.email,
            "department_id": "fin",
            "grade_id": grade_id,
            "role_ids": [str(role.id)],
            "organisation_wide_role_ids": [str(role.id)] if asked else [],
        },
    )


async def test_the_whole_organisation_needs_the_switch_and_a_superuser(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    admin: dict[str, str],
    keeper: Role,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _save(async_client, admin, KEEPER, keeper)
    body = StaffAddInput(
        email="new.keeper@example.com",
        department_id="fin",
        grade_id=KEEPER,
        role_ids=[keeper.id],
        organisation_wide_role_ids=[keeper.id],
    )
    superuser = await make_user(db_async, superuser=True)
    manager = await make_user(db_async)

    await add_staff._require_organisation_wide(db_async, superuser, body)
    with pytest.raises(AppException):
        await add_staff._require_organisation_wide(db_async, manager, body)

    async def off(*_args: object, **_kwargs: object) -> bool:
        return False

    monkeypatch.setattr(flags, "is_enabled", off)
    with pytest.raises(AppException):
        await add_staff._require_organisation_wide(db_async, superuser, body)


@pytest.mark.parametrize("enabled", [True, False])
async def test_add_staff_records_which_roles_came_with_the_job(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    enabled: bool,
) -> None:
    if not await db_async.scalar(select(Role).where(Role.name == "staff")):
        await make_role_with_permission(db_async, "profile.read", role_name="staff")
    suggested, extra = await _role(db_async), await _role(db_async)
    await _save(async_client, admin, SENIOR, suggested)
    await _save(async_client, admin, JUNIOR, extra)
    # A role other than the ordinary staff one needs a verified email address.
    account = await make_user(db_async)

    async def off(*_args: object, **_kwargs: object) -> bool:
        return False

    shown = await _plan(async_client, admin, SENIOR)
    reviewed = {
        "suggested_role_ids": [str(suggested.id)],
        "suggestions_revision": shown["revision"],
    }
    with monkeypatch.context() as switch:
        if not enabled:
            switch.setattr(flags, "is_enabled", off)
        response = await async_client.post(
            "/api/v1/hr/org/staff",
            headers=admin,
            json={
                "email": account.email,
                "department_id": DEPT,
                "grade_id": SENIOR,
                "role_ids": [str(suggested.id), str(extra.id)],
                **(reviewed if enabled else {}),
            },
        )

    assert response.status_code == 200, response.text
    rows = await db_async.scalars(
        select(UserRoleAssignment).where(
            UserRoleAssignment.user_id == uuid.UUID(response.json()["user_id"])
        )
    )
    from_job = {a.role_id: a.grade_template_id is not None for a in rows}
    assert from_job[suggested.id] is enabled
    assert from_job[extra.id] is False
    after_move = await _plan(async_client, admin, JUNIOR, account)
    group = "remove" if enabled else "review"
    assert [role["role_id"] for role in after_move[group]] == [str(suggested.id)]


@pytest.mark.parametrize("revision", [None, ""])
async def test_confirm_needs_the_revision_of_the_plan(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    revision: str | None,
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)
    response = await async_client.post(
        f"{BASE}/staff/{person.id}/job-roles",
        headers=admin,
        json={"grade_id": SENIOR, "add_role_ids": [str(role.id)]}
        | ({} if revision is None else {"revision": revision}),
    )
    assert response.status_code == (422 if revision is None else 409), response.text
    assert await _live(db_async, person) == []


async def test_add_staff_without_the_reviewed_ids_marks_no_role_as_given_by_the_job(
    async_client: httpx.AsyncClient, db_async: AsyncSession, admin: dict[str, str]
) -> None:
    if not await db_async.scalar(select(Role).where(Role.name == "staff")):
        await make_role_with_permission(db_async, "profile.read", role_name="staff")
    role = await _role(db_async)
    await _save(async_client, admin, SENIOR, role)
    account = await make_user(db_async)
    body = {
        "email": account.email,
        "department_id": DEPT,
        "grade_id": SENIOR,
        "role_ids": [str(role.id)],
    }
    unread = await async_client.post(
        "/api/v1/hr/org/staff",
        headers=admin,
        json=body | {"suggested_role_ids": [str(role.id)]},
    )
    assert unread.status_code == 409, unread.text
    response = await async_client.post("/api/v1/hr/org/staff", headers=admin, json=body)
    assert response.status_code == 200, response.text
    [given] = [a for a in await _live(db_async, account) if a.role_id == role.id]
    assert given.grade_template_id is None


@pytest.mark.parametrize("other_grant", [False, True])
async def test_ending_the_last_grant_closes_the_connection_to_the_app(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    other_grant: bool,
) -> None:
    role = await _role(db_async)
    person = await _person(db_async)
    await _save(async_client, admin, SENIOR, role)
    given = await _confirm(async_client, admin, person, SENIOR, add=(role.id,))
    assert given.status_code == 200, given.text
    if other_grant:
        db_async.add(
            UserRoleAssignment(
                user_id=person.id,
                role_id=role.id,
                scope=RoleAssignmentScope.SELF,
                organisation_id="gaa",
            )
        )
        await db_async.commit()
    await _save(async_client, admin, SENIOR, await _role(db_async))
    closed: list[uuid.UUID] = []

    async def close(
        _session: AsyncSession, *, user_id: uuid.UUID, role_id: uuid.UUID
    ) -> None:
        assert user_id == person.id
        closed.append(role_id)

    monkeypatch.setattr(app_connections, "close_for_role", close)
    [old] = (await _plan(async_client, admin, SENIOR, person))["remove"]
    ended = await _confirm(
        async_client, admin, person, SENIOR, remove=(old["assignment_id"],)
    )
    assert ended.status_code == 200, ended.text
    assert closed == ([] if other_grant else [role.id])


@pytest.mark.parametrize("change", ["removed", "ask_first", "manual"])
async def test_add_staff_checks_reviewed_roles_and_preserves_manual_choice(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    change: str,
) -> None:
    if not await db_async.scalar(select(Role).where(Role.name == "staff")):
        await make_role_with_permission(db_async, "profile.read", role_name="staff")
    role = await _role(db_async)
    account = await make_user(db_async)
    await _save(async_client, admin, SENIOR, role)
    before = await _plan(async_client, admin, SENIOR)
    if change == "removed":
        await _save(async_client, admin, SENIOR)
    elif change == "ask_first":
        await _save(async_client, admin, SENIOR, role, ask_first=True)
    response = await async_client.post(
        "/api/v1/hr/org/staff",
        headers=admin,
        json={
            "email": account.email,
            "department_id": DEPT,
            "grade_id": SENIOR,
            "role_ids": [str(role.id)],
            "suggested_role_ids": [] if change == "manual" else [str(role.id)],
            "suggestions_revision": before.get("revision", "old"),
        },
    )
    live = await _live(db_async, account)
    if change == "manual":
        assert response.status_code == 200, response.text
        [manual] = [a for a in live if a.role_id == role.id]
        assert manual.grade_template_id is None
    else:
        assert response.status_code == 409, response.text
        assert not live
        assert (
            await db_async.scalar(
                select(EmploymentRecord).where(EmploymentRecord.user_id == account.id)
            )
            is None
        )
