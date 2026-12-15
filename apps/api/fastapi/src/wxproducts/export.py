"""GMS products export (#2906): published revisions in a date range, as CSV or JSON.

Needs ``wxproducts.products.export`` and access to the product kind (the desk's
per-kind access, ``product_access``): a kind the person may not author is left out. Each row is one published revision: product, kind, issue
time, revision, action, when it was published, the forecaster's name and the product
fields. The forecaster id is never exported; a name that is an email address (the
fallback when a user has no name) is left blank, and so is a ``forecaster`` entry or
anything email-shaped inside the fields. Batches are read by keyset on the
revision id, each on a session of its own, so a long download holds no connection.
"""

from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_session_factory
from src.utils.export_stream import (
    BATCH_SIZE,
    ExportFormat,
    encode,
    scrub_personal,
)

from . import database, service
from .exceptions import WeatherUnavailable
from .models import AuthoredProduct, ProductRevision

COLUMNS = (
    "product_id",
    "kind",
    "issued_at",
    "revision",
    "action",
    "published_at",
    "forecaster",
    "fields",
)
PUBLISHED = "publish"


def _in_range(
    start: datetime, end: datetime, kinds: Sequence[str]
) -> tuple[ColumnElement[bool], ...]:
    return (
        AuthoredProduct.kind.in_(kinds),
        ProductRevision.action == PUBLISHED,
        ProductRevision.created_at >= start,
        ProductRevision.created_at < end,
    )


async def count(
    session: AsyncSession, start: datetime, end: datetime, kinds: Sequence[str]
) -> int:
    statement = (
        select(func.count())
        .select_from(ProductRevision)
        .join(AuthoredProduct, ProductRevision.product_id == AuthoredProduct.id)
        .where(*_in_range(start, end, kinds))
    )
    return int(await session.scalar(statement) or 0)


@asynccontextmanager
async def _batch_session() -> AsyncIterator[AsyncSession]:
    session = database.create_session()
    if session is None:
        raise WeatherUnavailable()
    async with session:
        yield session


def batch_session() -> AbstractAsyncContextManager[AsyncSession]:
    """One session for one batch (tests replace this)."""
    return _batch_session()


def _row(revision: ProductRevision, kind: str, name: str) -> dict[str, Any]:
    raw = revision.content.get("values", {})
    fields = scrub_personal(raw, ("forecaster", "forecasterId"))
    return {
        "product_id": str(revision.product_id),
        "kind": kind,
        "issued_at": raw.get("issuedAt") if isinstance(raw, dict) else None,
        "revision": revision.revision,
        "action": revision.action,
        "published_at": revision.created_at,
        "forecaster": "" if "@" in name else name,
        "fields": fields,
    }


async def _batches(
    start: datetime, end: datetime, kinds: Sequence[str]
) -> AsyncIterator[list[dict[str, Any]]]:
    after = 0
    while True:
        async with batch_session() as session:
            rows = (
                await session.execute(
                    select(ProductRevision, AuthoredProduct.kind)
                    .join(
                        AuthoredProduct,
                        ProductRevision.product_id == AuthoredProduct.id,
                    )
                    .where(*_in_range(start, end, kinds), ProductRevision.id > after)
                    .order_by(ProductRevision.id)
                    .limit(BATCH_SIZE)
                )
            ).all()
        if not rows:
            return
        after = rows[-1][0].id
        revisions = [revision for revision, _ in rows]
        # The trail holds the user id only; names come from the main database.
        async with async_session_factory() as main:
            names = await service.actor_names(main, revisions)
        yield [_row(r, kind, names[r.actor_id]) for r, kind in rows]


def stream(
    start: datetime,
    end: datetime,
    kinds: Sequence[str],
    export_format: ExportFormat,
    on_complete: Callable[[int], Awaitable[None]] | None = None,
) -> AsyncIterator[bytes]:
    return encode(
        _batches(start, end, kinds),
        columns=COLUMNS,
        export_format=export_format,
        on_complete=on_complete,
    )
