"""``policy.can`` answers exactly what the checks that delegate to it answered (ADR-0080, S1).

The ``legacy_*`` functions below are the bodies those checks had before they
delegated, copied unchanged. The matrix runs every kind of holder against every
kind of key, organisation and target, and requires the same answer from the
current function and from the legacy copy. A difference here is a change in who
may do what, which slice S1 must not make.
"""

from __future__ import annotations

import itertools
import uuid
from datetime import timedelta
from typing import cast

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import organisation_scope
from src.auth.access import effective_roles
from src.auth.eligibility import has_effective_permission
from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import PERMISSIONS, SCOPE_BOUNDED_KEYS
from src.auth.policy import (
    AccessScope,
    _active_assignments,
    _assignment_allows_target,
    can,
    can_act_on_user,
    has_permission,
    is_organisation_bound,
)
from src.exceptions import AppException
from src.staff.models import EmploymentStatus, Organisation
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "timesheet.approve"
OTHER_KEY = "leave.request.action"
ORGANISATION_KEY = "bookings.agenda.read"


def legacy_has_permission(user: User, key: str) -> bool:
    if is_organisation_bound(user=user, permission_key=key):
        return False
    if user.is_superuser:
        return True
    wanted = key.strip().lower()
    return any(
        permission.key.lower() == wanted
        for role in user.roles
        for permission in role.permissions
    )


async def legacy_has_effective_permission(
    session: AsyncSession, user: User, key: str
) -> bool:
    if is_organisation_bound(user=user, permission_key=key):
        return False
    if user.is_superuser:
        return True
    wanted = key.strip().lower()
    roles = await effective_roles(session, user)
    if wanted not in SCOPE_BOUNDED_KEYS:
        # #4255: an organisation-wide key needs a live ALL assignment, or a role the
        # person never had an assignment for. Written from the assignment rows, not
        # from ``org_wide_roles``, so the reference does not check itself.
        now = utc_now()
        rows = (
            await session.execute(
                select(
                    UserRoleAssignment.role_id,
                    UserRoleAssignment.scope,
                    UserRoleAssignment.effective_from,
                    UserRoleAssignment.effective_to,
                ).where(UserRoleAssignment.user_id == user.id)
            )
        ).all()
        ever = {row.role_id for row in rows}
        live_all = {
            row.role_id
            for row in rows
            if row.scope == RoleAssignmentScope.ALL
            and row.effective_from <= now
            and (row.effective_to is None or row.effective_to > now)
        }
        roles = [r for r in roles if r.id in live_all or r.id not in ever]
    return any(
        permission.key.lower() == wanted
        for role in roles
        for permission in role.permissions
    )


async def legacy_can_act_on_user(
    session: AsyncSession,
    user: User,
    target_user_id: uuid.UUID,
    key: str,
    allow_self: bool,
) -> bool:
    if is_organisation_bound(user=user, permission_key=key):
        return False
    if user.is_superuser:
        return True
    if not legacy_has_permission(user, key):
        return False
    if allow_self and user.id == target_user_id:
        return True
    role_ids = {
        role.id
        for role in user.roles
        if any(p.key.lower() == key.lower() for p in role.permissions)
    }
    if not role_ids:
        return False
    assignments = [
        a
        for a in await _active_assignments(session=session, user_id=user.id)
        if a.role_id in role_ids
    ]
    return await _assignment_allows_target(
        session=session,
        assignments=assignments,
        current_user_id=user.id,
        target_user_id=target_user_id,
    )


async def legacy_require_organisation_permission(
    session: AsyncSession,
    actor: User,
    organisation_id: str,
    key: str,
    department_id: str | None,
) -> bool:
    if actor.is_superuser:
        return True
    roles = {
        role.id
        for role in actor.roles
        if any(p.key.lower() == key.lower() for p in role.permissions)
    }
    for a in await _active_assignments(session=session, user_id=actor.id):
        if a.organisation_id != organisation_id or a.role_id not in roles:
            continue
        if a.scope == RoleAssignmentScope.ALL:
            return True
        if (
            department_id
            and a.scope == RoleAssignmentScope.DEPARTMENT
            and a.department_id == department_id
        ):
            return True
    return False


