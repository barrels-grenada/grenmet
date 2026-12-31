import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from src.forecasts import advisories
from src.main import app
from src.utils.timezones import GRENADA
from src.wxproducts import database, service
from src.wxproducts.dependencies import get_session
from src.wxproducts.schemas import (
    ProductKind,
    PublishedProduct,
    PublishedProductAdapter,
)


def snapshot(kind: ProductKind = "marine", **values: str):
    return PublishedProductAdapter.validate_python(
        {
            "id": uuid4(),
            "revision": 1,
            "publishedAt": "2026-09-08T09:00:00Z",
            "kind": kind,
            "values": {
                "issuedAt": "2026-09-08T05:00",
                "validFrom": "2026-09-08T05:00",
                "validTo": "2026-09-09T05:00",
                **values,
            },
        }
    )


@pytest.mark.parametrize(
    ("kind", "instant", "expected"),
    [
        ("morning", "2026-09-08T10:59:59Z", False),
        ("morning", "2026-09-08T11:00:00Z", True),
        ("morning", "2026-09-09T10:59:59Z", True),
        ("morning", "2026-09-09T11:00:00Z", False),
        ("midday", "2026-09-08T15:59:59Z", False),
        ("midday", "2026-09-08T16:00:00Z", True),
        ("midday", "2026-09-09T11:00:00Z", False),
        ("evening", "2026-09-08T21:59:59Z", False),
        ("evening", "2026-09-08T22:00:00Z", True),
        ("evening", "2026-09-13T10:59:59Z", True),
        ("evening", "2026-09-13T11:00:00Z", False),
        ("marine", "2026-09-08T09:00:00Z", True),
        ("marine", "2026-09-09T09:00:00Z", False),
        ("marine-forecast", "2026-09-08T08:59:59Z", False),
        ("marine-forecast", "2026-09-08T09:00:00Z", True),
        ("marine-forecast", "2026-09-09T08:59:59Z", True),
        ("marine-forecast", "2026-09-09T09:00:00Z", False),
    ],
)
def test_validity_boundaries(kind: ProductKind, instant: str, expected: bool) -> None:
    assert (
        service.is_current(snapshot(kind), datetime.fromisoformat(instant)) is expected
    )


@pytest.mark.parametrize(
    "values",
    [
        {"issuedAt": "2026-02-30T05:00"},
        {"validFrom": "not-a-date"},
        {"validTo": "2026-09-09T25:00"},
        {"validFrom": "2026-09-09T05:00"},
        {"issuedAt": "2026-09-09T05:00"},
    ],
)
def test_invalid_or_future_times_are_not_public(values: dict[str, str]) -> None:
    assert not service.is_current(
        snapshot(**values), datetime(2026, 9, 8, 12, tzinfo=UTC)
    )


def test_future_publication_is_not_public() -> None:
    product = snapshot()
    product.publishedAt = "2026-09-08T13:00:00Z"
    assert not service.is_current(product, datetime(2026, 9, 8, 12, tzinfo=UTC))


@pytest.fixture
async def weather_db(db_async: AsyncSession) -> AsyncGenerator[AsyncSession]:
    # Session-local table on the run-owned test DB; never touches wxproducts.
    await db_async.execute(
        text("""
        CREATE TEMP TABLE authored_products (
            id uuid PRIMARY KEY, kind text NOT NULL,
            draft jsonb NOT NULL, published jsonb
        ) ON COMMIT DROP
    """)
    )
    yield db_async
    await db_async.rollback()


async def insert_product(
    session: AsyncSession, product: PublishedProduct, *, published: bool = True
) -> None:
    statement = text("""
        INSERT INTO authored_products (id, kind, draft, published)
        VALUES (:id, :kind, :draft, :published)
    """).bindparams(
        bindparam("draft", type_=JSONB),
        bindparam("published", type_=JSONB(none_as_null=True)),
    )
    await session.execute(
        statement,
        {
            "id": product.id,
            "kind": product.kind,
            "draft": {"private": "UNPUBLISHED DRAFT", "actorId": "PRIVATE ACTOR"},
            "published": product.model_dump(mode="json") if published else None,
        },
    )


