"""Seed the cleaner of the Janitor Today journey (#3566, ADR-0081 step 5).

Idempotently creates, in the browser-journeys stack only:
- a cleaning company organisation with the Janitor app switched on,
- a cleaner account (work email ``E2E_JANITOR_EMAIL``, default
  ``cleaner@example.com``) with the Janitor app access and cleaner roles,
- in the janitorial database: a contractor linked to that organisation, one site
  with a building, an area and a zone, an all-day shift pattern and one shift for
  the cleaner today (Grenada date, refreshed on every run).

The journey (tests/journeys/janitor/today.spec.ts) signs the cleaner in with the
emailed code and expects a shift on Today. The account has a placeholder
password that exists only in a throwaway database.

Run from apps/api/fastapi (scripts/verification/e2e-api.sh prepare does):
    uv run --frozen --package fast-back python scripts/seed_e2e_janitor.py
"""

import asyncio
import logging
import os
import secrets
import sys
from datetime import datetime, time
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from psycopg import sql
from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from src.auth.models import Role, User
from src.auth.permissions import seed_permissions_and_roles
from src.auth.schemas import UserCreate
from src.auth.service import create_user_sync
from src.config import settings
from src.database import async_session_factory, engine
from src.janitorial.config import janitorial_settings
from src.janitorial.models import (
    Area,
    Building,
    Contractor,
    ShiftAssignment,
    ShiftPattern,
    Site,
    Staff,
    Zone,
    ZoneArea,
)
from src.organisations import service as organisations_service

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_janitor")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
JOURNEY_MARKER = "(browser journeys)"  # PROJECT_NAME set by e2e-api.sh
APP_DATABASE = "grenmet_e2e"
CI_APP_DATABASE = "app"  # the browser-journeys workflow's own Postgres service
JANITORIAL_DATABASE = "barrels_e2e_janitorial"  # created by e2e-api.sh prepare
DEFAULT_EMAIL = "cleaner@example.com"
ORGANISATION_SLUG = "e2e-cleaners"
CONTRACTOR_NAME = "E2E Cleaning"
SITE_CODE = "EJT"
ROLES = ("janitor-member", "janitorial-cleaner")
GRENADA = ZoneInfo("America/Grenada")


def check_throwaway(
    *,
    environment: str,
    postgres_server: str,
    postgres_db: str,
    ci: bool,
    project_name: str,
    janitorial_url: str | None,
) -> None:
    """Refuse unless every target is the journeys stack's own throwaway database."""
    if environment != "local":
        raise SystemExit("seed_e2e_janitor.py only runs with ENVIRONMENT=local")
    if JOURNEY_MARKER not in project_name:
        raise SystemExit("seed_e2e_janitor.py only runs on the browser-journeys stack")
    if postgres_server not in LOCAL_HOSTS:
        raise SystemExit(
            "seed_e2e_janitor.py only runs against a database on this machine"
        )
    if postgres_db != APP_DATABASE and not (ci and postgres_db == CI_APP_DATABASE):
        raise SystemExit(
            f"seed_e2e_janitor.py only touches a database named {APP_DATABASE}"
            f" (or {CI_APP_DATABASE} in CI), not {postgres_db!r}"
        )
    if not janitorial_url:
        raise SystemExit("seed_e2e_janitor.py needs JANITORIAL_DATABASE_URL")
    target = make_url(janitorial_url)
    if target.host not in LOCAL_HOSTS or target.database != JANITORIAL_DATABASE:
        raise SystemExit(
            f"seed_e2e_janitor.py only touches the {JANITORIAL_DATABASE} database"
            " on this machine"
        )


def _cleaner(session: Session, email: str) -> User:
    user = session.scalars(select(User).where(User.email == email)).first()
    if user is None:
        user = create_user_sync(
            session=session,
            user_create=UserCreate(
                email=email,
                username="e2e_cleaner",
                # Sign-in is by emailed code; the password is never used or kept.
                password=secrets.token_urlsafe(24),
                first_name="Casey",
                last_name="Cleaner",
            ),
        )
    held = {role.name for role in user.roles}
    for name in ROLES:
        if name not in held:
            user.roles.append(
                session.scalars(select(Role).where(Role.name == name)).one()
            )
    session.add(user)
    session.commit()
    return user


