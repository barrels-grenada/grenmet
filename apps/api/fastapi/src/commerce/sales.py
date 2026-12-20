"""Sales, receipts and the day's takings (ADR-0063 section 4; MVP cut in #2667).

Online only: a signed-in seller records a completed cash sale, reads it back as a
receipt, and lists one Grenada calendar day with its total. A void is a reversal
sale (negated lines), never an edit: ``sale`` and ``sale_line`` are append-only
(triggers in migration ``commercesales20261204``).

Every query filters on ``organisation_id`` in SQL. Functions flush and never
commit; the router owns the transaction.

Sales record no stock movement: writing a stock ledger movement for each unit
line (and its reversal on a void) is not built (#2515 was the original note).
"""

import hashlib
import json
import logging
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.commerce import schemas, service
from src.commerce.constants import MAX_SALE_AMOUNT_MINOR, Currency, SaleKind
from src.commerce.exceptions import (
    ClientIdReusedError,
    SaleAlreadyVoidedError,
    SaleDateOutOfRangeError,
    SaleNotFoundError,
    SaleTenderTooSmallError,
    SaleTotalTooLargeError,
    SaleUnitNotFoundError,
    SaleVatRateMismatchError,
    VoidNotVoidableError,
)
from src.commerce.models import (
    Price,
    Product,
    ProductUnit,
    ReceiptCounter,
    Sale,
    SaleLine,
)
from src.commerce.vat import line_vat_minor
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc

logger = logging.getLogger(__name__)

SALE_ID_CONSTRAINT = "sale_pkey"
SALE_VOIDS_CONSTRAINT = "sale_voids_sale_id_key"
#: The days a listing accepts; outside them the UTC conversion could overflow.
EARLIEST_DAY = date(2000, 1, 1)
LATEST_DAY = date(2999, 12, 31)


@dataclass(frozen=True)
class Receipt:
    sale: Sale
    lines: list[SaleLine]
    voided_by_sale_id: uuid.UUID | None


@dataclass(frozen=True)
class SaleDay:
    day: date
    sale_count: int
    void_count: int
    total_minor: int
    vat_minor: int
    receipts: list[Receipt]
    count: int


