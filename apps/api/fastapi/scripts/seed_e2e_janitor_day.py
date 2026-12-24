"""Made-up people of the cleaning day walk (tests/journeys/janitor-day).

Idempotently creates, on the browser-journeys stack only:
- a manager and two supervisors with accounts for GMS Admin,
- two cleaning companies, each its own organisation with the Janitor app on,
- three cleaners (one of the second company, one with no shift),
- in the janitorial database: the two sites, both contractors and the staff list.

Buildings, areas, tasks, zones, shifts and building grants are left to the walk:
the manager makes them on the pages. Refuses the same targets as
``seed_e2e_janitor.py``.

Run from apps/api/fastapi (tests/journeys/janitor-day/walk.sh does):
    uv run --frozen --package fast-back python scripts/seed_e2e_janitor_day.py
"""

import asyncio
import logging
from uuid import UUID

from seed_e2e_janitor import check_throwaway, create_database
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
from src.janitorial.models import Contractor, Site, Staff
from src.organisations import service as organisations_service
from src.organisations.models import Membership, MembershipRole

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_janitor_day")

# Placeholder for a throwaway local database; the spec reads the same one.
PASSWORD = "e2e-day-pass-123"
CLEANER_ROLES = ("janitor-member", "janitorial-cleaner")
PEOPLE = {
    "manager": ("Marion", "Alexis", ("staff", "janitorial-manager")),
    "supervisor": ("Owen", "Marsh", ("staff", "janitorial-supervisor")),
    "second": ("Vera", "Stone", ("staff", "janitorial-supervisor")),
    "cleaner": ("Casey", "Rowe", CLEANER_ROLES),
    "outsider": ("Robin", "Vale", CLEANER_ROLES),
    "spare": ("Jordan", "Penn", CLEANER_ROLES),
}
COMPANIES = {
    "example-cleaning": ("Example Cleaning", ("cleaner", "spare")),
    "other-cleaning": ("Other Cleaning", ("outsider",)),
}
SITES = (("GND", "Main airport"), ("CRU", "Island airfield"))


def _person(session: Session, key: str) -> User:
    first, last, roles = PEOPLE[key]
    email = f"e2e.day.{key}@example.com"
    user = session.scalars(select(User).where(User.email == email)).first()
    if user is None:
        user = create_user_sync(
            session=session,
            user_create=UserCreate(
                email=email,
                username=f"e2e_day_{key}",
                password=PASSWORD,
                first_name=first,
                last_name=last,
            ),
        )
    held = {role.name for role in user.roles}
    for name in roles:
        if name not in held:
            user.roles.append(
                session.scalars(select(Role).where(Role.name == name)).one()
            )
    session.commit()
    return user


async def _organisations(users: dict[str, UUID]) -> dict[str, str]:
    """The two companies; each cleaner is a member of theirs, or no photo goes up."""
    ids = {}
    async with async_session_factory() as session:
        for slug, (name, cleaners) in COMPANIES.items():
            organisation = await organisations_service.active_by_slug(session, slug)
            if organisation is None:
                organisation = await organisations_service.create_organisation(
                    session, name=name, slug=slug
                )
            await organisations_service.set_app_enabled(
                session,
                organisation_id=organisation.id,
                app_key="janitorial",
                enabled=True,
            )
            for key in cleaners:
                member = select(Membership).where(
                    Membership.organisation_id == organisation.id,
                    Membership.user_id == users[key],
                )
                if await session.scalar(member) is None:
                    await organisations_service.add_member(
                        session,
                        organisation_id=organisation.id,
                        user_id=users[key],
                        role=MembershipRole.MEMBER,
                    )
            ids[slug] = str(organisation.id)
        await session.commit()
    return ids


def _staff(
    session: Session, users: dict[str, UUID], organisations: dict[str, str]
) -> None:
    for code, name in SITES:
        if session.scalars(select(Site).where(Site.code == code)).first() is None:
            session.add(Site(code=code, name=name))
    for slug, (name, cleaners) in COMPANIES.items():
        contractor = session.scalars(
            select(Contractor).where(Contractor.name == name)
        ).first()
        if contractor is None:
            contractor = Contractor(name=name, created_by=users["manager"])
            session.add(contractor)
        contractor.organisation_id = organisations[slug]
        session.flush()
        for key in cleaners:
            known = select(Staff).where(Staff.user_id == users[key])
            if session.scalars(known).first() is None:
                session.add(
                    Staff(
                        user_id=users[key],
                        contractor_id=contractor.id,
                        role="cleaner",
                        created_by=users["manager"],
                    )
                )


def main() -> None:
    check_throwaway(
        environment=settings.ENVIRONMENT,
        postgres_server=settings.POSTGRES_SERVER,
        postgres_db=settings.POSTGRES_DB,
        ci=False,
        project_name=settings.PROJECT_NAME,
        janitorial_url=janitorial_settings.DATABASE_URL,
    )
    create_database()
    with Session(engine) as session:
        seed_permissions_and_roles(session)
        session.commit()
        users = {key: _person(session, key).id for key in PEOPLE}
    organisations = asyncio.run(_organisations(users))
    url = make_url(janitorial_settings.DATABASE_URL or "")
    janitorial = create_engine(url.set(drivername="postgresql+psycopg"))
    try:
        with Session(janitorial) as session:
            _staff(session, users, organisations)
            session.commit()
    finally:
        janitorial.dispose()
    logger.info("cleaning day people ready")


if __name__ == "__main__":
    main()
