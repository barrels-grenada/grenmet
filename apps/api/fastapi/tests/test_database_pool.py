"""Async pools share checkout limits while keeping their own connection budgets."""

from collections.abc import Awaitable, Callable
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import Mock

import pytest

from src import database
from src.config import settings
from src.eregister import database as eregister_database
from src.janitorial import database as janitorial_database
from src.transport import database as transport_database
from src.wxproducts import database as wxproducts_database
from src.wxwatch import database as wxwatch_database

WEATHER_DATABASES = (
    (wxproducts_database, wxproducts_database.wxproducts_settings),
    (wxwatch_database, wxwatch_database.wxwatch_settings),
)
SECONDARY_DATABASES = (
    *WEATHER_DATABASES,
    (eregister_database, eregister_database.eregister_settings),
    (janitorial_database, janitorial_database.janitorial_settings),
    (transport_database, transport_database.transport_settings),
)


def test_pool_options_follow_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "DB_POOL_SIZE", 7)
    monkeypatch.setattr(settings, "DB_MAX_OVERFLOW", 3)
    monkeypatch.setattr(settings, "DB_POOL_TIMEOUT", 4)
    monkeypatch.setattr(settings, "DB_POOL_RECYCLE", 600)
    assert database.async_pool_options() == {
        "pool_pre_ping": True,
        "pool_size": 7,
        "max_overflow": 3,
        "pool_timeout": 4,
        "pool_recycle": 600,
    }


def test_pool_defaults_fail_fast_and_recycle() -> None:
    options = database.async_pool_options()
    assert options["pool_timeout"] < 30
    assert options["pool_recycle"] > 0


async def _driver_args(
    monkeypatch: pytest.MonkeyPatch, module: ModuleType, config: object
) -> dict[str, Any]:
    """Capture the final arguments after do_connect, before opening a socket."""
    monkeypatch.setattr(module, "_engine", None)
    monkeypatch.setattr(config, "DATABASE_URL", "postgresql:///pool_test")
    engine = module.get_engine()
    assert engine is not None
    connect = Mock(side_effect=RuntimeError("stop before connect"))
    monkeypatch.setattr(engine.dialect, "connect", connect)
    with pytest.raises(RuntimeError, match="stop before connect"):
        await engine.connect()
    return dict(connect.call_args.kwargs)


@pytest.mark.parametrize(("module", "config"), SECONDARY_DATABASES)
async def test_secondary_pools_share_timeout_and_recycle(
    monkeypatch: pytest.MonkeyPatch, module: ModuleType, config: object
) -> None:
    monkeypatch.setattr(settings, "DB_POOL_TIMEOUT", 4)
    monkeypatch.setattr(settings, "DB_POOL_RECYCLE", 600)
    monkeypatch.setattr(settings, "DB_IDLE_IN_TRANSACTION_TIMEOUT", 17)
    create = Mock(wraps=module.create_async_engine)
    monkeypatch.setattr(module, "create_async_engine", create)
    args = await _driver_args(monkeypatch, module, config)
    options = create.call_args.kwargs
    assert options["pool_pre_ping"] is True
    assert options["pool_timeout"] == 4
    assert options["pool_recycle"] == 600
    assert "pool_size" not in options
    assert "max_overflow" not in options
    assert options["hide_parameters"] is True

    assert args["server_settings"]["idle_in_transaction_session_timeout"] == "17000"


@pytest.mark.parametrize(("module", "config"), WEATHER_DATABASES)
async def test_weather_driver_timeouts_survive(
    monkeypatch: pytest.MonkeyPatch, module: ModuleType, config: object
) -> None:
    args = await _driver_args(monkeypatch, module, config)
    assert args["timeout"] == 3
    assert args["command_timeout"] == 3


@pytest.mark.parametrize(("module", "config"), SECONDARY_DATABASES)
def test_unconfigured_engine_stays_optional(
    monkeypatch: pytest.MonkeyPatch, module: ModuleType, config: object
) -> None:
    monkeypatch.setattr(module, "_engine", None)
    monkeypatch.setattr(config, "DATABASE_URL", None)
    assert module.get_engine() is None
    assert module.create_session() is None


async def test_shutdown_closes_every_engine_even_if_one_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import main

    closed: list[str] = []

    async def broken() -> None:
        raise RuntimeError("socket gone")

    def recorder(name: str) -> Callable[[], Awaitable[None]]:
        async def close() -> None:
            closed.append(name)

        return close

    monkeypatch.setattr(wxproducts_database, "close_engine", broken)
    for name, module in (
        ("eregister", eregister_database),
        ("wxwatch", wxwatch_database),
        ("janitorial", janitorial_database),
        ("transport", transport_database),
    ):
        monkeypatch.setattr(module, "close_engine", recorder(name))
    monkeypatch.setattr(
        database, "async_engine", SimpleNamespace(dispose=recorder("main"))
    )
    async with main.lifespan(main.app):
        pass
    assert closed == ["eregister", "wxwatch", "janitorial", "transport", "main"]
