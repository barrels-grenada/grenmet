"""One naming and ownership contract for disposable test databases."""

import re
from collections.abc import MutableMapping
from uuid import uuid4


def database_target(base: str, run_id: str, worker: str = "") -> str:
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,15}", base):
        raise ValueError("Invalid test database base")
    if not re.fullmatch(r"[a-f0-9]{32}", run_id):
        raise ValueError("Invalid test run identifier")
    if worker and not re.fullmatch(r"gw[0-9]{1,4}", worker):
        raise ValueError("Invalid test worker identifier")
    return f"{base}_test_{run_id}" + (f"_{worker}" if worker else "")


def template_target(base: str, run_id: str) -> str:
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,15}", base):
        raise ValueError("Invalid test database base")
    if not re.fullmatch(r"[a-f0-9]{32}", run_id):
        raise ValueError("Invalid test run identifier")
    return f"{base}_test_{run_id}_template"


def configure_database(environment: MutableMapping[str, str]) -> str:
    base = environment.setdefault(
        "VERIFY_DB_BASE", environment.get("POSTGRES_DB") or "app"
    )
    run_id = environment.setdefault("VERIFY_RUN_ID", uuid4().hex)
    target = database_target(base, run_id, environment.get("PYTEST_XDIST_WORKER", ""))
    environment["POSTGRES_DB"] = target
    return target


def require_owned_database(target: str, environment: MutableMapping[str, str]) -> None:
    expected = database_target(
        environment["VERIFY_DB_BASE"],
        environment["VERIFY_RUN_ID"],
        environment.get("PYTEST_XDIST_WORKER", ""),
    )
    template = template_target(
        environment["VERIFY_DB_BASE"], environment["VERIFY_RUN_ID"]
    )
    if target not in {expected, template}:
        raise RuntimeError(
            "Refusing database operation outside this test run and worker"
        )


LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
THROWAWAY_ENVIRONMENTS = frozenset({"local", "test"})


def require_throwaway_target(
    environment: MutableMapping[str, str],
    *,
    host: str | None,
    name: str | None,
    deployment: str | None,
) -> None:
    """Refuse the write fuzz unless it can only reach this run's own database.

    The write fuzz sends POST, PUT, PATCH and DELETE with generated bodies, so it
    must never run against staging, production or a developer's own database:
    the host is loopback, the deployment is local or test, and the database is
    the one this run created (database_target), not a shared name. The values
    are the resolved application settings (see require_throwaway_settings), not
    raw environment variables, so a value from .env.local counts; an unset value
    is a refusal.
    """
    if not host or host not in LOOPBACK_HOSTS:
        raise RuntimeError("Refusing write fuzz: database host is not loopback")
    if not deployment or deployment not in THROWAWAY_ENVIRONMENTS:
        raise RuntimeError("Refusing write fuzz: ENVIRONMENT is not local or test")
    require_owned_database(name or "", environment)


def require_throwaway_settings(environment: MutableMapping[str, str]) -> None:
    from src.config import settings

    require_throwaway_target(
        environment,
        host=settings.POSTGRES_SERVER,
        name=settings.POSTGRES_DB,
        deployment=settings.ENVIRONMENT,
    )
