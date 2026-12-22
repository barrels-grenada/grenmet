"""Seed the CAP approval policy of the warning journey (#3070, ADR-0081 step 5).

The warning desk refuses "Request review" until the ``cap`` approval policy
exists (``cap.service.submit_alert``). Production gets it from the initial setup;
a throwaway journey database has no such setup, so this writes the one row, with
self-approval allowed as for GMS forecasters (``src/cap/AGENTS.md``). It also
creates the least-privilege forecaster of the warning-cycle journey (#4566): a
non-superuser holding only the ``cap-author``, ``cap-approver`` and
``cap-publisher`` roles, so a permission regression in the cycle fails the
journey instead of hiding behind a superuser. The account carries a placeholder
password that exists only in a throwaway database. It is idempotent and runs
only against a database on this machine.

Run from apps/api/fastapi (scripts/verification/e2e-api.sh prepare does):
    uv run --frozen --package fast-back python scripts/seed_e2e_cap.py
"""

import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import seed_permissions_and_roles
from src.auth.schemas import UserCreate
from src.auth.service import create_user_sync
from src.baseline.models import ApprovalPolicy
from src.config import settings
from src.database import engine
from src.staff.models import Organisation

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_cap")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
ORGANISATION_ID = "gaa"
# Placeholder for a throwaway local database; the journey reads the same one.
FORECASTER_PASSWORD = "e2e-cap-pass-123"
FORECASTER_EMAIL = "e2e.forecaster@example.com"
FORECASTER_ROLES = ("cap-author", "cap-approver", "cap-publisher")


def _forecaster(session: Session) -> User:
    user = session.scalars(select(User).where(User.email == FORECASTER_EMAIL)).first()
    if user is None:
        user = create_user_sync(
            session=session,
            user_create=UserCreate(
                email=FORECASTER_EMAIL,
                username="e2e_forecaster",
                password=FORECASTER_PASSWORD,
                first_name="Fiona",
                last_name="Forecaster",
            ),
        )
    for name in FORECASTER_ROLES:
        role = session.scalars(select(Role).where(Role.name == name)).one()
        if role.id not in {held.id for held in user.roles}:
            user.roles.append(role)
            session.add(user)
        has_assignment = session.scalars(
            select(UserRoleAssignment).where(
                UserRoleAssignment.user_id == user.id,
                UserRoleAssignment.role_id == role.id,
                UserRoleAssignment.organisation_id == ORGANISATION_ID,
            )
        ).first()
        if has_assignment is None:
            session.add(
                UserRoleAssignment(
                    organisation_id=ORGANISATION_ID,
                    user_id=user.id,
                    role_id=role.id,
                    scope=RoleAssignmentScope.ALL,
                    department_id=None,
                )
            )
    return user


def main() -> None:
    if settings.ENVIRONMENT != "local":
        raise SystemExit("seed_e2e_cap.py only runs against a local database")
    if settings.POSTGRES_SERVER not in LOCAL_HOSTS:
        raise SystemExit("seed_e2e_cap.py only runs against a database on this machine")
    with Session(engine) as session:
        seed_permissions_and_roles(session)
        if session.get(Organisation, ORGANISATION_ID) is None:
            session.add(Organisation(id=ORGANISATION_ID, code="gaa", name="GAA"))
            session.flush()
        _forecaster(session)
        policy = session.get(ApprovalPolicy, "cap")
        if policy is None:
            policy = ApprovalPolicy(key="cap")
        policy.allow_self_approval = True
        policy.require_distinct_approvers = False
        session.add(policy)
        session.commit()
    logger.info("CAP approval policy and forecaster account ready")


if __name__ == "__main__":
    main()
