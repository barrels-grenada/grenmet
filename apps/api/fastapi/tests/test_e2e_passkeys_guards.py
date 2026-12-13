"""The passkey journey's seed refuses anything but the throwaway stack (#3096)."""

import importlib.util
from pathlib import Path
from types import ModuleType

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "seed_e2e_passkeys.py"
OK = {
    "environment": "local",
    "postgres_server": "127.0.0.1",
    "postgres_db": "grenmet_e2e",
    "ci": False,
    "project_name": "Barrels Grenada (browser journeys)",
}


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("seed_e2e_passkeys", SCRIPT)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_throwaway_stack_is_accepted() -> None:
    load().check_throwaway(**OK)


def test_ci_may_use_its_own_app_database() -> None:
    load().check_throwaway(**{**OK, "ci": True, "postgres_db": "app"})


@pytest.mark.parametrize(
    "change",
    [
        {"environment": "production"},
        {"project_name": "Barrels Grenada"},
        {"postgres_server": "db.example.com"},
        {"postgres_db": "app"},
        {"postgres_db": "barrels_prod"},
    ],
)
def test_anything_else_is_refused(change: dict[str, object]) -> None:
    with pytest.raises(SystemExit):
        load().check_throwaway(**{**OK, **change})