async def _people(session: AsyncSession) -> dict[str, User]:
    """One holder of each kind, all in organisation ``gaa``."""
    dept_a = await make_department(session, "can_dept_a")
    dept_b = await make_department(session, "can_dept_b")
    role, _ = await make_role_with_permission(session, KEY, ORGANISATION_KEY)
    other_role, _ = await make_role_with_permission(session, OTHER_KEY)
    people: dict[str, User] = {"superuser": await make_user(session, superuser=True)}
    people["nobody"] = await make_user(session)
    for name, scope, department in (
        ("all", RoleAssignmentScope.ALL, None),
        ("department_a", RoleAssignmentScope.DEPARTMENT, dept_a.id),
        ("department_b", RoleAssignmentScope.DEPARTMENT, dept_b.id),
        ("self", RoleAssignmentScope.SELF, None),
    ):
        person = await make_user(session)
        await make_employee(session, user=person, department_id=dept_a.id)
        await assign_role(
            session, user=person, role=role, scope=scope, department_id=department
        )
        people[name] = person
    wrong_key = await make_user(session)
    await assign_role(
        session, user=wrong_key, role=other_role, scope=RoleAssignmentScope.ALL
    )
    people["wrong_key"] = wrong_key
    # Holds the key in another organisation only.
    if await session.get(Organisation, "other-org") is None:
        session.add(Organisation(id="other-org", code="OTHER", name="Other employer"))
        await session.commit()
    elsewhere = await make_user(session)
    await assign_role(
        session,
        user=elsewhere,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="other-org",
    )
    people["other_organisation"] = elsewhere
    # Targets, not holders.
    in_a = await make_user(session)
    await make_employee(session, user=in_a, department_id=dept_a.id)
    in_b = await make_user(session)
    await make_employee(session, user=in_b, department_id=dept_b.id)
    people["target_in_a"] = in_a
    people["target_in_b"] = in_b
    return people


async def test_the_plain_global_question_matches(db_async: AsyncSession) -> None:
    people = await _people(db_async)
    holders = [p for name, p in people.items() if not name.startswith("target")]
    seen: set[bool] = set()
    for person, key in itertools.product(
        holders, (KEY, OTHER_KEY, ORGANISATION_KEY, f" {KEY.upper()} ")
    ):
        seen.add(legacy_has_permission(person, key))
        assert has_permission(current_user=person, permission_key=key) == (
            legacy_has_permission(person, key)
        )
        assert await can(db_async, person, key) == legacy_has_permission(person, key)
        assert await has_effective_permission(
            session=db_async, user=person, permission_key=key
        ) == await legacy_has_effective_permission(db_async, person, key)
        assert await can(
            db_async, person, key, role_source="effective"
        ) == await legacy_has_effective_permission(db_async, person, key)
    assert seen == {True, False}, "the matrix must contain both answers"


async def test_acting_on_a_person_matches(db_async: AsyncSession) -> None:
    people = await _people(db_async)
    holders = [p for name, p in people.items() if not name.startswith("target")]
    targets = [people["target_in_a"], people["target_in_b"], people["nobody"]]
    seen: set[bool] = set()
    for person, target, key, allow_self in itertools.product(
        holders,
        [*targets, people["self"]],
        (KEY, OTHER_KEY, ORGANISATION_KEY),
        (False, True),
    ):
        expected = await legacy_can_act_on_user(
            db_async, person, target.id, key, allow_self
        )
        seen.add(expected)
        assert (
            await can_act_on_user(
                session=db_async,
                current_user=person,
                target_user_id=target.id,
                permission_key=key,
                allow_self=allow_self,
            )
            == expected
        )
        assert (
            await can(
                db_async,
                person,
                key,
                scope=AccessScope(target_user_id=target.id, allow_self=allow_self),
            )
            == expected
        )
    assert seen == {True, False}, "the matrix must contain both answers"


