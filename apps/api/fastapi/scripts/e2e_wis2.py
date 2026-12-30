"""WIS2 side of the eRegister browser journey (#3071, ADR-0081 step 5).

The journeys stack has no wis2box, and its worker leaves out the WIS2 transfer job
(``scripts/e2e_worker.py``, #4632), so only ``drain`` moves a file and the journey
knows when. These steps run only against a database on this machine:

    create-database  creates the separate eRegister database if it is missing
                     (``scripts/verification/e2e-api.sh prepare`` then migrates it);
    reset            empties the register's observations and the send log, so a
                     retry or a second run starts clean (the station list stays);
    drain            runs the worker's transfer job once, so every queued WIS2
                     file lands in ``WIS2BOX_INCOMING_DIR``, the recording stub
                     that stands in for the wis2box incoming data. Nothing is
                     ever sent to a real wis2box or MQTT broker. Prints the
                     number of files handled, then the directory.

Run from apps/api/fastapi (the journey and e2e-api.sh do):
    uv run --frozen --package fast-back python scripts/e2e_wis2.py drain
"""

import asyncio
import os
import stat
import sys
from datetime import UTC, datetime
from pathlib import Path

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url

from src.config import settings
from src.eregister.config import eregister_settings, wis2box_settings

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


JOURNEY_MARKER = "(browser journeys)"
DROP_NAME = "barrels-e2e-wis2-incoming"
# Neither name is what `pnpm start` creates (a database named eregister and one
# named app on 127.0.0.1:5432), so a developer's own databases are never matched.
REGISTER_DATABASE = "barrels_e2e_eregister"
APP_DATABASE = "grenmet_e2e"
CI_APP_DATABASE = "app"  # the browser-journeys workflow's own Postgres service
# Shared with the eRegister Playwright fixtures for the throwaway local database.
FIXTURE_PASSWORD = "e2e-eregister-pass-123"


def check_throwaway(
    *,
    environment: str,
    postgres_server: str,
    postgres_db: str,
    ci: bool,
    project_name: str,
    register_url: str,
    incoming_dir: str | None,
) -> None:
    """Refuse unless every target is the journeys stack's own throwaway one.

    A developer's own database or wis2box drop must never be reset, drained into
    or deleted, whatever their environment holds (scripts/verification/e2e-api.sh
    sets all of these itself).
    """
    if environment != "local":
        raise SystemExit("e2e_wis2.py only runs with ENVIRONMENT=local")
    if JOURNEY_MARKER not in project_name:
        raise SystemExit("e2e_wis2.py only runs on the browser-journeys stack")
    if postgres_server not in LOCAL_HOSTS:
        raise SystemExit("e2e_wis2.py only runs against a database on this machine")
    if postgres_db != APP_DATABASE and not (ci and postgres_db == CI_APP_DATABASE):
        raise SystemExit(
            f"e2e_wis2.py only touches an application database named {APP_DATABASE}"
            f" (or {CI_APP_DATABASE} in CI), not {postgres_db!r}"
        )
    url = make_url(register_url)
    if url.host not in LOCAL_HOSTS or url.database != REGISTER_DATABASE:
        raise SystemExit(
            f"e2e_wis2.py only touches a local database named {REGISTER_DATABASE}"
        )
    if not incoming_dir or Path(incoming_dir).name != DROP_NAME:
        raise SystemExit(f"e2e_wis2.py needs WIS2BOX_INCOMING_DIR named {DROP_NAME}")


def check_drop_directory(path: str) -> None:
    """Refuse a drop another user could have planted in a shared temp directory."""
    try:
        found = Path(path).lstat()
    except FileNotFoundError:
        return
    if not stat.S_ISDIR(found.st_mode) or found.st_uid != os.getuid():
        raise SystemExit(f"{path} is not a directory owned by this user")


