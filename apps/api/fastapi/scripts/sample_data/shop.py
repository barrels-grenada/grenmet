"""A made-up shop: products and today's sales for Shop Keeper, a route for Salesbus.

It is a business of its own, so no real one sees or counts any of it. A tester sees it
once somebody adds them to that business in the admin app; the seed gives nobody access.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final
from uuid import UUID, uuid5

from sqlalchemy import select

from scripts.sample_data.common import (
    SampleSeedRefusedError,
    nothing_queued,
    sample_user,
)
from src.commerce import sales
from src.commerce import service as commerce
from src.commerce.constants import APP_KEY, BaseUnit
from src.commerce.models import Product, ProductUnit
from src.commerce.schemas import (
    PriceCreate,
    ProductCreate,
    ProductUnitCreate,
    SaleCreate,
    SaleLineCreate,
)
from src.organisations import service as organisations
from src.organisations.models import PlatformOrganisation
from src.salesbus import service as salesbus
from src.salesbus.constants import VisitOutcome
from src.salesbus.models import SalesbusRoute
from src.salesbus.schemas import (
    SalesbusRouteCreate,
    SalesbusStopCreate,
    SalesbusVisitCreate,
    SalesbusVisitLineCreate,
)
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_today

if TYPE_CHECKING:
    from uuid import UUID as UserId

    from sqlalchemy.ext.asyncio import AsyncSession

    from scripts.sample_data.common import Account, Database, SeedResult

NAMESPACE: Final = UUID("0b0b7b52-6f1e-4d5e-8a43-0c6f0d1f7a11")
ORGANISATION_ID: Final = "org_sample_shop"
NAME: Final = "Sample Corner Shop (made-up data)"
SHOPKEEPER: Final[Account] = ("shopkeeper", "Sample", "Shopkeeper")
#: The shared catalogue, and the two apps that open the shop.
APP_KEYS: Final = (APP_KEY, "shopkeeper", "salesbus")
SLUG: Final = "sample-corner-shop"
ROUTE: Final = "Sample south route"
#: Never driven by the seed: a tester with the driver role can start its run.
FREE_ROUTE: Final = "Sample north route"
STOPS: Final = ("Sample Mini Mart", "Sample Beach Bar", "Sample Bakery")
#: Name, counted in, price in cents (EC$), units in a case or None.
PRODUCTS: Final = (
    ("Sample cola 500 ml", BaseUnit.EACH, 400, 24),
    ("Sample water 1.5 l", BaseUnit.EACH, 350, 12),
    ("Sample white rice", BaseUnit.KILOGRAM, 520, None),
    ("Sample brown sugar", BaseUnit.KILOGRAM, 480, None),
    ("Sample washing powder", BaseUnit.EACH, 1250, None),
    ("Sample candles, box", BaseUnit.EACH, 675, None),
)
#: What is in each of a day's sales: product number and quantity.
SALES: Final = (((0, 2),), ((2, 3), (3, 1)), ((4, 1), (5, 2), (1, 1)))


def plan() -> list[str]:
    return [
        f"business '{NAME}' with {len(PRODUCTS)} priced products",
        f"today: {len(SALES)} cash sales, and a run of '{ROUTE}' with two of "
        f"{len(STOPS)} stops done",
        f"'{FREE_ROUTE}', which a tester can drive",
    ]


def databases() -> list[Database | None]:
    """None besides the main one."""
    return []


def sample_id(name: str) -> UUID:
    return uuid5(NAMESPACE, name)


async def check(session: AsyncSession) -> None:
    """Refuse the run when somebody else has a business with this id or address."""
    held = await session.scalars(
        select(PlatformOrganisation).where(
            (PlatformOrganisation.id == ORGANISATION_ID)
            | (PlatformOrganisation.slug == SLUG)
        )
    )
    for business in held:
        if (business.id, business.slug, business.name) != (ORGANISATION_ID, SLUG, NAME):
            raise SampleSeedRefusedError(
                f"The business '{business.name}' has the id or the address of the "
                "sample shop: this tool did not make it, or somebody has changed it"
            )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    keeper = (await sample_user(session, *SHOPKEEPER, result)).id
    # These services leave the commit to the caller, so the shop is saved whole.
    with nothing_queued():
        await _business(session, result)
        units = await _products(session, keeper, result)
        await session.commit()
        await _sales(session, keeper, units, result)
        await _route(session, keeper, units, result)
        await session.commit()


async def _business(session: AsyncSession, result: SeedResult) -> None:
    if await session.get(PlatformOrganisation, ORGANISATION_ID) is None:
        await organisations.create_organisation(
            session,
            name=NAME,
            slug=SLUG,
            organisation_id=ORGANISATION_ID,
        )
        # Only now: an app that somebody switches off later stays off.
        for app_key in APP_KEYS:
            await organisations.set_app_enabled(
                session, organisation_id=ORGANISATION_ID, app_key=app_key, enabled=True
            )
        result.created.append(f"business:{NAME}")


async def _products(
    session: AsyncSession, keeper: UserId, result: SeedResult
) -> list[ProductUnit]:
    """The single unit of every product, in the order of ``PRODUCTS``."""
    units = []
    for name, base_unit, price, case in PRODUCTS:
        product = await session.scalar(
            select(Product).where(
                Product.organisation_id == ORGANISATION_ID, Product.name == name
            )
        )
        if product is None:
            made = await commerce.create_product(
                session,
                organisation_id=ORGANISATION_ID,
                actor_id=keeper,
                payload=ProductCreate(name=name, base_unit=base_unit),
            )
            product = made.product
            await commerce.add_price(
                session,
                organisation_id=ORGANISATION_ID,
                actor_id=keeper,
                product_id=product.id,
                payload=PriceCreate(amount_minor=price),
            )
            result.created.append(f"product:{name}")
        sizes = [("Single", 1), *([("Case", case)] if case else [])]
        made_units = [
            (
                await commerce.create_unit(
                    session,
                    organisation_id=ORGANISATION_ID,
                    actor_id=keeper,
                    product_id=product.id,
                    payload=ProductUnitCreate(
                        id=sample_id(f"unit:{name}:{label}"),
                        name=label,
                        units_per_unit=size,
                    ),
                )
            )[0]
            for label, size in sizes
        ]
        units.append(made_units[0])
    return units


async def _sales(
    session: AsyncSession, keeper: UserId, units: list[ProductUnit], result: SeedResult
) -> None:
    today = local_today(GRENADA)
    settings = await commerce.get_settings(session, organisation_id=ORGANISATION_ID)
    if settings.vat_registered:
        result.skipped.append("sales: somebody registered the sample shop for VAT")
        return
    for number, basket in enumerate(SALES, start=1):
        lines = [
            SaleLineCreate(
                product_unit_id=units[item].id,
                quantity=quantity,
                unit_price_minor=PRODUCTS[item][2],
                vat_rate_bp=0,
            )
            for item, quantity in basket
        ]
        total = sum(line.quantity * line.unit_price_minor for line in lines)
        _, created = await sales.create_sale(
            session,
            organisation_id=ORGANISATION_ID,
            actor_id=keeper,
            payload=SaleCreate(
                id=sample_id(f"sale:{today}:{number}"),
                lines=lines,
                tendered_minor=total + 500,
            ),
        )
        if created:
            result.created.append(f"sale:{today}:{number}")


async def _route_id(
    session: AsyncSession, keeper: UserId, name: str, result: SeedResult
) -> UUID:
    held = await session.scalar(
        select(SalesbusRoute.id).where(
            SalesbusRoute.organisation_id == ORGANISATION_ID,
            SalesbusRoute.name == name,
        )
    )
    if held is not None:
        return held
    made = await salesbus.create_route(
        session,
        organisation_id=ORGANISATION_ID,
        actor_id=keeper,
        payload=SalesbusRouteCreate(
            name=name, stops=[SalesbusStopCreate(label=label) for label in STOPS]
        ),
    )
    result.created.append(f"route:{name}")
    return made.route.id


async def _route(
    session: AsyncSession, keeper: UserId, units: list[ProductUnit], result: SeedResult
) -> None:
    await _route_id(session, keeper, FREE_ROUTE, result)
    held = await _route_id(session, keeper, ROUTE, result)
    run, created = await salesbus.start_run(
        session, organisation_id=ORGANISATION_ID, actor_id=keeper, route_id=held
    )
    if not created:
        return
    result.created.append(f"run:{run.run.run_date}")
    first, second, *_ = run.stops
    price = PRODUCTS[0][2]
    for stop, sold in ((first, 12), (second, None)):
        await salesbus.record_visit(
            session,
            organisation_id=ORGANISATION_ID,
            actor_id=keeper,
            run_id=run.run.id,
            payload=SalesbusVisitCreate(
                id=sample_id(f"visit:{run.run.run_date}:{stop.position}"),
                stop_id=stop.id,
                outcome=VisitOutcome.VISITED if sold else VisitOutcome.SKIPPED,
                arrived_at=utc_now(),
                lines=[
                    SalesbusVisitLineCreate(
                        product_id=units[0].product_id,
                        quantity=sold,
                        unit_price_minor=price,
                    )
                ]
                if sold
                else [],
                cash_collected_minor=sold * price if sold else None,
                skip_reason=None if sold else "SAMPLE: closed today",
            ),
        )
