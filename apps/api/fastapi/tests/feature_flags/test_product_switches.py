"""Product switches moved from environment variables to flags (#2374).

Bookings self sign-up and the daily newsletter digest follow their flag once it has a
row, and fall back to the old environment variable while it has none.
"""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings import config as bookings_config
from src.feature_flags import service
from src.feature_flags.keys import BOOKINGS_SELF_SIGNUP, NEWSLETTER_DIGEST
from src.feature_flags.models import FeatureFlag
from src.subscriptions import newsletter
from src.subscriptions.config import subscriptions_settings
from src.worker import newsletter_digest

STATUS_URL = "/api/v1/bookings/public/businesses/sign-up"


@pytest.fixture(autouse=True)
async def _clean_flags(db_async: AsyncSession) -> AsyncIterator[None]:
    keys = [BOOKINGS_SELF_SIGNUP, NEWSLETTER_DIGEST]
    await db_async.execute(delete(FeatureFlag).where(FeatureFlag.key.in_(keys)))
    await db_async.commit()
    service.clear_cache()
    yield
    await db_async.rollback()
    await db_async.execute(delete(FeatureFlag).where(FeatureFlag.key.in_(keys)))
    await db_async.commit()
    service.clear_cache()


async def _row(db: AsyncSession, key: str, *, enabled: bool) -> None:
    db.add(FeatureFlag(key=key, enabled=enabled, audience={"everyone": True}))
    await db.commit()
    service.clear_cache()


@pytest.mark.parametrize("fallback", [True, False])
async def test_without_a_row_the_fallback_answers(
    db_async: AsyncSession, fallback: bool
) -> None:
    assert await service.is_enabled_or(db_async, "no-such", fallback=fallback) is (
        fallback
    )


@pytest.mark.parametrize("env", [True, False])
async def test_signup_flag_on_wins_over_the_variable(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    env: bool,
) -> None:
    monkeypatch.setattr(bookings_config.bookings_settings, "SELF_SIGNUP_ENABLED", env)
    await _row(db_async, BOOKINGS_SELF_SIGNUP, enabled=True)
    response = await async_client.get(STATUS_URL)
    assert response.json()["enabled"] is True


@pytest.mark.parametrize("env", [True, False])
async def test_signup_flag_off_wins_over_the_variable(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    env: bool,
) -> None:
    monkeypatch.setattr(bookings_config.bookings_settings, "SELF_SIGNUP_ENABLED", env)
    await _row(db_async, BOOKINGS_SELF_SIGNUP, enabled=False)
    response = await async_client.get(STATUS_URL)
    assert response.json()["enabled"] is False


@pytest.mark.parametrize("env", [True, False])
async def test_signup_without_a_row_follows_the_variable(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch, env: bool
) -> None:
    monkeypatch.setattr(bookings_config.bookings_settings, "SELF_SIGNUP_ENABLED", env)
    response = await async_client.get(STATUS_URL)
    assert response.json()["enabled"] is env


async def test_signup_route_is_404_when_the_flag_is_off_despite_the_variable(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(bookings_config.bookings_settings, "SELF_SIGNUP_ENABLED", True)
    await _row(db_async, BOOKINGS_SELF_SIGNUP, enabled=False)
    response = await async_client.post("/api/v1/bookings/me/organisations", json={})
    assert response.status_code == 404


@pytest.fixture
def composed(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    """Records whether the digest got as far as composing (it returns nothing)."""
    calls: list[bool] = []

    async def _compose(*_args: Any, **_kwargs: Any) -> None:
        calls.append(True)

    monkeypatch.setattr(newsletter, "compose", _compose)
    return calls


async def _run(db: AsyncSession) -> int:
    return await newsletter_digest.run_daily(db)


@pytest.mark.parametrize("env", [True, False])
async def test_digest_flag_on_runs_whatever_the_variable_says(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    composed: list[bool],
    env: bool,
) -> None:
    monkeypatch.setattr(subscriptions_settings, "NEWSLETTER_DIGEST_ENABLED", env)
    await _row(db_async, NEWSLETTER_DIGEST, enabled=True)
    await _run(db_async)
    assert composed == [True]


@pytest.mark.parametrize("env", [True, False])
async def test_digest_flag_off_stops_it_whatever_the_variable_says(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    composed: list[bool],
    env: bool,
) -> None:
    monkeypatch.setattr(subscriptions_settings, "NEWSLETTER_DIGEST_ENABLED", env)
    await _row(db_async, NEWSLETTER_DIGEST, enabled=False)
    assert await _run(db_async) == 0
    assert composed == []


@pytest.mark.parametrize("env", [True, False])
async def test_digest_without_a_row_follows_the_variable(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    composed: list[bool],
    env: bool,
) -> None:
    monkeypatch.setattr(subscriptions_settings, "NEWSLETTER_DIGEST_ENABLED", env)
    await _run(db_async)
    assert composed == ([True] if env else [])
