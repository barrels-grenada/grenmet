"""The journey seeds refuse anything but the browser-journeys stack's own database."""

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
GOOD = {
    "environment": "local",
    "postgres_server": "127.0.0.1",
    "postgres_db": "grenmet_e2e",
    "ci": False,
    "project_name": "Barrels Grenada (browser journeys)",
}

SEEDS = ["seed_e2e_account", "seed_e2e_janitor", "seed_e2e_bus"]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _call(name: str, **changes: object) -> None:
    module = _load(name)
    args = {**GOOD, **changes}
    if name == "seed_e2e_janitor":
        args.setdefault(
            "janitorial_url",
            "postgresql://app:x@127.0.0.1:5432/barrels_e2e_janitorial",
        )
    if name == "seed_e2e_bus":
        args.setdefault(
            "transport_url",
            "postgresql://app:x@127.0.0.1:5432/barrels_e2e_transport",
        )
    module.check_throwaway(**args)


@pytest.mark.parametrize("name", SEEDS)
def test_the_journey_stack_is_accepted(name: str) -> None:
    _call(name)
    _call(name, postgres_db="app", ci=True)


@pytest.mark.parametrize("name", SEEDS)
@pytest.mark.parametrize(
    "changes",
    [
        {"environment": "production"},
        {"project_name": "Barrels Grenada"},
        {"postgres_server": "db.example.com"},
        {"postgres_db": "app"},
        {"postgres_db": "grenmet"},
    ],
)
def test_anything_else_is_refused(name: str, changes: dict[str, object]) -> None:
    with pytest.raises(SystemExit):
        _call(name, **changes)


@pytest.mark.parametrize(
    "url",
    [
        None,
        "postgresql://a:b@db.example.com/barrels_e2e_janitorial",
        "postgresql://a:b@127.0.0.1/janitorial",
    ],
)
def test_the_janitorial_database_must_be_the_throwaway_one(url: str | None) -> None:
    with pytest.raises(SystemExit):
        _call("seed_e2e_janitor", janitorial_url=url)


@pytest.mark.parametrize(
    "url",
    [
        None,
        "postgresql://a:b@db.example.com/barrels_e2e_transport",
        "postgresql://a:b@127.0.0.1/transport",
    ],
)
def test_the_transport_database_must_be_the_throwaway_one(url: str | None) -> None:
    with pytest.raises(SystemExit):
        _call("seed_e2e_bus", transport_url=url)


@pytest.mark.parametrize("name", SEEDS)
def test_main_runs_the_guard_before_touching_anything(
    name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    module = _load(name)
    monkeypatch.setattr(module.settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(sys, "argv", [name])
    touched: list[str] = []
    monkeypatch.setattr(
        module, "Session", lambda *_a, **_k: touched.append("session"), raising=True
    )
    with pytest.raises(SystemExit):
        module.main()
    assert touched == []
