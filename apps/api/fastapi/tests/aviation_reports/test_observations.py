"""The observations list (``GET /wxproducts/observations``) in aviation_reports (#3001)."""

from collections.abc import AsyncGenerator
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src import alert_sources
from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.aviation_reports import dependencies, observation_service
from src.main import app
from tests.wxproducts.test_migrations import migrate

URL = "/api/v1/wxproducts/observations"

# Every test here reads only the weather database, never shared main rows.
pytestmark = pytest.mark.no_db_reset


@pytest.fixture
async def weather_sessions(
    weather_engine: Engine,
) -> AsyncGenerator[async_sessionmaker[AsyncSession]]:
    """A migrated weather database behind the kernel weather session hook."""
    migrate(weather_engine)
    engine = create_async_engine(
        weather_engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override() -> AsyncGenerator[AsyncSession]:
        async with sessions() as session:
            yield session

    app.dependency_overrides[alert_sources.weather_session] = override
    try:
        yield sessions
    finally:
        app.dependency_overrides.pop(alert_sources.weather_session, None)
        await engine.dispose()


@pytest.fixture
def actor() -> User:
    return User(
        id=uuid4(),
        email="forecaster@example.test",
        first_name="Duty",
        last_name="Forecaster",
        is_active=True,
        registration_pending=False,
        is_superuser=True,
    )


@pytest.mark.asyncio
async def test_synop_observations_use_adopted_schema(
    weather_sessions: async_sessionmaker[AsyncSession],
) -> None:
    async with weather_sessions() as session:
        await session.execute(
            text("""
            INSERT INTO synop_observations (station_id, obs_datetime_utc, body)
            VALUES ('78954', '2026-10-06T12:00:00Z', '{"temperature": 28}')
        """)
        )
        rows = await observation_service.list_observations(
            session, kind="SYNOP", station="78954", start=None, end=None, limit=10
        )
        assert len(rows) == 1
        assert rows[0].station == "78954"
        assert rows[0].payload == {"temperature": 28}
        assert rows[0].provenance.raw_tac is None

        for kind in ("METAR", "SPECI"):
            assert (
                await observation_service.list_observations(
                    session, kind=kind, station=None, start=None, end=None, limit=10
                )
                == []
            )


async def test_observations_route_lists_a_stored_report(
    async_client: httpx.AsyncClient,
    weather_sessions: async_sessionmaker[AsyncSession],
    actor: User,
) -> None:
    """The route reads through the kernel hook and answers no-store."""
    async with weather_sessions() as session:
        await session.execute(
            text("""
            INSERT INTO synop_observations (station_id, obs_datetime_utc, body)
            VALUES ('78954', '2026-10-06T12:00:00Z', '{"temperature": 28}')
        """)
        )
        await session.commit()
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(URL, params={"kind": "SYNOP"})
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    [row] = response.json()["observations"]
    assert row["station"] == "78954"
    assert row["payload"] == {"temperature": 28}


async def test_observations_route_is_unavailable_without_a_weather_database(
    async_client: httpx.AsyncClient, actor: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(alert_sources, "_session", None)
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(URL, params={"kind": "METAR"})
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 503


@pytest.mark.parametrize("bound", ["start", "end"])
@pytest.mark.parametrize(
    "value", ["0001-01-01T00:00:00+00:01", "9999-12-31T23:59:59-00:01"]
)
async def test_observations_reject_times_outside_the_utc_range(
    async_client: httpx.AsyncClient,
    weather_sessions: async_sessionmaker[AsyncSession],
    actor: User,
    bound: str,
    value: str,
) -> None:
    """A bound that cannot be expressed in UTC is a 422, never a server error."""
    assert weather_sessions is not None
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(URL, params={"kind": "METAR", bound: value})
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 422


async def test_observations_reject_a_station_with_a_null_character(
    async_client: httpx.AsyncClient,
    weather_sessions: async_sessionmaker[AsyncSession],
    actor: User,
) -> None:
    """PostgreSQL text cannot hold NUL; the route answers 422 instead of failing."""
    assert weather_sessions is not None
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(
            URL, params={"kind": "METAR", "station": "MK\x00PG"}
        )
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 422


async def test_observations_route_refuses_an_account_with_no_product_kind(
    async_client: httpx.AsyncClient,
    weather_sessions: async_sessionmaker[AsyncSession],
    actor: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A non-superuser the desk gives no kind to is refused with 403."""
    assert weather_sessions is not None

    async def no_kinds(*_args: object, **_kwargs: object) -> frozenset[str]:
        return frozenset()

    monkeypatch.setattr(dependencies.product_access, "allowed_kinds", no_kinds)
    actor.is_superuser = False
    app.dependency_overrides[get_browser_or_token_user] = lambda: actor
    try:
        response = await async_client.get(URL, params={"kind": "SYNOP"})
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert response.status_code == 403
