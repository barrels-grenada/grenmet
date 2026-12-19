from collections.abc import AsyncGenerator, Iterator
from types import SimpleNamespace
from typing import cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import alert_sources
from src.alert_sources import SavedAlert, WeatherUnavailable
from src.wxproducts import alert_source, dependencies
from src.wxproducts.exceptions import WeatherUnavailable as WxWeatherUnavailable

SESSION = cast("AsyncSession", SimpleNamespace())


@pytest.fixture(autouse=True)
def _restore_registry() -> Iterator[None]:
    saved = alert_sources._source, alert_sources._session
    yield
    alert_sources._source, alert_sources._session = saved


async def _first_session(
    stream: AsyncGenerator[AsyncSession],
) -> AsyncSession:
    return await anext(stream)


async def test_no_source_refuses_with_unavailable() -> None:
    alert_sources._source = None
    with pytest.raises(WeatherUnavailable) as raised:
        await alert_sources.saved_alert(SESSION, uuid4(), 1)
    assert raised.value.status_code == 503


async def test_no_session_provider_refuses_with_unavailable() -> None:
    alert_sources._session = None
    with pytest.raises(WeatherUnavailable):
        await _first_session(alert_sources.weather_session())


async def test_registered_source_answers_once() -> None:
    product_id = uuid4()
    saved = SavedAlert(product_id, 2, "marine", {"synopsis": "x"})

    async def source(session: AsyncSession, pid: UUID, revision: int) -> SavedAlert:
        assert (session, pid, revision) == (SESSION, product_id, 2)
        return saved

    alert_sources._source = None
    alert_sources.register_source(source)
    assert await alert_sources.saved_alert(SESSION, product_id, 2) is saved
    with pytest.raises(ValueError, match="already has"):
        alert_sources.register_source(alert_source.saved_alert)


async def test_wxproducts_session_without_database_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def none_session() -> AsyncGenerator[None]:
        yield None

    monkeypatch.setattr(dependencies, "get_session", none_session)
    with pytest.raises(WxWeatherUnavailable) as raised:
        await _first_session(alert_source.weather_session())
    assert raised.value.status_code == 503


@pytest.mark.parametrize("fail", [False, True])
async def test_open_weather_session_closes_the_inner_session_on_exit(
    monkeypatch: pytest.MonkeyPatch, fail: bool
) -> None:
    """Leaving the context closes the session generator now, not at garbage collection."""
    closed: list[bool] = []

    async def fake_get_session() -> AsyncGenerator[AsyncSession | None]:
        try:
            yield SESSION
        finally:
            closed.append(True)

    monkeypatch.setattr(dependencies, "get_session", fake_get_session)
    alert_sources._session = alert_source.weather_session

    async def use() -> None:
        async with alert_sources.open_weather_session() as session:
            assert session is SESSION
            assert closed == []
            if fail:
                raise RuntimeError("boom")

    if fail:
        with pytest.raises(RuntimeError):
            await use()
    else:
        await use()
    assert closed == [True]
