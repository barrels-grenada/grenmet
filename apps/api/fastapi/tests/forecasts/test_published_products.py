from collections.abc import AsyncGenerator, Iterator
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import published_products

SESSION = cast("AsyncSession", SimpleNamespace())


@pytest.fixture(autouse=True)
def _restore_registry() -> Iterator[None]:
    saved = published_products._source, published_products._session
    yield
    published_products._source, published_products._session = saved


async def test_no_source_means_nothing_in_force() -> None:
    published_products._source = None
    assert await published_products.list_current(SESSION) == []


async def test_no_session_provider_yields_none() -> None:
    published_products._session = None
    async with published_products.open_session() as session:
        assert session is None


async def test_the_provider_session_closes_when_the_caller_fails() -> None:
    closed: list[bool] = []

    async def provider() -> AsyncGenerator[AsyncSession]:
        try:
            yield SESSION
        finally:
            closed.append(True)

    published_products._session = provider

    async def fail() -> None:
        async with published_products.open_session() as session:
            assert session is SESSION
            raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        await fail()
    assert closed == [True]
