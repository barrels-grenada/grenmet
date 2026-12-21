"""Create-once business bootstrap. Call inside one database transaction."""

import secrets
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from src.auth import usernames
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.utils import get_password_hash
from src.baseline import setup_hooks
from src.baseline.models import ApprovalPolicy
from src.setup_steps import SetupStep
from src.staff.departments import GMS_DEPARTMENT_IDS
from src.staff.models import Department, EmploymentRecord, Grade, StaffCredential

KEY = "gaa-gms-production-v1"


def _by_username(session: Session, username: str) -> User | None:
    """The account with this username ignoring case (``username`` is lower-case)."""
    return (
        session.execute(select(User).where(func.lower(User.username) == username))
        .scalars()
        .first()
    )


def _by_email(session: Session, email: str) -> User | None:
    """The account with this address ignoring case (``email`` is lower-case)."""
    return (
        session.execute(select(User).where(func.lower(User.email) == email))
        .scalars()
        .first()
    )


def seed_baseline(
    session: Session, profile: dict[str, Any], *, apply: bool = False
) -> dict[str, Any]:
    # The roster is HR staff and this seed runs once, so it refuses before any
    # write rather than marking itself done without HR's approval workflows.
    workflows = setup_hooks.department_workflows()
    if workflows is None:
        raise ValueError(
            "HR department workflows are not registered: import src.database first"
        )
    if apply:
        session.execute(text("SELECT pg_advisory_xact_lock(73190506)"))
    if session.get(SetupStep, KEY):
        return {"status": "already_initialised", "changes": []}
    # The stored form of a username (#2693): trimmed and lower-cased, as every other
    # create path stores it. The database refuses outer whitespace. An account from
    # before the username rules can hold capitals, so existing rows are found and
    # compared ignoring case: the roster's own account is never a "conflict".
    people = [
        {**person, "username": usernames.normalise(person["username"])}
        for person in profile["people"]
    ]
    if len({p["username"] for p in people}) != len(people):
        raise ValueError("Duplicate roster usernames")
    grade_specs = {g["code"]: g for g in profile["grades"]}
    if any(p["grade"] not in grade_specs for p in people):
        raise ValueError("Unknown roster grade")
    if "ewhint" not in {p["username"] for p in people}:
        raise ValueError("Approved administrator ewhint is missing")
    roles = {r.name: r for r in session.execute(select(Role)).scalars().all()}
    required = {
        "staff",
        "hr-supervisor",
        "hr-recorder",
        "management",
        "cap-author",
        "cap-approver",
        "cap-publisher",
    }
    if required - roles.keys():
        raise ValueError("Run initial_data.py first; required roles are missing")
    changes = [
        f"Staff credential and draft onboarding: {p['username']}" for p in people
    ]
    for person in people:
        email = f"{person['username']}@weather.gd"
        existing_email = _by_email(session, email)
        existing_name = _by_username(session, person["username"])
        if existing_name and existing_name.email.lower() != email:
            raise ValueError(f"Username conflict: {person['username']}")
        if existing_email and (
            existing_email.username.lower() != person["username"]
            or existing_email.is_superuser != (person["username"] == "ewhint")
        ):
            raise ValueError(f"Account conflict requires review: {person['username']}")
    dept_id = profile["department"]["code"].lower()
    if dept_id == "gms":
        matches = [
            key for key in sorted(GMS_DEPARTMENT_IDS) if session.get(Department, key)
        ]
        if len(matches) > 1:
            raise ValueError(
                "Multiple GMS departments exist; reconcile ownership before seeding"
            )
        if matches:
            dept_id = matches[0]
    existing_department = session.get(Department, dept_id)
    if existing_department and existing_department.organisation_id != "gaa":
        raise ValueError("GAA department belongs to another organisation")
    for code in grade_specs:
        gid = f"{profile['department']['code'].upper()}_{code}"
        grade = session.get(Grade, gid)
        if grade and (
            grade.department_id != dept_id or grade.code != code or not grade.is_active
        ):
            raise ValueError(f"Grade conflict requires review: {gid}")
    for person in people:
        user = _by_username(session, person["username"])
        if user is None or session.get(StaffCredential, user.id) is not None:
            continue
        employment = (
            session.execute(
                select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
            )
            .scalars()
            .first()
        )
        expected_grade = f"{profile['department']['code'].upper()}_{person['grade']}"
        if employment and (
            employment.department_id != dept_id or employment.grade_id != expected_grade
        ):
            raise ValueError(
                f"Employment conflict requires review: {person['username']}"
            )
    if not apply:
        return {
            "status": "preview",
            "changes": changes,
            "requires_online_completion": [
                "mailbox readiness",
                "employee numbers",
                "employment details",
                "opening leave balances",
                "photos",
            ],
        }
    if session.get(Department, dept_id) is None:
        session.add(
            Department(
                organisation_id="gaa",
                code=dept_id,
                id=dept_id,
                name=profile["department"]["name"],
            )
        )
        session.flush()
    for code, spec in grade_specs.items():
        gid = f"{profile['department']['code'].upper()}_{code}"
        if session.get(Grade, gid) is None:
            session.add(
                Grade(
                    id=gid,
                    department_id=dept_id,
                    code=code,
                    label=spec["label"],
                    rank=spec["rank"],
                    establishment_band=spec.get("establishment_band"),
                )
            )
    session.flush()
    for person in people:
        email = f"{person['username']}@weather.gd"
        user = _by_email(session, email)
        if user is None:
            if _by_username(session, person["username"]):
                raise ValueError(f"Username conflict: {person['username']}")
            names = person["full_name"].split()
            user = User(
                email=email,
                username=person["username"],
                first_name=names[0],
                middle_name=" ".join(names[1:-1]) or None,
                last_name=names[-1],
                hashed_password=get_password_hash(secrets.token_urlsafe(48)),
                is_active=False,
                is_superuser=person["username"] == "ewhint",
                email_verification_required=True,
                password_setup_pending=True,
            )
            session.add(user)
            session.flush()
        elif user.username.lower() != person["username"] or user.is_superuser != (
            person["username"] == "ewhint"
        ):
            raise ValueError(f"Account conflict requires review: {person['username']}")
        # Existing credentials and their live role assignments are authoritative.
        if session.get(StaffCredential, user.id):
            continue
        session.add(
            StaffCredential(
                user_id=user.id,
                department_id=dept_id,
                grade_id=f"{profile['department']['code'].upper()}_{person['grade']}",
            )
        )
        employment = (
            session.execute(
                select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
            )
            .scalars()
            .first()
        )
        if employment is None:
            session.add(
                EmploymentRecord(
                    organisation_id="gaa",
                    user_id=user.id,
                    department_id=dept_id,
                    grade_id=f"{profile['department']['code'].upper()}_{person['grade']}",
                    position=grade_specs[person["grade"]]["label"],
                    roster_name=person.get("roster_name"),
                    employee_number=None,
                    employment_type=None,
                    start_date=None,
                )
            )
        names = ["staff"]
        # Elevated access is an explicit administrator decision, never inferred from grade.
        for name in names:
            role = roles[name]
            if role.id not in {r.id for r in user.roles}:
                user.roles.append(role)
            exists = (
                session.execute(
                    select(UserRoleAssignment).where(
                        UserRoleAssignment.user_id == user.id,
                        UserRoleAssignment.role_id == role.id,
                        UserRoleAssignment.organisation_id == "gaa",
                        UserRoleAssignment.scope == RoleAssignmentScope.SELF,
                    )
                )
                .scalars()
                .first()
            )
            if exists is None:
                scope = (
                    RoleAssignmentScope.SELF
                    if name == "staff"
                    else RoleAssignmentScope.DEPARTMENT
                )
                session.add(
                    UserRoleAssignment(
                        organisation_id="gaa",
                        user_id=user.id,
                        role_id=role.id,
                        scope=scope,
                        department_id=dept_id
                        if scope == RoleAssignmentScope.DEPARTMENT
                        else None,
                    )
                )
    # HR's default approval workflows, through setup_hooks (#2873).
    workflows.seed(session, dept_id, roles)
    for kind in workflows.kinds:
        policy_key = f"hr:{dept_id}:{kind}"
        if session.get(ApprovalPolicy, policy_key) is None:
            session.add(ApprovalPolicy(key=policy_key))
    if session.get(ApprovalPolicy, "cap") is None:
        # GMS decision (ADR-0023 amendment, 2026-12-20): the author may approve.
        session.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    session.add(SetupStep(key=KEY))
    session.flush()
    return {"status": "initialised", "changes": changes}