async def _organisation() -> str:
    """The cleaning company's organisation id, with the Janitor app on."""
    async with async_session_factory() as session:
        organisation = await organisations_service.active_by_slug(
            session, ORGANISATION_SLUG
        )
        if organisation is None:
            organisation = await organisations_service.create_organisation(
                session, name="E2E Cleaners", slug=ORGANISATION_SLUG
            )
        await organisations_service.set_app_enabled(
            session,
            organisation_id=organisation.id,
            app_key="janitorial",
            enabled=True,
        )
        await session.commit()
        return str(organisation.id)


def _first(session: Session, model: type, **where: object):
    return session.scalars(select(model).filter_by(**where)).first()


def _roster(session: Session, user_id: UUID, organisation_id: str) -> None:
    """One site, zone and contractor, and a shift for the cleaner today."""
    site = _first(session, Site, code=SITE_CODE)
    if site is None:
        site = Site(code=SITE_CODE, name="E2E Terminal")
        session.add(site)
        session.flush()
    building = _first(session, Building, code="E2E-B1")
    if building is None:
        building = Building(site_id=site.id, name="Main hall", code="E2E-B1")
        session.add(building)
        session.flush()
    area = _first(session, Area, code="E2E-A0001")
    if area is None:
        area = Area(
            building_id=building.id,
            name="Departure restrooms",
            code="E2E-A0001",
            space_type="restroom",
        )
        session.add(area)
        session.flush()
    zone = _first(session, Zone, site_id=site.id, name="Departures")
    if zone is None:
        zone = Zone(site_id=site.id, name="Departures")
        session.add(zone)
        session.flush()
    if _first(session, ZoneArea, zone_id=zone.id, area_id=area.id) is None:
        session.add(ZoneArea(zone_id=zone.id, area_id=area.id))
    pattern = _first(session, ShiftPattern, site_id=site.id, name="All day")
    if pattern is None:
        pattern = ShiftPattern(
            site_id=site.id,
            name="All day",
            starts_at=time(0, 0),
            ends_at=time(23, 59),
        )
        session.add(pattern)
        session.flush()
    contractor = _first(session, Contractor, name=CONTRACTOR_NAME)
    if contractor is None:
        contractor = Contractor(name=CONTRACTOR_NAME, created_by=user_id)
        session.add(contractor)
        session.flush()
    contractor.organisation_id = organisation_id
    staff = _first(session, Staff, user_id=user_id)
    if staff is None:
        staff = Staff(
            user_id=user_id,
            contractor_id=contractor.id,
            role="cleaner",
            created_by=user_id,
        )
        session.add(staff)
        session.flush()
    today = datetime.now(GRENADA).date()
    shift = _first(
        session, ShiftAssignment, work_date=today, staff_id=staff.id, zone_id=zone.id
    )
    if shift is None:
        session.add(
            ShiftAssignment(
                work_date=today,
                shift_pattern_id=pattern.id,
                staff_id=staff.id,
                zone_id=zone.id,
                created_by=user_id,
            )
        )


def create_database() -> None:
    """Create the separate janitorial database if it is missing (before prestart)."""
    _check()
    url = make_url(janitorial_settings.DATABASE_URL or "")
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
                sql.SQL("CREATE DATABASE {}").format(sql.Identifier(url.database))
            )
    logger.info("janitorial database %s ready", url.database)


def _check() -> None:
    check_throwaway(
        environment=settings.ENVIRONMENT,
        postgres_server=settings.POSTGRES_SERVER,
        postgres_db=settings.POSTGRES_DB,
        ci=bool(os.environ.get("CI")),
        project_name=settings.PROJECT_NAME,
        janitorial_url=janitorial_settings.DATABASE_URL,
    )


def main() -> None:
    if sys.argv[1:] == ["create-database"]:
        create_database()
        return
    _check()
    email = os.environ.get("E2E_JANITOR_EMAIL") or DEFAULT_EMAIL
    with Session(engine) as session:
        seed_permissions_and_roles(session)
        session.commit()
        cleaner = _cleaner(session, email)
        user_id = cleaner.id
    organisation_id = asyncio.run(_organisation())
    url = make_url(janitorial_settings.DATABASE_URL or "")
    janitorial = create_engine(url.set(drivername="postgresql+psycopg"))
    try:
        with Session(janitorial) as session:
            _roster(session, user_id, organisation_id)
            session.commit()
    finally:
        janitorial.dispose()
    logger.info("janitor journey cleaner ready: %s", email)


if __name__ == "__main__":
    main()