#: (holder, target, allow_self) -> answer for KEY, written out so that a change
#: in the legacy copy and in ``can`` together cannot move it unnoticed.
ACT_ON_USER_PINNED = {
    ("superuser", "target_in_a", False): True,
    ("superuser", "target_in_b", False): True,
    ("superuser", "nobody", False): True,
    ("all", "target_in_a", False): True,
    ("all", "target_in_b", False): True,
    ("all", "nobody", False): False,
    ("department_a", "target_in_a", False): True,
    ("department_a", "target_in_b", False): False,
    ("department_b", "target_in_a", False): False,
    ("department_b", "target_in_b", False): True,
    ("self", "target_in_a", False): False,
    ("self", "target_in_b", False): False,
    ("self", "self", False): True,
    ("self", "self", True): True,
    ("wrong_key", "target_in_a", False): False,
    ("other_organisation", "target_in_a", False): False,
    ("nobody", "target_in_a", False): False,
}


async def test_acting_on_a_person_has_pinned_answers(db_async: AsyncSession) -> None:
    people = await _people(db_async)
    for (holder, target, allow_self), expected in ACT_ON_USER_PINNED.items():
        target_user = people[holder if target == "self" else target]
        assert (
            await can_act_on_user(
                session=db_async,
                current_user=people[holder],
                target_user_id=target_user.id,
                permission_key=KEY,
                allow_self=allow_self,
            )
            is expected
        ), (holder, target, allow_self)
        assert (
            await can(
                db_async,
                people[holder],
                KEY,
                scope=AccessScope(target_user_id=target_user.id, allow_self=allow_self),
            )
            is expected
        ), (holder, target, allow_self)


async def test_an_organisation_scoped_question_matches(db_async: AsyncSession) -> None:
    people = await _people(db_async)
    holders = [p for name, p in people.items() if not name.startswith("target")]
    seen: set[bool] = set()
    for person, organisation, key, department in itertools.product(
        holders,
        ("gaa", "other-org", "unknown"),
        (KEY, OTHER_KEY, ORGANISATION_KEY),
        (None, "can_dept_a", "can_dept_b", ""),
    ):
        expected = await legacy_require_organisation_permission(
            db_async, person, organisation, key, department
        )
        seen.add(expected)
        assert (
            await can(
                db_async,
                person,
                key,
                organisation=organisation,
                scope=AccessScope(department_id=department),
            )
            == expected
        )
        try:
            await organisation_scope.require_organisation_permission(
                db_async, person, organisation, key, department
            )
            allowed = True
        except AppException as refused:
            refused_status = refused.status_code
            refused_message = refused.message
            allowed = False
            assert refused_status == 403
            assert refused_message == "Insufficient scope for this organisation"
        assert allowed == expected
    assert seen == {True, False}, "the matrix must contain both answers"


async def test_impossible_questions_are_refused_not_guessed(
    db_async: AsyncSession,
) -> None:
    person = await make_user(db_async)
    with pytest.raises(ValueError, match="needs an organisation"):
        await can(db_async, person, KEY, scope=AccessScope(department_id="d"))
    with pytest.raises(ValueError, match="exclusive"):
        await can(
            db_async,
            person,
            KEY,
            organisation="gaa",
            scope=AccessScope(target_user_id=uuid.uuid4()),
        )
    with pytest.raises(ValueError, match="plain global question"):
        await can(db_async, person, KEY, organisation="gaa", role_source="effective")