async def test_database_selection_sorting_and_snapshot_privacy(
    weather_db: AsyncSession,
) -> None:
    marine = snapshot()
    morning = snapshot("morning", issuedAt="2026-09-08T07:00")
    for product in (marine, morning, snapshot(validTo="2026-09-08T06:00")):
        await insert_product(weather_db, product)
    await insert_product(weather_db, snapshot(), published=False)
    # JSON null is distinct from SQL NULL but the old reader ignores both.
    await weather_db.execute(
        text(
            "INSERT INTO authored_products (id, kind, draft, published) "
            "VALUES (:id, 'marine', '{}'::jsonb, 'null'::jsonb)"
        ),
        {"id": uuid4()},
    )
    now = datetime(2026, 9, 8, 12, tzinfo=UTC)
    products = await service.list_published_products(weather_db, None, now=now)
    assert products == [morning, marine]
    assert await service.list_published_products(weather_db, "marine", now=now) == [
        marine
    ]
    assert await service.list_published_products(weather_db, "cyclone", now=now) == []
    assert "PRIVATE" not in str([product.model_dump() for product in products])
    # In force at any of the moments, judged on one read: the third was over at noon.
    earlier = datetime(2026, 9, 8, 9, 30, tzinfo=UTC)
    both = await service.list_published_products(
        weather_db, None, now=now, also_at=[earlier]
    )
    assert [product in both for product in (marine, morning)] == [True, True]
    assert len(both) == 3


async def test_a_bulletin_replaced_while_the_read_waits_is_in_the_sheets_list(
    weather_db: AsyncSession,
) -> None:
    """The clock of the capture is read first; then the read waits for a connection
    and the bulletin is replaced. The old one is gone, so the new one must be there."""

    def bulletin(at: datetime, **changes: Any) -> PublishedProduct:
        local = at.astimezone(GRENADA)
        values = {
            "issuedAt": f"{local:%Y-%m-%dT%H:%M}",
            "validFrom": f"{local:%Y-%m-%dT%H:%M}",
            "validTo": f"{local + timedelta(hours=6):%Y-%m-%dT%H:%M}",
        }
        return snapshot(**values).model_copy(
            update={"publishedAt": at.isoformat(), **changes}
        )

    old = bulletin(datetime.now(UTC) - timedelta(hours=1))
    await insert_product(weather_db, old)

    class Waiting:
        def in_transaction(self) -> bool:
            return False

        async def execute(self, *args: Any) -> Any:
            new = bulletin(datetime.now(UTC), id=old.id, revision=2)
            await weather_db.execute(
                text(
                    "UPDATE authored_products SET published = :published WHERE id = :id"
                ).bindparams(bindparam("published", type_=JSONB)),
                {"id": old.id, "published": new.model_dump(mode="json")},
            )
            return await weather_db.execute(*args)

    taken = json.loads(await advisories.snapshot(None, cast("AsyncSession", Waiting())))
    assert [item["reference"] for item in taken["items"]] == ["GMS Marine bulletin r2"]


async def test_public_route_and_withdrawal(
    async_client: httpx.AsyncClient, weather_db: AsyncSession
) -> None:
    product = snapshot(
        issuedAt="2000-01-01T00:00",
        validFrom="2000-01-01T00:00",
        validTo="2099-01-01T00:00",
    )
    await insert_product(weather_db, product)

    async def override() -> AsyncGenerator[AsyncSession]:
        yield weather_db

    app.dependency_overrides[get_session] = override
    try:
        result = await async_client.get(
            "/api/v1/wxproducts/public/products?kind=marine"
        )
        assert result.status_code == 200, result.text
        assert result.headers["cache-control"] == "no-store"
        assert result.json() == {"products": [product.model_dump(mode="json")]}
        await weather_db.execute(text("UPDATE authored_products SET published = NULL"))
        result = await async_client.get("/api/v1/wxproducts/public/products")
        assert result.json() == {"products": []}
    finally:
        app.dependency_overrides.pop(get_session, None)