def _refuse_unless_local() -> None:
    check_throwaway(
        environment=settings.ENVIRONMENT,
        postgres_server=settings.POSTGRES_SERVER,
        postgres_db=settings.POSTGRES_DB,
        ci=bool(os.environ.get("CI")),
        project_name=settings.PROJECT_NAME,
        register_url=eregister_settings.DATABASE_URL or "",
        incoming_dir=wis2box_settings.WIS2BOX_INCOMING_DIR
        if wis2box_settings.sink == "dir"
        else None,
    )
    check_drop_directory(wis2box_settings.WIS2BOX_INCOMING_DIR or "")


def create_database() -> None:
    _refuse_unless_local()
    url = make_url(eregister_settings.DATABASE_URL or "")
    name = url.database
    if not name or name in {"app", "postgres", "template0", "template1"}:
        raise SystemExit("The eRegister database must have its own name")
    with psycopg.connect(
        host=url.host,
        port=url.port,
        user=url.username,
        password=url.password,
        dbname="postgres",
        autocommit=True,
    ) as connection:
        exists = connection.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (name,)
        ).fetchone()
        if exists is None:
            connection.execute(
                sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name))
            )
    print(f"eRegister database {name} ready")


def seed_accounts() -> None:
    _refuse_unless_local()
    from sqlalchemy import select
    from sqlalchemy.orm import Session

    from src.auth.models import Role, User
    from src.auth.schemas import UserCreate
    from src.auth.service import create_user_sync
    from src.database import engine

    with Session(engine) as session:
        for name, roles in (
            ("observer", ("eregister-observer",)),
            ("reviewer", ("eregister-qc", "gms-lead")),
        ):
            email = f"e2e.eregister.{name}@example.com"
            user = session.scalar(select(User).where(User.email == email))
            if user is None:
                user = create_user_sync(
                    session=session,
                    user_create=UserCreate(
                        email=email,
                        username=f"e2e-eregister-{name}",
                        first_name="Register",
                        last_name=name.title(),
                        password=FIXTURE_PASSWORD,
                        is_superuser=False,
                    ),
                )
            if user.is_superuser:
                raise SystemExit("Expected a non-superuser eRegister fixture account")
            user.email_verified_at = user.email_verified_at or datetime.now(UTC)
            user.password_setup_pending = False
            user.registration_pending = False
            user.roles = [
                session.scalars(select(Role).where(Role.name == role)).one()
                for role in roles
            ]
        session.commit()


def reset() -> None:
    _refuse_unless_local()
    url = make_url(eregister_settings.DATABASE_URL or "")
    with psycopg.connect(
        host=url.host,
        port=url.port,
        user=url.username,
        password=url.password,
        dbname=url.database,
        autocommit=True,
    ) as connection:
        connection.execute(
            "TRUNCATE public.register_observations, public.old_hours,"
            " observations.publish_gate,"
            " observations.publish_gate_decisions CASCADE"
        )
    with psycopg.connect(
        host=settings.POSTGRES_SERVER,
        port=settings.POSTGRES_PORT,
        user=settings.POSTGRES_USER,
        password=settings.POSTGRES_PASSWORD,
        dbname=settings.POSTGRES_DB,
        autocommit=True,
    ) as connection:
        connection.execute("DELETE FROM eregister_send")
    print("eRegister journey data cleared")


async def drain() -> None:
    _refuse_unless_local()
    from src.database import async_session_factory
    from src.eregister import publisher

    async with async_session_factory() as session:
        handled = await publisher.process_due_publications(session=session)
    print(handled)
    print(wis2box_settings.WIS2BOX_INCOMING_DIR)


def main() -> None:
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "create-database":
        create_database()
    elif command == "seed-accounts":
        seed_accounts()
    elif command == "reset":
        reset()
    elif command == "drain":
        asyncio.run(drain())
    else:
        raise SystemExit("usage: e2e_wis2.py create-database|seed-accounts|reset|drain")


if __name__ == "__main__":
    main()
