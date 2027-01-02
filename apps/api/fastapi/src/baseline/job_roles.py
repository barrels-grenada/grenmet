"""Roles that a job suggests (ADR-0055).

A job is a department's grade. A superuser chooses which roles it suggests; the
suggestion for one person is worked out each time it is read and never stored. Access
starts or ends only when a superuser confirms it, and each grant goes through
``auth.assignments`` with all of its checks. Saving a grade changes no role here, and
the free-text job title and the organisation chart are never read.
"""

import hashlib
import json
import logging
import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import TypedDict

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.audit.service import set_actor, stage_setup_entry
from src.auth import app_connections, assignments
from src.auth.delegation import permission_keys
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.organisation_scope import active_assignments
from src.auth.permissions import DECLARED_PERMISSIONS
from src.auth.policy import STAFF_ROLE
from src.auth.schemas import UserRoleAssignmentCreate
from src.auth.step_up import CONSOLE_ACCESS_KEY, is_console_role_name
from src.baseline import role_scope, setup_hooks
from src.baseline.models import GradeRoleTemplate
from src.baseline.organisation import CATALOGUE
from src.baseline.schemas import (
    HeldRole,
    JobMembershipRole,
    JobRole,
    JobRolesBlock,
    JobRolesConfirm,
    JobRolesConfirmed,
    JobRolesInput,
    JobRolesList,
    JobRolesPlan,
    JobRolesPublic,
    RoleReach,
    StaffAddInput,
)
from src.exceptions import AppException, NotFoundError
from src.organisations import grants, role_bundles
from src.staff.departments import GMS_DEPARTMENT_IDS
from src.staff.models import Department, EmploymentRecord, Grade, Organisation
from src.staff.service import employment_for
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

logger = logging.getLogger(__name__)


class _StarterLine(TypedDict, total=False):
    role: str
    membership_role: str
    ask_first: bool
    organisation_wide: bool


class _StarterJob(TypedDict):
    includes: list[str]
    lines: list[_StarterLine]


_PERMISSIONS = {p.key: p for p in DECLARED_PERMISSIONS}
#: A role with one of these is given by name, never suggested by a job: the Barrels
#: console, private HR records and the audit trail.
NEVER_SUGGESTED_KEYS = frozenset(
    {
        CONSOLE_ACCESS_KEY,
        "audit.entries.read",
        "audit.view_sensitive",
        "hr.document.read.restricted",
    }
)
#: The same for the organisation's member roles: who sent an anonymous report, and the
#: handling of footage requests or one person’s data.
NEVER_SUGGESTED_MEMBERSHIP_ROLES = frozenset(
    {
        "requests-footage",
        "requests-privacy",
        "safety-report-contacts",
        "safety-report-remover",
        "tenancies-person-export",
    }
)
#: Ready-made lists by unit of ``gaa-organisation.json`` and grade code. Each level of a
#: line of work includes the one below and adds its own. A job that is missing does not
#: belong to a ladder (ADR-0055, "Where a ladder does not fit"). ``organisation_wide`` is
#: the only way a job suggests more than its department: the storekeeper's stock serves
#: every department. No screen and no request can set it.
STARTERS: dict[str, dict[str, _StarterJob]] = json.loads(
    Path(__file__).with_name("gaa-job-roles.json").read_text()
)
_REACH = {
    RoleAssignmentScope.SELF: RoleReach.OWN,
    RoleAssignmentScope.DEPARTMENT: RoleReach.DEPARTMENT,
    RoleAssignmentScope.ALL: RoleReach.ORGANISATION,
}
STALE = "The job or roles changed since you opened this page."