@pytest.mark.usefixtures("db_async")
async def test_unconfigured_and_invalid_kind(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(database.wxproducts_settings, "DATABASE_URL", None)
    monkeypatch.setattr(database, "_engine", None)
    for suffix, code in [("", 503), ("?kind=unknown", 400), ("?kind=", 503)]:
        response = await async_client.get("/api/v1/wxproducts/public/products" + suffix)
        assert response.status_code == code
        assert response.headers["cache-control"] == "no-store"
        assert set(response.json()) == {"error"}


async def test_database_error_is_unavailable(
    async_client: httpx.AsyncClient, weather_db: AsyncSession
) -> None:
    await weather_db.execute(
        text("ALTER TABLE authored_products DROP COLUMN published")
    )

    async def override() -> AsyncGenerator[AsyncSession]:
        yield weather_db

    app.dependency_overrides[get_session] = override
    try:
        response = await async_client.get("/api/v1/wxproducts/public/products")
        assert response.status_code == 503
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"error": "Product information is unavailable"}
    finally:
        app.dependency_overrides.pop(get_session, None)


async def test_one_product_stays_readable_after_expiry(
    weather_db: AsyncSession,
) -> None:
    product = snapshot()
    await insert_product(weather_db, product)
    during = datetime(2026, 9, 8, 12, tzinfo=UTC)
    after = datetime(2026, 9, 10, 12, tzinfo=UTC)
    assert await service.get_published_product(weather_db, product.id, now=during) == (
        product,
        True,
    )
    assert await service.get_published_product(weather_db, product.id, now=after) == (
        product,
        False,
    )
    before = datetime(2026, 9, 8, 8, tzinfo=UTC)
    assert (
        await service.get_published_product(weather_db, product.id, now=before) is None
    )
    assert await service.get_published_product(weather_db, uuid4(), now=during) is None


async def test_one_product_route_hides_drafts_and_withdrawals(
    async_client: httpx.AsyncClient, weather_db: AsyncSession
) -> None:
    product = snapshot(
        issuedAt="2000-01-01T00:00",
        validFrom="2000-01-01T00:00",
        validTo="2000-01-02T00:00",
    )
    draft = snapshot()
    await insert_product(weather_db, product)
    await insert_product(weather_db, draft, published=False)

    async def override() -> AsyncGenerator[AsyncSession]:
        yield weather_db

    app.dependency_overrides[get_session] = override
    url = "/api/v1/wxproducts/public/products/"
    try:
        result = await async_client.get(url + str(product.id))
        assert result.status_code == 200, result.text
        assert result.headers["cache-control"] == "no-store"
        assert result.json() == {**product.model_dump(mode="json"), "current": False}
        assert "PRIVATE" not in result.text
        for missing in (draft.id, uuid4()):
            result = await async_client.get(url + str(missing))
            assert result.status_code == 404
            assert set(result.json()) == {"error"}
        await weather_db.execute(text("UPDATE authored_products SET published = NULL"))
        result = await async_client.get(url + str(product.id))
        assert result.status_code == 404
        assert (await async_client.get(url + "not-a-uuid")).status_code == 422
    finally:
        app.dependency_overrides.pop(get_session, None)


@pytest.mark.usefixtures("db_async")
async def test_one_product_unconfigured_is_unavailable(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(database.wxproducts_settings, "DATABASE_URL", None)
    monkeypatch.setattr(database, "_engine", None)
    response = await async_client.get(f"/api/v1/wxproducts/public/products/{uuid4()}")
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("kind", ["marine-forecast", "climate-bulletin"])
async def test_new_kinds_are_listed_and_filterable(
    weather_db: AsyncSession, kind: ProductKind
) -> None:
    product = snapshot(kind)
    await insert_product(weather_db, product)
    now = datetime(2026, 9, 8, 12, tzinfo=UTC)
    assert await service.list_published_products(weather_db, kind, now=now) == [product]
    assert product in await service.list_published_products(weather_db, None, now=now)
