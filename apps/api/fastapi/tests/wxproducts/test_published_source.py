from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.wxproducts import dependencies, published_source

SESSION = cast("AsyncSession", SimpleNamespace())


def _track(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    events: list[str] = []

    async def fake_get_session() -> AsyncGenerator[AsyncSession | None]:
        try:
            yield SESSION
        finally:
            events.append("closed")

    monkeypatch.setattr(dependencies, "get_session", fake_get_session)
    return events


async def test_the_inner_session_closes_after_a_normal_use(monkeypatch) -> None:
    events = _track(monkeypatch)
    async with asynccontextmanager(published_source.weather_session)() as session:
        assert session is SESSION
        assert events == []
    assert events == ["closed"]


async def test_the_inner_session_closes_when_the_caller_fails(monkeypatch) -> None:
    events = _track(monkeypatch)

    async def fail() -> None:
        async with asynccontextmanager(published_source.weather_session)() as session:
            assert session is SESSION
            raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        await fail()
    assert events == ["closed"]