def _request_hash(body: dict[str, Any]) -> str:
    canonical = json.dumps(body, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def derived_vat_rate_bp(settings: service.VatSettings, product: Product | None) -> int:
    """The VAT rate a line must carry: never the till's choice.

    0 unless the organisation is VAT registered, 0 for a zero-rated product,
    otherwise the organisation's standard rate. Custom amounts are standard-rated.
    """
    if not settings.vat_registered or (product is not None and product.zero_rated):
        return 0
    return settings.standard_rate_bp


async def _catalogue_prices(
    session: AsyncSession,
    *,
    organisation_id: str,
    product_ids: set[uuid.UUID],
    now: datetime,
) -> dict[uuid.UUID, int]:
    """The price in force at ``now`` for each product that has one (one query)."""
    if not product_ids:
        return {}
    rows = await session.execute(
        select(Price.product_id, Price.amount_minor)
        .where(
            Price.organisation_id == organisation_id,
            Price.product_id.in_(product_ids),
            Price.effective_from <= now,
        )
        .distinct(Price.product_id)
        .order_by(Price.product_id, Price.effective_from.desc())
    )
    return dict(rows.tuples().all())


async def _next_receipt_number(session: AsyncSession, organisation_id: str) -> int:
    """Takes the organisation's next receipt number (row-locked until commit)."""
    statement = (
        pg_insert(ReceiptCounter)
        .values(organisation_id=organisation_id, last_number=1)
        .on_conflict_do_update(
            index_elements=[ReceiptCounter.organisation_id],
            set_={"last_number": ReceiptCounter.last_number + 1},
        )
        .returning(ReceiptCounter.last_number)
    )
    number = await session.scalar(statement)
    if number is None:
        raise RuntimeError("receipt counter returned no row")
    return int(number)


async def _stored(
    session: AsyncSession, *, organisation_id: str, sale_id: uuid.UUID
) -> Sale | None:
    sale: Sale | None = await session.scalar(
        select(Sale).where(Sale.id == sale_id, Sale.organisation_id == organisation_id)
    )
    return sale


async def _replay(
    session: AsyncSession, *, organisation_id: str, sale_id: uuid.UUID, digest: str
) -> Receipt | None:
    """The stored receipt for a retried client ID, or ``id_reused`` for another body.

    An ID used in another organisation is invisible here, and its insert fails on
    the primary key, which is also answered ``id_reused`` (see ``_insert``).
    """
    existing = await _stored(session, organisation_id=organisation_id, sale_id=sale_id)
    if existing is None:
        return None
    if existing.request_hash != digest:
        raise ClientIdReusedError()
    return await get_receipt(session, organisation_id=organisation_id, sale_id=sale_id)


async def _insert(
    session: AsyncSession,
    *,
    organisation_id: str,
    sale: Sale,
    lines: list[SaleLine],
) -> Receipt:
    """Numbers and saves a sale with its lines; maps only the named conflicts."""
    try:
        async with session.begin_nested():
            sale.receipt_number = await _next_receipt_number(session, organisation_id)
            session.add(sale)
            await session.flush()
            for line in lines:
                line.sale_id = sale.id
                session.add(line)
            await session.flush()
    except IntegrityError as exc:
        constraint = service.constraint_name(exc)
        if constraint == SALE_ID_CONSTRAINT:
            # A concurrent retry won the race, or the ID is another organisation's.
            replay = await _replay(
                session,
                organisation_id=organisation_id,
                sale_id=sale.id,
                digest=sale.request_hash,
            )
            if replay is None:
                raise ClientIdReusedError() from exc
            return replay
        if constraint == SALE_VOIDS_CONSTRAINT:
            raise SaleAlreadyVoidedError() from exc
        raise
    return Receipt(sale=sale, lines=lines, voided_by_sale_id=None)


async def create_sale(
    session: AsyncSession,
    *,
    organisation_id: str,
    actor_id: uuid.UUID,
    payload: schemas.SaleCreate,
) -> tuple[Receipt, bool]:
    """Records a cash sale. Returns ``(receipt, created)``; False on a retry."""
    digest = _request_hash(
        {"kind": SaleKind.SALE.value, **payload.model_dump(mode="json")}
    )
    replay = await _replay(
        session, organisation_id=organisation_id, sale_id=payload.id, digest=digest
    )
    if replay is not None:
        return replay, False

    unit_ids = {line.product_unit_id for line in payload.lines if line.product_unit_id}
    units: dict[uuid.UUID, tuple[ProductUnit, Product]] = {}
    if unit_ids:
        result = await session.execute(
            select(ProductUnit, Product)
            .join(Product, Product.id == ProductUnit.product_id)
            .where(
                ProductUnit.id.in_(unit_ids),
                ProductUnit.organisation_id == organisation_id,
                Product.organisation_id == organisation_id,
            )
        )
        units = {unit.id: (unit, product) for unit, product in result.tuples().all()}
        if set(units) != unit_ids:
            raise SaleUnitNotFoundError()

    now = utc_now()
    catalogue = await _catalogue_prices(
        session,
        organisation_id=organisation_id,
        product_ids={product.id for _, product in units.values()},
        now=now,
    )
    settings = await service.get_settings(session, organisation_id=organisation_id)
    lines: list[SaleLine] = []
    for number, item in enumerate(payload.lines, start=1):
        line_total = item.quantity * item.unit_price_minor
        if line_total > MAX_SALE_AMOUNT_MINOR:
            raise SaleTotalTooLargeError()
        product: Product | None = None
        description = item.description
        if item.product_unit_id is not None:
            unit, product = units[item.product_unit_id]
            description = f"{product.name} ({unit.name})"
        rate = derived_vat_rate_bp(settings, product)
        if item.vat_rate_bp != rate:
            raise SaleVatRateMismatchError()
        lines.append(
            SaleLine(
                id=uuid.uuid4(),
                organisation_id=organisation_id,
                line_number=number,
                product_id=None if product is None else product.id,
                product_unit_id=item.product_unit_id,
                description=description or "",
                quantity=item.quantity,
                unit_price_minor=item.unit_price_minor,
                catalogue_price_minor=(
                    None if product is None else catalogue.get(product.id)
                ),
                line_total_minor=line_total,
                vat_rate_bp=rate,
                vat_minor=line_vat_minor(line_total, rate),
            )
        )
    total = sum(line.line_total_minor for line in lines)
    if total > MAX_SALE_AMOUNT_MINOR:
        raise SaleTotalTooLargeError()
    if payload.tendered_minor < total:
        raise SaleTenderTooSmallError()

    sale = Sale(
        id=payload.id,
        organisation_id=organisation_id,
        kind=SaleKind.SALE.value,
        voids_sale_id=None,
        currency=Currency.XCD.value,
        total_minor=total,
        vat_minor=sum(line.vat_minor for line in lines),
        tendered_minor=payload.tendered_minor,
        change_minor=payload.tendered_minor - total,
        void_reason=None,
        request_hash=digest,
        sold_at=now,
        created_by=actor_id,
        created_at=now,
    )
    receipt = await _insert(
        session, organisation_id=organisation_id, sale=sale, lines=lines
    )
    created = receipt.sale is sale
    if created:
        logger.info(
            "Commerce sale recorded",
            extra={"organisation_id": organisation_id, "user_id": str(actor_id)},
        )
    return receipt, created


async def void_sale(
    session: AsyncSession,
    *,
    organisation_id: str,
    actor_id: uuid.UUID,
    sale_id: uuid.UUID,
    payload: schemas.SaleVoidCreate,
) -> tuple[Receipt, bool]:
    """Records a void: a reversal sale with every line negated. A sale voids once."""
    digest = _request_hash(
        {
            "kind": SaleKind.VOID.value,
            "sale_id": str(sale_id),
            **payload.model_dump(mode="json"),
        }
    )
    replay = await _replay(
        session, organisation_id=organisation_id, sale_id=payload.id, digest=digest
    )
    if replay is not None:
        return replay, False

    original = await get_receipt(
        session, organisation_id=organisation_id, sale_id=sale_id
    )
    if original.sale.kind != SaleKind.SALE.value:
        raise VoidNotVoidableError()
    if original.voided_by_sale_id is not None:
        raise SaleAlreadyVoidedError()

    lines = [
        SaleLine(
            id=uuid.uuid4(),
            organisation_id=organisation_id,
            line_number=line.line_number,
            product_id=line.product_id,
            product_unit_id=line.product_unit_id,
            description=line.description,
            quantity=-line.quantity,
            unit_price_minor=line.unit_price_minor,
            catalogue_price_minor=line.catalogue_price_minor,
            line_total_minor=-line.line_total_minor,
            vat_rate_bp=line.vat_rate_bp,
            vat_minor=-line.vat_minor,
        )
        for line in original.lines
    ]
    now = utc_now()
    total = -original.sale.total_minor
    void = Sale(
        id=payload.id,
        organisation_id=organisation_id,
        kind=SaleKind.VOID.value,
        voids_sale_id=original.sale.id,
        currency=original.sale.currency,
        total_minor=total,
        vat_minor=-original.sale.vat_minor,
        tendered_minor=0,
        change_minor=-total,
        void_reason=payload.reason,
        request_hash=digest,
        sold_at=now,
        created_by=actor_id,
        created_at=now,
    )
    receipt = await _insert(
        session, organisation_id=organisation_id, sale=void, lines=lines
    )
    created = receipt.sale is void
    if created:
        logger.info(
            "Commerce sale voided",
            extra={"organisation_id": organisation_id, "user_id": str(actor_id)},
        )
    return receipt, created


async def _receipts(
    session: AsyncSession, *, organisation_id: str, sales: list[Sale]
) -> list[Receipt]:
    """Loads the lines and voids of ``sales`` in two queries, keeping their order."""
    if not sales:
        return []
    ids = [sale.id for sale in sales]
    line_rows = await session.scalars(
        select(SaleLine)
        .where(SaleLine.organisation_id == organisation_id, SaleLine.sale_id.in_(ids))
        .order_by(SaleLine.sale_id, SaleLine.line_number)
    )
    lines: dict[uuid.UUID, list[SaleLine]] = {sale_id: [] for sale_id in ids}
    for line in line_rows.all():
        lines[line.sale_id].append(line)
    void_rows = await session.execute(
        select(Sale.voids_sale_id, Sale.id).where(
            Sale.organisation_id == organisation_id, Sale.voids_sale_id.in_(ids)
        )
    )
    voided_by = dict(void_rows.tuples().all())
    return [
        Receipt(
            sale=sale, lines=lines[sale.id], voided_by_sale_id=voided_by.get(sale.id)
        )
        for sale in sales
    ]


async def get_receipt(
    session: AsyncSession, *, organisation_id: str, sale_id: uuid.UUID
) -> Receipt:
    sale = await _stored(session, organisation_id=organisation_id, sale_id=sale_id)
    if sale is None:
        raise SaleNotFoundError()
    (receipt,) = await _receipts(session, organisation_id=organisation_id, sales=[sale])
    return receipt


async def list_day(
    session: AsyncSession,
    *,
    organisation_id: str,
    day: date,
    page: PaginationParams,
) -> SaleDay:
    """One Grenada calendar day: totals over the whole day, receipts newest first."""
    if not EARLIEST_DAY <= day <= LATEST_DAY:
        raise SaleDateOutOfRangeError()
    start = local_to_utc(day, time.min, GRENADA)
    end = local_to_utc(day + timedelta(days=1), time.min, GRENADA)
    scope = (
        Sale.organisation_id == organisation_id,
        Sale.sold_at >= start,
        Sale.sold_at < end,
    )
    totals = (
        await session.execute(
            select(
                func.count().filter(Sale.kind == SaleKind.SALE.value),
                func.count().filter(Sale.kind == SaleKind.VOID.value),
                func.coalesce(func.sum(Sale.total_minor), 0),
                func.coalesce(func.sum(Sale.vat_minor), 0),
            ).where(*scope)
        )
    ).one()
    sale_count, void_count, total_minor, vat_minor = totals
    rows = await session.scalars(
        select(Sale)
        .where(*scope)
        .order_by(Sale.sold_at.desc(), Sale.receipt_number.desc())
        .offset(page.skip)
        .limit(page.limit)
    )
    receipts = await _receipts(
        session, organisation_id=organisation_id, sales=list(rows.all())
    )
    return SaleDay(
        day=day,
        sale_count=int(sale_count),
        void_count=int(void_count),
        total_minor=int(total_minor),
        vat_minor=int(vat_minor),
        receipts=receipts,
        count=int(sale_count) + int(void_count),
    )