@dataclass(frozen=True)
class _Lists:
    """The live lists of whole departments, so that an included job can be followed."""

    own: dict[str, list[GradeRoleTemplate]]
    labels: dict[str, str]
    active: set[str]
    #: Jobs that have or had a list. Unticking the last role is a choice too.
    chosen: frozenset[str]
    #: Job and role name: what the ready-made list gives for the whole organisation.
    organisation_wide: frozenset[tuple[str, str]]

    def includes(self, grade_id: str) -> list[str]:
        return [
            line.includes_grade_id
            for line in self.own.get(grade_id, [])
            if line.includes_grade_id is not None
        ]

    def configured(self, grade_id: str) -> bool:
        """Somebody chose this job's roles. The lowest level of a ladder counts, even
        with no roles of its own: moving down to it takes roles away."""
        return grade_id in self.chosen or any(
            line.includes_grade_id == grade_id
            for source, lines in self.own.items()
            if source in self.active
            for line in lines
        )

    def ladder(self, grade_id: str, *, active_only: bool = True) -> list[str]:
        """The job and every job it includes, nearest first. Never loops."""
        steps = [grade_id]
        for step in steps:  # grows while it is read
            steps.extend(
                i
                for i in self.includes(step)
                if i not in steps and (i in self.active or not active_only)
            )
        return steps

    def full(self, grade_id: str) -> list[GradeRoleTemplate]:
        """Each role once. The nearest job decides whether to ask first."""
        found: dict[uuid.UUID | str, GradeRoleTemplate] = {}
        for step in self.ladder(grade_id):
            for line in self.own.get(step, []):
                key = line.role_id or line.membership_role_key
                if key is not None:
                    found.setdefault(key, line)
        return list(found.values())

    def source(self, line: GradeRoleTemplate, grade_id: str) -> str | None:
        return None if line.grade_id == grade_id else self.labels[line.grade_id]

    def scope_of(
        self, line: GradeRoleTemplate, role: Role, bounded: frozenset[uuid.UUID]
    ) -> RoleAssignmentScope:
        """Where the role works when this line gives it: its department, unless the
        ready-made list says otherwise for the very job that names it."""
        scope = role_scope.scope_for(role, bounded)
        if (
            scope == RoleAssignmentScope.DEPARTMENT
            and (line.grade_id, role.name) in self.organisation_wide
        ):
            return RoleAssignmentScope.ALL
        return scope


@dataclass(frozen=True)
class _Job:
    grade: Grade
    department: Department
    lists: _Lists
    lines: list[GradeRoleTemplate]
    roles: dict[uuid.UUID, Role]
    workflow_role_ids: frozenset[uuid.UUID]

    def scope_of(self, line: GradeRoleTemplate, role: Role) -> RoleAssignmentScope:
        return self.lists.scope_of(line, role, self.workflow_role_ids)


def _high_risk_keys(role: Role) -> list[str]:
    """Keys that are not ordinary. A key no module declares counts as high risk:
    nobody has said what it opens."""
    return sorted(
        key
        for key in permission_keys(role)
        if key not in _PERMISSIONS or _PERMISSIONS[key].risk != "standard"
    )


def _may_be_suggested(role: Role) -> bool:
    return (
        role.name != STAFF_ROLE  # everyone gets it with their approval
        and not is_console_role_name(role.name)
        and not permission_keys(role) & NEVER_SUGGESTED_KEYS
    )


def _membership_role_may_be_suggested(role_key: str) -> bool:
    return (
        role_bundles.bundle_keys(role_key) is not None
        and role_key not in NEVER_SUGGESTED_MEMBERSHIP_ROLES
    )


def _shown(
    role: Role,
    scope: RoleAssignmentScope,
    *,
    ask_first: bool,
    bounded: frozenset[uuid.UUID],
    from_job: str | None = None,
) -> JobRole:
    risky = _high_risk_keys(role)
    wider = (
        scope == RoleAssignmentScope.ALL
        and role_scope.scope_for(role, bounded) != RoleAssignmentScope.ALL
    )
    return JobRole(
        role_id=role.id,
        name=role.name,
        description=role.description,
        reach=_REACH[scope],
        wider_than_department=wider,
        high_risk=bool(risky),
        high_risk_permissions=[
            _PERMISSIONS[key].description if key in _PERMISSIONS else key
            for key in risky
        ],
        ask_first=ask_first or bool(risky) or wider,
        from_job=from_job,
    )


