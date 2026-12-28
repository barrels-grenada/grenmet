"""Which weather products are saved and published, for the shift handover.

Installed from the wxproducts manifest's ``registrations`` (see
``src/shift_records.py``). States only: no text and no author leaves here.
"""

from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError

from src import shift_records
from src.shift_records import ProductState, Unavailable, in_time

from . import database

#: Far above what is issued in a few days; more would hide some, so it is refused.
MAX_PRODUCTS = 500


async def product_states(first: date, last: date) -> list[ProductState]:
    return await in_time(_product_states(first, last))


async def _product_states(first: date, last: date) -> list[ProductState]:
    # Imported when called: registration runs while ``src.database`` is loading.
    from .models import AuthoredProduct

    session = database.create_session()
    if session is None:
        raise Unavailable
    issued = func.coalesce(AuthoredProduct.draft["values"]["issuedAt"].astext, "")
    published = AuthoredProduct.published["values"]["issuedAt"].astext
    day_range = (first.isoformat(), last.isoformat())
    try:
        async with session:
            rows = (
                await session.execute(
                    select(
                        AuthoredProduct.kind,
                        issued,
                        AuthoredProduct.revision,
                        AuthoredProduct.published["revision"].as_integer(),
                        published,
                    )
                    .where(
                        or_(
                            issued == "",
                            func.left(issued, 10).between(*day_range),
                            func.left(published, 10).between(*day_range),
                        )
                    )
                    .order_by(AuthoredProduct.updated_at.desc())
                    .limit(MAX_PRODUCTS + 1)
                )
            ).all()
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        raise Unavailable from exc
    if len(rows) > MAX_PRODUCTS:
        raise Unavailable
    return [ProductState(*row) for row in rows]


def register() -> None:
    shift_records.register_products(product_states)
