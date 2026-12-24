"""Seed what the Operations Center journey needs (#1887).

Idempotently, in a local database only: the first superuser (the journey account)
becomes an owner of the GAA organisation, the GAA organisation gets the
``opslog``, ``opspicture`` and ``incidents`` entitlements, and one ops log exists
to write to. It also gets ``gaa-admin``, so that a staff page behind an organisation
key (forecast verification) opens in the page walk. The journey itself
(tests/journeys/ops) adds the entry and the incident through the app. Nothing here
touches a real organisation: it refuses any environment other than ``local`` and any
database server that is not this machine.

Run from apps/api/fastapi (scripts/verification/e2e-api.sh prepare does):
    uv run --frozen --package fast-back python scripts/seed_e2e_ops.py
"""

import asyncio
import logging

from sqlalchemy import select

from src.auth.models import User
from src.config import settings
from src.database import async_session_factory
from src.opslog.models import OpsLog
from src.organisations import service
from src.organisations.models import Membership, MembershipRole

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_ops")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
JOURNEY_MARKER = "(browser journeys)"
ORGANISATION_ID = "gaa"
APPS = ("opslog", "opspicture", "incidents", "gaa-admin")
LOG_NAME = "E2E duty log"


async def main() -> None:
    if settings.ENVIRONMENT != "local":
        raise SystemExit("seed_e2e_ops.py only runs against a local database")
    if settings.POSTGRES_SERVER not in LOCAL_HOSTS:
        raise SystemExit("seed_e2e_ops.py only runs against a database on this machine")
    if JOURNEY_MARKER not in settings.PROJECT_NAME:
        raise SystemExit("seed_e2e_ops.py only runs on the browser-journeys stack")
    async with async_session_factory() as session:
        user = (
            await session.scalars(
                select(User).where(User.email == settings.FIRST_SUPERUSER)
            )
        ).first()
        if user is None:
            raise SystemExit("The first superuser does not exist; run prestart first")
        held = (
            await session.scalars(
                select(Membership).where(
                    Membership.organisation_id == ORGANISATION_ID,
                    Membership.user_id == user.id,
                )
            )
        ).first()
        if held is None:
            # The journey account is a placeholder in a throwaway database; the
            # verified-email rule for owners is skipped on purpose, as in test setup.
            await service.add_member(
                session,
                organisation_id=ORGANISATION_ID,
                user_id=user.id,
                role=MembershipRole.OWNER,
                skip_email_check=True,
            )
        for app_key in APPS:
            await service.set_app_enabled(
                session, organisation_id=ORGANISATION_ID, app_key=app_key, enabled=True
            )
        log = (
            await session.scalars(
                select(OpsLog).where(
                    OpsLog.organisation_id == ORGANISATION_ID, OpsLog.name == LOG_NAME
                )
            )
        ).first()
        if log is None:
            session.add(OpsLog(organisation_id=ORGANISATION_ID, name=LOG_NAME))
        await session.commit()
    logger.info("Operations Center journey data ready")


if __name__ == "__main__":
    asyncio.run(main())