def _covered_by(
    role: Role,
    scope: RoleAssignmentScope,
    others: Iterable[tuple[Role, RoleAssignmentScope]],
) -> list[str]:
    """The roles that allow strictly more, at least as widely: this one then adds
    nothing. Shown, never dropped: the wider role may be the one that is declined."""
    keys = permission_keys(role)
    return sorted(
        other.name
        for other, reach in others
        if keys < permission_keys(other)
        and (reach == scope or reach == RoleAssignmentScope.ALL)
    )


def _shown_membership(
    role_key: str, *, held: bool = False, from_job: str | None = None
) -> JobMembershipRole:
    label, description = role_bundles.BUNDLE_COPY.get(role_key, (role_key, ""))
    return JobMembershipRole(
        role_key=role_key,
        label=label,
        description=description,
        owner_only=any(
            _PERMISSIONS[key].grant_only
            for key in role_bundles.bundle_keys(role_key) or ()
        ),
        held=held,
        from_job=from_job,
    )


async def _roles(
    session: AsyncSession, role_ids: Iterable[uuid.UUID], *, lock: bool = False
) -> dict[uuid.UUID, Role]:
    query = (
        select(Role)
        .where(Role.id.in_(set(role_ids)))
        .options(selectinload(Role.permissions))
    )
    if lock:
        query = (
            query.order_by(Role.id)
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
    rows = await session.scalars(query)
    return {role.id: role for role in rows}


async def _lines(
    session: AsyncSession, grade_ids: Collection[str]
) -> list[GradeRoleTemplate]:
    rows = await session.scalars(
        select(GradeRoleTemplate)
        .where(
            GradeRoleTemplate.grade_id.in_(grade_ids),
            GradeRoleTemplate.retired_at.is_(None),
        )
        .order_by(GradeRoleTemplate.created_at, GradeRoleTemplate.id)
    )
    return list(rows)


async def _lists(
    session: AsyncSession, department_ids: Collection[str], *, lock: bool = False
) -> _Lists:
    query = (
        select(Grade.id, Grade.label, Grade.code, Grade.is_active, Department)
        .join(Department, Department.id == Grade.department_id)
        .where(Department.id.in_(department_ids))
    )
    if lock:
        query = query.order_by(Grade.id).with_for_update(read=True, of=Grade)
    grades = list(await session.execute(query))
    labels = {row.id: row.label for row in grades}
    own: dict[str, list[GradeRoleTemplate]] = {}
    for line in await _lines(session, labels):
        own.setdefault(line.grade_id, []).append(line)
    return _Lists(
        own=own,
        labels=labels,
        active={row.id for row in grades if row.is_active},
        chosen=frozenset(
            await session.scalars(
                select(GradeRoleTemplate.grade_id)
                .where(GradeRoleTemplate.grade_id.in_(labels))
                .distinct()
            )
        ),
        organisation_wide=frozenset(
            (row.id, line["role"])
            for row in grades
            if (job := starter(row.Department).get(row.code)) is not None
            for line in job["lines"]
            if "role" in line and line.get("organisation_wide")
        ),
    )


async def organisation_wide_role_ids(
    session: AsyncSession, grade_id: str
) -> set[uuid.UUID]:
    """The roles that this job suggests for the whole organisation although they could
    be limited to its department."""
    job = await _job(session, grade_id)
    return {
        role.id
        for line in job.lines
        if line.role_id is not None
        and _may_be_suggested(role := job.roles[line.role_id])
        and job.scope_of(line, role) == RoleAssignmentScope.ALL
        and role_scope.scope_for(role, job.workflow_role_ids) != RoleAssignmentScope.ALL
    }


async def _job(session: AsyncSession, grade_id: str, *, lock: bool = False) -> _Job:
    grade = await session.get(Grade, grade_id)
    if grade is None or not grade.is_active:
        raise NotFoundError("Job not found")
    department = await session.get(Department, grade.department_id)
    assert department is not None  # a foreign key of the grade
    lists = await _lists(session, [department.id], lock=lock)
    if grade_id not in lists.active:
        raise NotFoundError("Job not found")
    lines = lists.full(grade_id)
    roles = await _roles(
        session, [line.role_id for line in lines if line.role_id], lock=lock
    )
    return _Job(
        grade=grade,
        department=department,
        lists=lists,
        lines=[line for line in lines if line.role_id is None or line.role_id in roles],
        roles=roles,
        workflow_role_ids=await setup_hooks.scope_bound_role_ids(
            session, list(roles.values())
        ),
    )


async def read(session: AsyncSession, organisation_id: str) -> JobRolesList:
    """Every active job of an organisation with the roles it suggests."""
    if await session.get(Organisation, organisation_id) is None:
        raise NotFoundError("Organisation not found")
    grades = list(
        await session.scalars(
            select(Grade)
            .join(Department, Department.id == Grade.department_id)
            .where(
                Department.organisation_id == organisation_id, Grade.is_active.is_(True)
            )
            .order_by(Department.name, Grade.rank, Grade.label)
        )
    )
    departments = await session.scalars(
        select(Department).where(Department.organisation_id == organisation_id)
    )
    ready = {department.id: starter(department) for department in departments}
    lists = await _lists(session, ready)
    every = {
        role.id: role
        for role in await session.scalars(
            select(Role).options(selectinload(Role.permissions)).order_by(Role.name)
        )
    }
    bounded = await setup_hooks.scope_bound_role_ids(session, list(every.values()))

    def job(grade: Grade) -> JobRolesPublic:
        result = JobRolesPublic(
            grade_id=grade.id,
            grade_label=grade.label,
            department_id=grade.department_id,
            includes_grade_ids=lists.includes(grade.id),
            revision=_list_revision(lists.own.get(grade.id, [])),
            roles=[],
            membership_roles=[],
        )
        lines = lists.full(grade.id)
        reached = [
            (role, lists.scope_of(line, role, bounded))
            for line in lines
            if line.role_id is not None
            and _may_be_suggested(role := every[line.role_id])
        ]
        scopes = {role.id: scope for role, scope in reached}
        for line in lines:
            source = lists.source(line, grade.id)
            if line.membership_role_key is not None:
                (
                    result.included_membership_roles
                    if source
                    else result.membership_roles
                ).append(_shown_membership(line.membership_role_key, from_job=source))
            elif line.role_id in scopes:
                role = every[line.role_id]
                shown = _shown(
                    role,
                    scopes[role.id],
                    ask_first=line.ask_first,
                    bounded=bounded,
                    from_job=source,
                )
                shown.covered_by = _covered_by(role, scopes[role.id], reached)
                (result.included_roles if source else result.roles).append(shown)
        return result

    return JobRolesList(
        jobs=[job(grade) for grade in grades],
        choices=[
            _shown(
                role,
                role_scope.scope_for(role, bounded),
                ask_first=False,
                bounded=bounded,
            )
            for role in every.values()
            if _may_be_suggested(role)
        ],
        membership_choices=[
            _shown_membership(key)
            for key in role_bundles.ROLE_BUNDLES
            if _membership_role_may_be_suggested(key)
        ],
        starter_department_ids=sorted(
            {
                grade.department_id
                for grade in grades
                if grade.code in ready[grade.department_id]
                and any(ready[grade.department_id][grade.code].values())
                and not lists.own.get(grade.id)
            }
        ),
    )


async def save(
    session: AsyncSession, actor: User, grade_id: str, body: JobRolesInput
) -> None:
    """Replace the roles a job suggests. Nobody's access changes. Flushes only."""
    # The lock keeps two saves of one job apart.
    grade = await session.scalar(
        select(Grade).where(Grade.id == grade_id).with_for_update()
    )
    if grade is None or not grade.is_active:
        raise NotFoundError("Job not found")
    department = await session.get(Department, grade.department_id)
    assert department is not None  # a foreign key of the grade
    lists = await _lists(session, [department.id])
    before = lists.own.get(grade_id, [])
    if body.revision is not None and body.revision != _list_revision(before):
        raise AppException("This list changed. Reload and check your choices.", 409)
    wanted = {line.role_id: line.ask_first for line in body.roles}
    roles = await _roles(session, wanted)
    if len(roles) != len(wanted):
        raise NotFoundError("Role not found")
    refused = sorted(r.name for r in roles.values() if not _may_be_suggested(r)) + [
        key
        for key in body.membership_role_keys
        if not _membership_role_may_be_suggested(key)
    ]
    if refused:
        raise AppException(
            f"A job cannot suggest these roles; give them by name: {', '.join(refused)}",
            400,
        )
    below = set(body.includes_grade_ids)
    existing = set(lists.includes(grade_id))
    if below - lists.active - existing or any(
        grade_id in lists.ladder(i, active_only=False) for i in below
    ):
        raise AppException(
            "A job can include another job of its department that does not include it",
            400,
        )
    now = utc_now()
    keep_keys = set(body.membership_role_keys)
    kept: list[GradeRoleTemplate] = []
    for line in before:
        if line.role_id is not None:
            stays = wanted.get(line.role_id) == line.ask_first
        elif line.membership_role_key is not None:
            stays = line.membership_role_key in keep_keys
        else:
            stays = line.includes_grade_id in below
        if stays:
            kept.append(line)
        else:
            line.retired_at = now
    # The retired lines leave the unique index before their successors enter it.
    await session.flush()
    have = {line.role_id for line in kept} | {line.membership_role_key for line in kept}
    session.add_all(
        GradeRoleTemplate(grade_id=grade_id, role_id=role_id, ask_first=ask_first)
        for role_id, ask_first in wanted.items()
        if role_id not in have
    )
    session.add_all(
        GradeRoleTemplate(grade_id=grade_id, membership_role_key=key, ask_first=True)
        for key in sorted(keep_keys)
        if key not in have
    )
    session.add_all(
        GradeRoleTemplate(grade_id=grade_id, includes_grade_id=other)
        for other in sorted(below - {line.includes_grade_id for line in kept})
    )
    await session.flush()
    old_roles = await _roles(session, [line.role_id for line in before if line.role_id])
    stage_setup_entry(
        session,
        actor_id=actor.id,
        organisation_id=department.organisation_id,
        action="job.roles",
        details={
            "grade_id": grade_id,
            "before": sorted(
                [old_roles[line.role_id].name for line in before if line.role_id]
                + [k for line in before if (k := line.membership_role_key)]
            ),
            "after": sorted([r.name for r in roles.values()] + list(keep_keys)),
            "included_before": lists.includes(grade_id),
            "included_after": sorted(below),
            "ask_first": sorted(roles[i].name for i, first in wanted.items() if first),
        },
    )


def starter(department: Department) -> dict[str, _StarterJob]:
    """The ready-made list of a department by grade code; empty when there is none."""
    if department.organisation_id != "gaa":
        return {}
    if department.id in GMS_DEPARTMENT_IDS:
        return STARTERS["gms"]
    for unit in CATALOGUE.units:
        if department.id == unit.id or department.name == unit.name:
            return STARTERS.get(unit.id, {})
    return {}


async def use_starter(session: AsyncSession, actor: User, department_id: str) -> None:
    """Fill the jobs of a department that have no roles yet from its ready-made list.
    A job that already has roles is left as it is. Flushes only."""
    department = await session.get(Department, department_id)
    ready = starter(department) if department is not None else {}
    if not ready:
        raise NotFoundError("There is no ready-made list for this department")
    grades = list(
        await session.scalars(
            select(Grade)
            .where(Grade.department_id == department_id, Grade.is_active.is_(True))
            .order_by(Grade.id)
        )
    )
    filled = {line.grade_id for line in await _lines(session, [g.id for g in grades])}
    role_ids = {role.name: role.id for role in await session.scalars(select(Role))}
    by_code = {grade.code: grade.id for grade in grades}
    for grade in grades:
        job = ready.get(grade.code)
        if job is None or not any(job.values()) or grade.id in filled:
            continue
        lines = job["lines"]
        below = list(job["includes"])
        for code in below:  # grows while it is read
            if code not in by_code and code in ready:
                below.extend(ready[code]["includes"])  # a level not used here
        missing = [
            line["role"]
            for line in lines
            if "role" in line and line["role"] not in role_ids
        ]
        if missing:
            raise AppException(
                f"These roles do not exist here: {', '.join(missing)}", 409
            )
        await save(
            session,
            actor,
            grade.id,
            JobRolesInput.model_validate(
                {
                    "roles": [
                        {
                            "role_id": role_ids[line["role"]],
                            "ask_first": line.get("ask_first", False),
                        }
                        for line in lines
                        if "role" in line
                    ],
                    "membership_role_keys": [
                        line["membership_role"]
                        for line in lines
                        if "membership_role" in line
                    ],
                    "includes_grade_ids": [by_code[c] for c in below if c in by_code],
                }
            ),
        )


def _too_wide(assignment: UserRoleAssignment, scope: RoleAssignmentScope) -> bool:
    """Does this live assignment work further than the job would give the role?"""
    return (
        assignment.scope == RoleAssignmentScope.ALL and scope != RoleAssignmentScope.ALL
    )


def _ends_of(
    replaced: Sequence[UserRoleAssignment],
) -> dict[uuid.UUID, datetime | None]:
    """When the narrower role must end: with the last of the wider ones it replaces, so
    that access given for a time never becomes permanent. ``None`` when one has no
    date; a role that replaces nothing is missing."""
    ends: dict[uuid.UUID, datetime | None] = {}
    for role_id in {a.role_id for a in replaced}:
        dates = [a.effective_to for a in replaced if a.role_id == role_id]
        known = [date for date in dates if date is not None]
        ends[role_id] = max(known) if len(known) == len(dates) else None
    return ends


def _lasts(
    assignment: UserRoleAssignment, ends: dict[uuid.UUID, datetime | None]
) -> bool:
    """Does this live assignment last as long as the wider one that ends now? If not,
    ending that one would take the role away early."""
    if assignment.role_id not in ends or assignment.effective_to is None:
        return True
    end = ends[assignment.role_id]
    return end is not None and assignment.effective_to >= end


def _covers(
    assignment: UserRoleAssignment, scope: RoleAssignmentScope, department_id: str
) -> bool:
    """Does this live assignment already give what the job would give?"""
    if assignment.scope == RoleAssignmentScope.ALL:
        return True
    return assignment.scope == scope and (
        scope != RoleAssignmentScope.DEPARTMENT
        or assignment.department_id == department_id
    )


async def plan(
    session: AsyncSession, actor: User, grade_id: str, user_id: uuid.UUID | None
) -> JobRolesPlan:
    """What a job suggests: for a new person, or for ``user_id`` as they are now.

    ``grade_id`` may be a job the person does not have yet, so that a change can be
    seen before it is saved. Reads only."""
    return await _plan(session, actor, await _job(session, grade_id), user_id)


async def _plan(
    session: AsyncSession, actor: User, job: _Job, user_id: uuid.UUID | None
) -> JobRolesPlan:
    grade_id = job.grade.id
    suggested = [
        (role, job.scope_of(line, role), line)
        for line in job.lines
        if line.role_id is not None
        and _may_be_suggested(role := job.roles[line.role_id])
    ]
    result = JobRolesPlan(
        grade_id=job.grade.id,
        grade_label=job.lists.labels[grade_id],
        department_id=job.department.id,
        configured=job.lists.configured(grade_id),
    )
    held_membership: set[str] = set()
    live: list[UserRoleAssignment] = []
    ends: dict[uuid.UUID, datetime | None] = {}
    if user_id is not None:
        person = await session.get(User, user_id)
        if person is None:
            raise NotFoundError("Person not found")
        employment = await employment_for(session, user_id)
        if employment is not None and (
            employment.organisation_id != job.department.organisation_id
        ):
            raise AppException("This job is in another organisation", 400)
        result.blocked = _blocked(actor, person, employment)
        if result.blocked is not None:
            return result
        assert employment is not None  # _blocked answers for no employment
        live = [
            a
            for a in await active_assignments(session, user_id)
            if a.organisation_id == job.department.organisation_id
        ]
        held_roles = await _roles(session, [a.role_id for a in live])
        live = [a for a in live if held_roles[a.role_id].name != STAFF_ROLE]
        held_bounded = await setup_hooks.scope_bound_role_ids(
            session, list(held_roles.values())
        )
        ask = {line.role_id: line.ask_first for line in job.lines}

        def held(assignment: UserRoleAssignment) -> HeldRole:
            shown = _shown(
                held_roles[assignment.role_id],
                assignment.scope,
                ask_first=ask.get(assignment.role_id, False),
                bounded=held_bounded,
            )
            return HeldRole(
                assignment_id=assignment.id,
                **shown.model_copy(
                    update={"ends_at": assignment.effective_to}
                ).model_dump(),
            )

        if employment.department_id != job.department.id:
            # Saving the move ends every role but the ordinary staff one.
            result.ends_with_move = [held(a) for a in live]
            live = []
        in_list = {role.id: scope for role, scope, _ in suggested}
        ending: list[UserRoleAssignment] = []
        for assignment in sorted(live, key=lambda a: a.id):
            wanted = in_list.get(assignment.role_id)
            if wanted is not None and not _too_wide(assignment, wanted):
                result.keep.append(held(assignment))
            elif result.configured and assignment.grade_template_id is not None:
                result.remove.append(held(assignment))
                ending.append(assignment)
            else:
                result.review.append(held(assignment))
        # A role that ends no longer covers the narrower one this job gives instead.
        live = [a for a in live if a not in ending]
        ends = _ends_of([a for a in ending if a.role_id in in_list])
        held_membership = await grants.held_role_keys(
            session, organisation_id=job.department.organisation_id, user_id=user_id
        )
    reached = [(role, scope) for role, scope, _ in suggested]
    result.add = [
        _shown(
            role,
            scope,
            ask_first=line.ask_first,
            bounded=job.workflow_role_ids,
            from_job=job.lists.source(line, grade_id),
        ).model_copy(
            update={
                "covered_by": _covered_by(role, scope, reached),
                "ends_at": ends.get(role.id),
            }
        )
        for role, scope, line in suggested
        if not any(
            a.role_id == role.id
            and _covers(a, scope, job.department.id)
            and _lasts(a, ends)
            for a in live
        )
    ]
    result.membership_roles = [
        _shown_membership(
            key,
            held=key in held_membership,
            from_job=job.lists.source(line, grade_id),
        )
        for line in job.lines
        if (key := line.membership_role_key) is not None
    ]
    result.revision = _revision(
        [
            result.model_dump(mode="json", exclude={"revision"}),
            [
                (str(line.id), sorted(permission_keys(role)))
                for role, _, line in suggested
            ],
        ]
    )
    return result


def _revision(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:24]


def _list_revision(lines: Sequence[GradeRoleTemplate]) -> str:
    return _revision(sorted(str(line.id) for line in lines))


async def reviewed_staff_lines(
    session: AsyncSession, actor: User, body: StaffAddInput
) -> dict[uuid.UUID, uuid.UUID]:
    """Check the plan and keep provenance only for reviewed suggestions."""
    try:
        job = await _job(session, body.grade_id, lock=True)
    except NotFoundError as error:
        raise AppException(STALE, 409) from error
    proposal = await _plan(session, actor, job, None)
    selected = set(body.suggested_role_ids or ())
    available = {role.role_id for role in proposal.add}
    if body.suggestions_revision != proposal.revision:
        raise AppException(STALE, 409)
    if not selected <= (available & set(body.role_ids)):
        raise AppException(STALE, 409)
    return {
        line.role_id: line.id
        for line in job.lines
        if line.role_id is not None and line.role_id in selected
    }


def _blocked(
    actor: User, person: User, employment: EmploymentRecord | None
) -> JobRolesBlock | None:
    if person.is_superuser:
        return JobRolesBlock.PLATFORM_ACCOUNT
    if actor.id == person.id:
        return JobRolesBlock.OWN_ACCESS
    if not person.is_active or employment is None:
        return JobRolesBlock.NOT_EMPLOYED
    return None if employment.is_live(local_today()) else JobRolesBlock.NOT_EMPLOYED


_BLOCKED_MESSAGES = {
    JobRolesBlock.PLATFORM_ACCOUNT: (
        "This is a platform account; it has no roles from a job",
        409,
    ),
    JobRolesBlock.OWN_ACCESS: ("Another administrator must confirm your roles", 403),
    JobRolesBlock.NOT_EMPLOYED: ("This person is not employed here now", 409),
}


async def confirm(
    session: AsyncSession, actor: User, user_id: uuid.UUID, body: JobRolesConfirm
) -> JobRolesConfirmed:
    """Give and end exactly the roles that were chosen, or nothing at all. Flushes only.

    The plan is worked out again under the person's lock: a job that changed, a role that
    is no longer suggested, or one that somebody else already changed refuses it all."""
    person = await session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if person is None:
        raise NotFoundError("Person not found")
    employment = await session.scalar(
        select(EmploymentRecord)
        .where(EmploymentRecord.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    blocked = _blocked(actor, person, employment)
    if blocked is not None:
        raise AppException(*_BLOCKED_MESSAGES[blocked])
    assert employment is not None  # _blocked answers for no employment
    if employment.grade_id != body.grade_id:
        raise AppException(STALE, 409)
    try:
        job = await _job(session, body.grade_id, lock=True)
    except NotFoundError as error:
        raise AppException(STALE, 409) from error
    now_plan = await _plan(session, actor, job, user_id)
    if body.revision != now_plan.revision:
        raise AppException(STALE, 409)
    add = {role.role_id: role for role in now_plan.add}
    remove = {role.assignment_id: role for role in now_plan.remove}
    if not (
        set(body.add_role_ids) <= add.keys()
        and set(body.remove_assignment_ids) <= remove.keys()
    ):
        raise AppException(STALE, 409)
    set_actor(session, actor.id)
    lines = {line.role_id: line.id for line in job.lines}
    scopes = {reach: scope for scope, reach in _REACH.items()}
    now = utc_now()
    removed = [remove[i] for i in dict.fromkeys(body.remove_assignment_ids)]
    for held_role in removed:
        assignment = await session.get(UserRoleAssignment, held_role.assignment_id)
        assert assignment is not None  # the plan just read it
        await assignments.end_assignment(session, assignment, now)
    added = [add[i] for i in dict.fromkeys(body.add_role_ids)]
    for role in added:
        scope = scopes[role.reach]
        await assignments.create_user_role_assignment(
            session=session,
            assignment_in=UserRoleAssignmentCreate(
                user_id=user_id,
                role_id=role.role_id,
                scope=scope,
                department_id=employment.department_id
                if scope == RoleAssignmentScope.DEPARTMENT
                else None,
                organisation_id=employment.organisation_id,
                effective_to=role.ends_at,
            ),
            current_user=actor,
            commit=False,
            grade_template_id=lines[role.role_id],
        )
    still_held = {a.role_id for a in await active_assignments(session, user_id)}
    for role_id in {role.role_id for role in removed} - still_held:
        await app_connections.close_for_role(session, user_id=user_id, role_id=role_id)
    given = await _roles(session, [role.role_id for role in added])
    stage_setup_entry(
        session,
        actor_id=actor.id,
        subject_id=user_id,
        organisation_id=employment.organisation_id,
        action="staff.job_roles",
        details={
            "grade_id": body.grade_id,
            # The keys of that moment: a role can be widened later.
            "added": {r.name: sorted(permission_keys(r)) for r in given.values()},
            "organisation_wide": sorted(
                role.name for role in added if role.wider_than_department
            ),
            "removed": [role.name for role in removed],
        },
    )
    logger.info(
        "job roles confirmed",
        extra={"actor_id": str(actor.id), "subject_id": str(user_id)},
    )
    return JobRolesConfirmed(
        added=[role.name for role in added], removed=[role.name for role in removed]
    )


async def role_ids_of(
    session: AsyncSession, assignment_ids: Sequence[uuid.UUID]
) -> list[uuid.UUID]:
    """The roles behind these assignments, for the console step-up check."""
    return list(
        await session.scalars(
            select(UserRoleAssignment.role_id).where(
                UserRoleAssignment.id.in_(assignment_ids)
            )
        )
    )
