"""Give the journey account a real name (#3569, ADR-0081 step 5).

The browser journeys sign in as the first superuser (``FIRST_SUPERUSER``), whose
account the prestart script creates with a placeholder name. The account profile
journey (tests/journeys/account) needs a name the person gave, so this sets one
when the account still has none. A name already set is left alone. It is
idempotent and runs only against the journeys stack's own database.

Run from apps/api/fastapi (scripts/verification/e2e-api.sh prepare does):
    uv run --frozen --package fast-back python scripts/seed_e2e_account.py
"""

import logging
import os

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.auth import service
from src.auth.models import User
from src.config import settings
from src.database import engine

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
logger = logging.getLogger("seed_e2e_account")

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
JOURNEY_MARKER = "(browser journeys)"  # PROJECT_NAME set by e2e-api.sh
APP_DATABASE = "grenmet_e2e"
CI_APP_DATABASE = "app"  # the browser-journeys workflow's own Postgres service
FIRST_NAME = "Ada"
LAST_NAME = "Journey"


def check_throwaway(
    *,
    environment: str,
    postgres_server: str,
    postgres_db: str,
    ci: bool,
    project_name: str,
) -> None:
    """Refuse unless the target is the journeys stack's own throwaway database."""
    if environment != "local":
        raise SystemExit("seed_e2e_account.py only runs with ENVIRONMENT=local")
    if JOURNEY_MARKER not in project_name:
        raise SystemExit("seed_e2e_account.py only runs on the browser-journeys stack")
    if postgres_server not in LOCAL_HOSTS:
        raise SystemExit(
            "seed_e2e_account.py only runs against a database on this machine"
        )
    if postgres_db != APP_DATABASE and not (ci and postgres_db == CI_APP_DATABASE):
        raise SystemExit(
            f"seed_e2e_account.py only touches a database named {APP_DATABASE}"
            f" (or {CI_APP_DATABASE} in CI), not {postgres_db!r}"
        )


def main() -> None:
    check_throwaway(
        environment=settings.ENVIRONMENT,
        postgres_server=settings.POSTGRES_SERVER,
        postgres_db=settings.POSTGRES_DB,
        ci=bool(os.environ.get("CI")),
        project_name=settings.PROJECT_NAME,
    )
    with Session(engine) as session:
        user = session.scalars(
            select(User).where(User.email == settings.FIRST_SUPERUSER)
        ).first()
        if user is None:
            raise SystemExit("The first superuser does not exist yet; run prestart")
        if service.name_is_placeholder(user):
            user.first_name = FIRST_NAME
            user.last_name = LAST_NAME
            session.add(user)
            session.commit()
    logger.info("journey account has a name")


if __name__ == "__main__":
    main()