async def test_a_question_that_lost_its_organisation_is_refused(
    db_async: AsyncSession,
) -> None:
    """An organisation question with no organisation must not become the global one."""
    people = await _people(db_async)
    holder = people["all"]
    assert await can(db_async, holder, KEY) is True
    assert await can(db_async, holder, KEY, scope=AccessScope()) is False
    assert await can(db_async, holder, KEY, scope=AccessScope(allow_self=True)) is False
    assert await can(db_async, people["superuser"], KEY, scope=AccessScope()) is False
    with pytest.raises(AppException) as refused:
        await organisation_scope.require_organisation_permission(
            db_async,
            holder,
            cast("str", None),
            KEY,
        )
    assert refused.value.status_code == 403
    # A department id with no organisation is the same lost question: 403, not a
    # ValueError (a 500). ``can`` itself still refuses it loudly (#3318).
    with pytest.raises(AppException) as no_organisation:
        await organisation_scope.require_organisation_permission(
            db_async, holder, cast("str", None), KEY, "can_dept_a"
        )
    assert no_organisation.value.status_code == 403


async def test_holders_whose_employment_ended_match(db_async: AsyncSession) -> None:
    """Ended, non-active or lapsed employment drops the assignment in every answer."""
    today = local_today()
    dept = await make_department(db_async, "can_dept_ended")
    role, _ = await make_role_with_permission(db_async, KEY)
    target = await make_user(db_async)
    await make_employee(db_async, user=target, department_id=dept.id)
    holders: list[User] = []
    for status, end_date in (
        (EmploymentStatus.ACTIVE, None),
        (EmploymentStatus.INACTIVE, None),
        (EmploymentStatus.TERMINATED, None),
        (EmploymentStatus.ACTIVE, today - timedelta(days=3)),
        (EmploymentStatus.ACTIVE, today + timedelta(days=3)),
    ):
        person = await make_user(db_async)
        record = await make_employee(db_async, user=person, department_id=dept.id)
        record.status = status
        record.end_date = end_date
        db_async.add(record)
        await db_async.commit()
        await assign_role(
            db_async, user=person, role=role, scope=RoleAssignmentScope.ALL
        )
        holders.append(person)
    deactivated = await make_user(db_async)
    await make_employee(db_async, user=deactivated, department_id=dept.id)
    await assign_role(
        db_async, user=deactivated, role=role, scope=RoleAssignmentScope.ALL
    )
    deactivated.is_active = False
    db_async.add(deactivated)
    await db_async.commit()
    holders.append(deactivated)

    answers: list[bool] = []
    for person in holders:
        expected_org = await legacy_require_organisation_permission(
            db_async, person, "gaa", KEY, None
        )
        expected_act = await legacy_can_act_on_user(
            db_async, person, target.id, KEY, False
        )
        answers.append(expected_org)
        assert (
            await can(db_async, person, KEY, organisation="gaa", scope=AccessScope())
            == expected_org
        )
        assert (
            await can(
                db_async, person, KEY, scope=AccessScope(target_user_id=target.id)
            )
            == expected_act
        )
    # Only the live holders (active, and an end date still ahead) are admitted.
    assert answers == [True, False, False, False, True, False]


async def test_a_key_outside_the_active_catalogue_matches(
    db_async: AsyncSession,
) -> None:
    """The legacy checks never consulted the catalogue, so neither does ``can``."""
    retired = "retired.module.read"
    assert retired not in {p.key for p in PERMISSIONS}
    role, _ = await make_role_with_permission(db_async, retired)
    holder = await make_user(db_async)
    await assign_role(db_async, user=holder, role=role, scope=RoleAssignmentScope.ALL)
    nobody = await make_user(db_async)
    for person in (holder, nobody, await make_user(db_async, superuser=True)):
        assert await can(db_async, person, retired) == legacy_has_permission(
            person, retired
        )
        assert await can(
            db_async, person, retired, organisation="gaa"
        ) == await legacy_require_organisation_permission(
            db_async, person, "gaa", retired, None
        )
