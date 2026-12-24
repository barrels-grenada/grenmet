"""Seed the people and the made-up route of the staff bus journey (#2894, #2895).

Idempotently creates, in the browser-journeys stack only:
- six accounts with made-up names: a Transport officer, a duty manager, somebody
  who may only look, a driver (with a department), a rider, and a person with the
  Bus app but no transport role,
- in the transport database: route 90 with five made-up stops. It has no trips: the
  journey (tests/journeys/bus/walk.spec.ts) makes and publishes the timetable.

Office staff sign in with a placeholder password that exists only in a throwaway
database; the phone app's people use the emailed code.

tests/journeys/bus/walk.sh runs this:
    uv run --frozen --package fast-back python scripts/seed_e2e_bus.py [create-database]
"""

import logging
import os
import sys

import psycopg
from psycopg import sql
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import seed_permissions_and_roles
from src.auth.schemas import UserCreate
from src.auth.service import create_user_sync
from src.config import settings
from src.database import engine
from src.staff.models import Department, EmploymentRecord, Organisation
from src.transport.config import transport_settings
from src.transport.models import Route, Stop

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_bus")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
JOURNEY_MARKER = "(browser journeys)"  # PROJECT_NAME set by e2e-api.sh
APP_DATABASE = "grenmet_e2e"
CI_APP_DATABASE = "app"  # the browser-journeys workflow's own Postgres service
TRANSPORT_DATABASE = "barrels_e2e_transport"
ORGANISATION_ID = "gaa"
DEPARTMENT_ID = "e2e-ground-transport"
# Placeholder for a throwaway local database; the spec reads the same one.
PASSWORD = "e2e-bus-pass-123"
PEOPLE = {
    "officer": ("Rosa", "Lindo", ("staff", "transport-officer")),
    "duty": ("Owen", "Marsh", ("staff", "transport-duty-manager")),
    "viewer": ("Vera", "Stone", ("staff", "transport-viewer")),
    "driver": ("Dario", "Penn", ("bus-member", "transport-driver")),
    "rider": ("Keisha", "Rowe", ("bus-member", "transport-rider")),
    "nobody": ("Nadia", "Cole", ("staff", "bus-member")),
}
ROUTE_NUMBER = 90
STOPS = (
    ("e2e-fern-valley", "Fern Valley"),
    ("e2e-old-mill", "Old Mill Junction"),
    ("e2e-palm-row", "Palm Row"),
    ("e2e-coral-bay", "Coral Bay"),
    ("e2e-staff-gate", "Airport, staff gate"),
)


def check_throwaway(
    *,
    environment: str,
    postgres_server: str,
    postgres_db: str,
    ci: bool,
    project_name: str,
    transport_url: str | None,
) -> None:
    """Refuse unless every target is the journeys stack's own throwaway database."""
    if environment != "local":
        raise SystemExit("seed_e2e_bus.py only runs with ENVIRONMENT=local")
    if JOURNEY_MARKER not in project_name:
        raise SystemExit("seed_e2e_bus.py only runs on the browser-journeys stack")
    if postgres_server not in LOCAL_HOSTS:
        raise SystemExit("seed_e2e_bus.py only runs against a database on this machine")
    if postgres_db != APP_DATABASE and not (ci and postgres_db == CI_APP_DATABASE):
        raise SystemExit(
            f"seed_e2e_bus.py only touches a database named {APP_DATABASE}"
        )
    target = make_url(transport_url) if transport_url else None
    if (
        target is None
        or target.host not in LOCAL_HOSTS
        or target.database != TRANSPORT_DATABASE
    ):
        raise SystemExit(f"seed_e2e_bus.py only touches {TRANSPORT_DATABASE}")


def _person(session: Session, key: str) -> User:
    first, last, roles = PEOPLE[key]
    email = f"e2e.bus.{key}@example.com"
    user = session.scalars(select(User).where(User.email == email)).first()
    if user is None:
        user = create_user_sync(
            session=session,
            user_create=UserCreate(
                email=email,
                username=f"e2e_bus_{key}",
                password=PASSWORD,
                first_name=first,
                last_name=last,
            ),
        )
    held = {role.name for role in user.roles}
    for name in roles:
        if name in held:
            continue
        role = session.scalars(select(Role).where(Role.name == name)).one()
        user.roles.append(role)
        if name.startswith("transport-"):
            session.add(
                UserRoleAssignment(
                    organisation_id=ORGANISATION_ID,
                    user_id=user.id,
                    role_id=role.id,
                    scope=RoleAssignmentScope.ALL,
                )
            )
    session.commit()
    return user


def _people(session: Session) -> None:
    seed_permissions_and_roles(session)
    if session.get(Organisation, ORGANISATION_ID) is None:
        session.add(Organisation(id=ORGANISATION_ID, code="gaa", name="GAA"))
        session.flush()
    if session.get(Department, DEPARTMENT_ID) is None:
        session.add(
            Department(
                id=DEPARTMENT_ID,
                organisation_id=ORGANISATION_ID,
                code="E2EGT",
                name="Ground transport",
            )
        )
    session.commit()
    people = {key: _person(session, key) for key in PEOPLE}
    driver_id = people["driver"].id
    employed = select(EmploymentRecord).where(EmploymentRecord.user_id == driver_id)
    if session.scalars(employed).first() is None:
        session.add(
            EmploymentRecord(
                organisation_id=ORGANISATION_ID,
                user_id=driver_id,
                department_id=DEPARTMENT_ID,
                employee_number="E2E-BUS-0001",
                position="Driver",
            )
        )
        session.commit()


def _route(session: Session) -> None:
    known = select(Route).where(Route.number == ROUTE_NUMBER)
    if session.scalars(known).first() is None:
        session.add(Route(number=ROUTE_NUMBER, name="Harbour loop", sort_order=90))
    for order, (slug, name) in enumerate(STOPS):
        if session.scalars(select(Stop).where(Stop.slug == slug)).first() is None:
            session.add(
                Stop(slug=slug, code=slug.upper(), name=name, sort_order=900 + order)
            )
    session.commit()


def create_database() -> None:
    """Create the separate transport database if it is missing (before prestart)."""
    url = make_url(transport_settings.DATABASE_URL or "")
    with psycopg.connect(
        host=url.host,
        port=url.port,
        user=url.username,
        password=url.password,
        dbname="postgres",
        autocommit=True,
    ) as connection:
        exists = connection.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (url.database,)
        ).fetchone()
        if exists is None:
            connection.execute(
                sql.SQL("CREATE DATABASE {}").format(sql.Identifier(TRANSPORT_DATABASE))
            )
    logger.info("transport database ready")


def main() -> None:
    check_throwaway(
        environment=settings.ENVIRONMENT,
        postgres_server=settings.POSTGRES_SERVER,
        postgres_db=settings.POSTGRES_DB,
        ci=bool(os.environ.get("CI")),
        project_name=settings.PROJECT_NAME,
        transport_url=transport_settings.DATABASE_URL,
    )
    if sys.argv[1:] == ["create-database"]:
        create_database()
        return
    with Session(engine) as session:
        _people(session)
    url = make_url(transport_settings.DATABASE_URL or "")
    transport = create_engine(url.set(drivername="postgresql+psycopg"))
    try:
        with Session(transport) as session:
            _route(session)
    finally:
        transport.dispose()
    logger.info("staff bus journey ready")


if __name__ == "__main__":
    main()
