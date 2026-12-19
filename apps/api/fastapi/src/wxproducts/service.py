import logging
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outlook_hooks
from src.auth import placeholders
from src.auth.models import User
from src.database import async_session_factory
from src.utils.timezones import local_time

from . import guidance, transitions, validation
from .exceptions import ProductValidationError, RevisionConflict
from .models import (
    AuthoredProduct,
    AviationDraft,
    AviationDraftRevision,
    ProductRevision,
)
from .schemas import (
    AviationDraftWrite,
    AviationKind,
    IssueDetails,
    ProductKind,
    ProductPdfSource,
    ProductPdfSourceAdapter,
    ProductWrite,
    ProductWriteAdapter,
    PublishedProduct,
    PublishedProductAdapter,
    StoredProduct,
    StoredProductAdapter,
    stored_record,
    values_as_dict,
)
from .validation import ISSUE_HOURS

logger = logging.getLogger(__name__)


def is_current(product: PublishedProduct, now: datetime) -> bool:
    values = product.values
    try:
        if isinstance(values, IssueDetails):
            issued_value = values.issuedAt or ""
            valid_from_value = values.validFrom or ""
            valid_to_value = values.validTo or ""
        else:
            issued_value = values.get("issuedAt", "")
            valid_from_value = values.get("validFrom", "")
            valid_to_value = values.get("validTo", "")
        if product.kind in ISSUE_HOURS:
            day = issued_value[:10]
            issued = local_time(f"{day}T{ISSUE_HOURS[product.kind]:02}:00")
            start = issued
            end = issued.replace(hour=7) + timedelta(
                days=5 if product.kind == "evening" else 1
            )
        else:
            issued = local_time(issued_value)
            start = local_time(valid_from_value)
            end = local_time(valid_to_value)
        published = datetime.fromisoformat(product.publishedAt)
        return published <= now and issued <= now and start <= now < end
    except ValueError, OverflowError:
        return False


FORECASTER_ID = "forecasterId"
FORMER_STAFF = "Former staff member"


NEUTRAL_BYLINE = "GMS forecaster"


def _shown_name(first: str | None, last: str | None, email: str) -> str:
    """The name shown for an account. An anonymised account (placeholder email) is
    former staff; an account with no name is neutral. An email is never shown."""
    if placeholders.is_placeholder_email(email):
        return FORMER_STAFF
    return " ".join(part for part in (first, last) if part) or NEUTRAL_BYLINE


def display_name(user: User) -> str:
    return _shown_name(user.first_name, user.last_name, user.email)


async def _shown_names(
    main_session: AsyncSession, ids: Collection[UUID]
) -> dict[str, str]:
    """Names for user ids, reading only the columns the name needs."""
    if not ids:
        return {}
    rows = await main_session.execute(
        select(User.id, User.first_name, User.last_name, User.email).where(
            User.id.in_(ids)
        )
    )
    return {str(r.id): _shown_name(r.first_name, r.last_name, r.email) for r in rows}


async def name_forecasters(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Put the forecaster's name on product content that stores the id only (#3423).

    Each row is a dict with ``values`` (draft, published snapshot or revision
    content). A row with ``forecasterId`` gets ``forecaster`` from the main database
    (an account no longer found reads as former staff) and loses the id; a row
    written before #3423 keeps the name it stored. Returns copies.
    """
    ids: dict[str, UUID] = {}
    for row in rows:
        values = row.get("values")
        if isinstance(values, dict) and isinstance(values.get(FORECASTER_ID), str):
            try:
                ids[values[FORECASTER_ID]] = UUID(values[FORECASTER_ID])
            except ValueError:
                continue
    found: dict[str, str] = {}
    if ids:
        try:
            async with async_session_factory() as main_session:
                found = await _shown_names(main_session, ids.values())
        except (SQLAlchemyError, OSError, TimeoutError) as exc:
            # A name lookup must not take the weather read down; no personal data.
            logger.warning(
                "Forecaster names unavailable (%s); showing a neutral byline",
                type(exc).__name__,
            )
            found = dict.fromkeys(ids, NEUTRAL_BYLINE)
    named: list[dict[str, Any]] = []
    for row in rows:
        values = row.get("values")
        if isinstance(values, dict) and FORECASTER_ID in values:
            stamped = {k: v for k, v in values.items() if k != FORECASTER_ID}
            stamped["forecaster"] = found.get(str(values[FORECASTER_ID]), FORMER_STAFF)
            row = {**row, "values": stamped}
        named.append(row)
    return named


async def stored_products(rows: list[AuthoredProduct]) -> list[StoredProduct]:
    """Authored products as the desk reads them, with the forecaster's name."""
    named = await name_forecasters([stored_record(row) for row in rows])
    return [StoredProductAdapter.validate_python(row) for row in named]


async def list_published_products(
    session: AsyncSession, kind: ProductKind | None, *, now: datetime | None = None
) -> list[PublishedProduct]:
    # Public snapshots only; all authoring is owned by this module.
    # Never register weather tables in the main database's Alembic metadata.
    query = "SELECT published FROM authored_products WHERE published IS NOT NULL"
    parameters: dict[str, str] = {}
    if kind is not None:
        query += " AND kind = :kind"
        parameters["kind"] = kind
    rows = await session.execute(text(query), parameters)
    instant = now if now is not None else datetime.now(UTC)
    products: list[PublishedProduct] = []
    for row in await name_forecasters(
        [row for row in rows.scalars() if row is not None]
    ):
        try:
            products.append(PublishedProductAdapter.validate_python(row))
        except ValidationError:
            logger.warning("Ignoring invalid published weather product row")
    return sorted(
        (product for product in products if is_current(product, instant)),
        key=lambda product: values_as_dict(product.values).get("issuedAt", ""),
        reverse=True,
    )


# Outlook validity is Grenada wall-clock text; anything that is not exactly
# YYYY-MM-DDTHH:MM never casts (NULL, so the outlook is not selected).
CURRENT_OUTLOOK_SQL = """
SELECT published FROM authored_products
WHERE kind = 'outlook' AND published IS NOT NULL
  AND CASE WHEN published #>> '{values,validFrom}' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$'
      THEN (published #>> '{values,validFrom}')::timestamp AT TIME ZONE 'America/Grenada'
      END <= :now
  AND CASE WHEN published #>> '{values,validTo}' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$'
      THEN (published #>> '{values,validTo}')::timestamp AT TIME ZONE 'America/Grenada'
      END > :now
ORDER BY published #>> '{values,issuedAt}' DESC, id
LIMIT 5
"""


async def latest_current_outlook(
    session: AsyncSession, *, now: datetime | None = None
) -> PublishedProduct | None:
    """The most recently issued current published outlook, chosen in SQL.

    The query only narrows to outlooks whose validity window contains now and
    returns a handful; ``is_current`` stays the rule, so this agrees with
    ``list_published_products`` without loading every published outlook.
    """
    instant = now if now is not None else datetime.now(UTC)
    try:
        # A savepoint, so a stored value Postgres cannot cast (2026-02-30T10:00
        # passes the shape check) fails this statement and nothing else.
        async with session.begin_nested():
            rows = list(
                (
                    await session.execute(text(CURRENT_OUTLOOK_SQL), {"now": instant})
                ).scalars()
            )
    except DBAPIError:
        logger.warning("Unreadable outlook validity; using the full current check")
        current = await list_published_products(session, "outlook", now=instant)
        return current[0] if current else None
    for row in await name_forecasters(rows):
        try:
            product = PublishedProductAdapter.validate_python(row)
        except ValidationError:
            logger.warning("Ignoring invalid published weather product row")
            continue
        if is_current(product, instant):
            return product
    return None


# Newest publication first. Future-dated snapshots are excluded in SQL so they
# never take a place in the limit; a publishedAt that is not an ISO timestamp
# casts to NULL and is left out.
ISSUED_PRODUCTS_SQL = """
SELECT published FROM (
  SELECT id, published,
    CASE WHEN published ->> 'publishedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}'
      THEN (published ->> 'publishedAt')::timestamptz END AS published_at
  FROM authored_products WHERE published IS NOT NULL
) AS issued
WHERE published_at <= :now
ORDER BY published_at DESC, id
LIMIT :limit
"""


async def list_issued_products(
    session: AsyncSession, *, limit: int, now: datetime | None = None
) -> list[tuple[PublishedProduct, bool]]:
    """The most recently published snapshots, current or not, newest first.

    Ordered in SQL by the snapshot's publication time; a snapshot published in
    the future (clock skew) or that no longer validates is left out.
    """
    instant = now if now is not None else datetime.now(UTC)
    rows = await session.execute(
        text(ISSUED_PRODUCTS_SQL), {"limit": limit, "now": instant}
    )
    issued: list[tuple[PublishedProduct, bool]] = []
    for row in await name_forecasters(list(rows.scalars())):
        try:
            product = PublishedProductAdapter.validate_python(row)
            if datetime.fromisoformat(product.publishedAt) > instant:
                continue
        except ValidationError, ValueError:
            logger.warning("Ignoring invalid published weather product row")
            continue
        issued.append((product, is_current(product, instant)))
    return issued


async def get_published_product(
    session: AsyncSession, product_id: UUID, *, now: datetime | None = None
) -> tuple[PublishedProduct, bool] | None:
    """The published snapshot and whether it is current; None when withdrawn."""
    row = (
        await session.execute(
            text(
                "SELECT published FROM authored_products "
                "WHERE id = :id AND published IS NOT NULL"
            ),
            {"id": product_id},
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    try:
        product = PublishedProductAdapter.validate_python(
            (await name_forecasters([row]))[0]
        )
    except ValidationError:
        logger.warning("Ignoring invalid published weather product row")
        return None
    instant = now if now is not None else datetime.now(UTC)
    try:
        if datetime.fromisoformat(product.publishedAt) > instant:
            return None
    except ValueError:
        return None
    return product, is_current(product, instant)


async def list_authored(
    session: AsyncSession,
    kind: ProductKind | None,
    issue_date: date | None,
    *,
    allowed_kinds: list[str] | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[AuthoredProduct]:
    issued = AuthoredProduct.draft["values"]["issuedAt"].astext
    from sqlalchemy import func, or_

    statement = select(AuthoredProduct)
    if allowed_kinds is not None:
        statement = statement.where(AuthoredProduct.kind.in_(allowed_kinds))
    if kind is not None:
        statement = statement.where(AuthoredProduct.kind == kind)
    if issue_date is not None:
        statement = statement.where(
            or_(
                func.coalesce(issued, "") == "",
                func.left(issued, 10) == issue_date.isoformat(),
            ),
        )
    statement = (
        statement.order_by(AuthoredProduct.updated_at.desc(), AuthoredProduct.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return list((await session.execute(statement)).scalars())


async def actor_names(
    main_session: AsyncSession,
    rows: list[ProductRevision] | list[AviationDraftRevision] | list[AviationDraft],
) -> dict[str, str]:
    """Names for the actors of history rows, looked up in the main database.

    The revision trails store the user id only. A row written before 0007 keeps its
    stored name; a user no longer found shows as "Former staff member".
    """
    ids: dict[str, UUID] = {}
    for row in rows:
        try:
            ids[row.actor_id] = UUID(row.actor_id)
        except ValueError:
            continue
    try:
        found = await _shown_names(main_session, ids.values())
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        # The main database is down: show a neutral name rather than fail the
        # desk route. Log the error class only, never a name (#4084).
        logger.warning(
            "Actor names unavailable (%s); showing a neutral name", type(exc).__name__
        )
        return {row.actor_id: NEUTRAL_BYLINE for row in rows}
    return {
        row.actor_id: found.get(row.actor_id) or row.actor_name or FORMER_STAFF
        for row in rows
    }


async def _actor_names_own_session(
    rows: list[ProductRevision] | list[AviationDraftRevision] | list[AviationDraft],
) -> dict[str, str]:
    """``actor_names`` on a short main-database session; a down database is neutral."""
    try:
        async with async_session_factory() as main_session:
            return await actor_names(main_session, rows)
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        logger.warning(
            "Actor names unavailable (%s); showing a neutral name", type(exc).__name__
        )
        return {row.actor_id: NEUTRAL_BYLINE for row in rows}


@dataclass(frozen=True)
class ProductHistoryRow:
    revision: int
    action: str
    content: dict[str, Any]
    actor_id: str
    actor_name: str
    change_summary: str
    created_at: datetime


@dataclass(frozen=True)
class AviationHistoryRow:
    revision: int
    content: dict[str, Any]
    actor_id: str
    actor_name: str
    recorded_at: datetime


async def product_history_rows(
    rows: list[ProductRevision],
) -> list[ProductHistoryRow]:
    """History rows with the actor name looked up in the main database.

    The trails live in the weather database and keep only the user id, so a short
    main-database session is opened here and the result is detached from the ORM.
    """
    names = await _actor_names_own_session(rows)
    return [
        ProductHistoryRow(
            row.revision,
            row.action,
            row.content,
            row.actor_id,
            names[row.actor_id],
            row.change_summary,
            row.created_at,
        )
        for row in rows
    ]


async def aviation_draft_names(rows: list[AviationDraft]) -> dict[str, str]:
    """Names for the actors of aviation drafts, looked up in the main database."""
    return await _actor_names_own_session(rows)


async def aviation_history_rows(
    rows: list[AviationDraftRevision],
) -> list[AviationHistoryRow]:
    names = await _actor_names_own_session(rows)
    return [
        AviationHistoryRow(
            row.revision,
            row.content,
            row.actor_id,
            names[row.actor_id],
            row.recorded_at,
        )
        for row in rows
    ]


async def history(
    session: AsyncSession, product_id: UUID, allowed_kinds: list[str]
) -> list[ProductHistoryRow]:
    statement = (
        select(ProductRevision)
        .join(AuthoredProduct, ProductRevision.product_id == AuthoredProduct.id)
        .where(
            ProductRevision.product_id == product_id,
            AuthoredProduct.kind.in_(allowed_kinds),
        )
        .order_by(ProductRevision.revision.desc())
        .limit(100)
    )
    rows = list((await session.execute(statement)).scalars())
    return await product_history_rows(rows)


async def bulletin_reference(
    session: AsyncSession,
    kind: str,
    values: dict[str, str],
    previous: AuthoredProduct | None,
) -> str:
    """Hidden year-based archive reference for an alert, e.g. GMS-MARINE-2026-004.

    Set once, on the first save, from the count of this hazard's alerts already
    referenced in the issue year; kept on every later revision (owner decision
    1, #1197). Always computed here: a value posted by the client is ignored.
    The count and assignment run under a transaction-scoped advisory lock per
    hazard and year, so two first saves cannot take the same number. The
    per-event bulletin number is separate and proposed by the desk.
    """
    if previous is not None:
        kept = str(
            values_as_dict(previous.draft.get("values", {})).get("reference", "")
        )
        if kept.strip():
            return kept
    year = values.get("issuedAt", "")[:4]
    if not year.isdigit():
        return ""
    from sqlalchemy import func

    # Held until this write commits, so the next save counts this one.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtext(f"wxproducts-reference:{kind}:{year}")
            )
        )
    )
    stored = AuthoredProduct.draft["values"]
    count = (
        await session.execute(
            select(func.count())
            .select_from(AuthoredProduct)
            .where(
                AuthoredProduct.kind == kind,
                func.left(stored["issuedAt"].astext, 4) == year,
                func.coalesce(stored["reference"].astext, "") != "",
            )
        )
    ).scalar_one()
    return f"GMS-{kind.upper()}-{year}-{count + 1:03d}"


async def write_product(
    session: AsyncSession,
    body: ProductWrite,
    actor: User,
    *,
    advisories: str | None = None,
) -> AuthoredProduct:
    normalized = validation.normalize(
        body.kind,
        guidance.compose(body.kind, values_as_dict(body.values), body.guidance),
        forecaster=display_name(actor),
        advisories=advisories,
    )
    body = ProductWriteAdapter.validate_python(
        {**body.model_dump(mode="json", exclude={"values"}), "values": normalized}
    )
    errors = validation.validate(body)
    if errors:
        raise ProductValidationError(errors)
    async with session.begin():
        previous = (
            await session.execute(
                select(AuthoredProduct)
                .where(AuthoredProduct.id == body.id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if (previous.revision if previous else 0) != body.expectedRevision or (
            previous and previous.kind != body.kind
        ):
            raise RevisionConflict()
        transitions.guard_product(
            transitions.product_state(previous),
            body.action,
            refusal="This product is not published.",
        )
        revision = body.expectedRevision + 1
        now = datetime.now(UTC)
        values = {
            k: v
            for k, v in values_as_dict(body.values).items()
            if k not in ("forecaster", FORECASTER_ID)
        }
        if "forecaster" in normalized:
            # The byline is stored as the id only; reads put the name back (#3423).
            values[FORECASTER_ID] = str(actor.id)
        if body.kind in validation.BULLETIN_KINDS and body.action != "withdraw":
            # The reference is server-owned: a posted value is discarded.
            values = {k: v for k, v in values.items() if k != "reference"}
            reference = await bulletin_reference(session, body.kind, values, previous)
            if reference:
                values["reference"] = reference
        content = (
            previous.draft
            if body.action == "withdraw" and previous
            else {
                "kind": body.kind,
                "values": values,
                "guidance": body.guidance.model_dump(mode="json")
                if body.guidance
                else None,
            }
        )
        published = (
            {
                **content,
                "id": str(body.id),
                "revision": revision,
                "publishedAt": now.isoformat(timespec="milliseconds").replace(
                    "+00:00", "Z"
                ),
            }
            if body.action == "publish"
            else None
            if body.action == "withdraw"
            else previous.published
            if previous
            else None
        )
        if previous is None:
            product = (
                await session.execute(
                    insert(AuthoredProduct)
                    .values(
                        id=body.id,
                        kind=body.kind,
                        draft=content,
                        revision=revision,
                        published=published,
                        updated_at=now,
                    )
                    .on_conflict_do_nothing(index_elements=["id"])
                    .returning(AuthoredProduct)
                )
            ).scalar_one_or_none()
            if product is None:
                raise RevisionConflict("This product was already saved. Reload it.")
        else:
            product = previous
            product.draft, product.revision, product.published, product.updated_at = (
                content,
                revision,
                published,
                now,
            )
            session.add(product)
        session.add(
            ProductRevision(
                product_id=body.id,
                revision=revision,
                action=body.action,
                content=content,
                actor_id=str(actor.id),
                change_summary=body.changeSummary,
                created_at=now,
            )
        )
        await session.flush()
        # Derived tracked-system entries commit with the revision they index.
        await outlook_hooks.record_revision(
            session,
            kind=body.kind,
            product_id=body.id,
            revision=revision,
            action=body.action,
            content=content,
            created_at=now,
        )
    logger.info(
        "Weather product revision saved",
        extra={"product_id": str(body.id), "revision": revision, "action": body.action},
    )
    return product


async def save_aviation_draft(
    session: AsyncSession, body: AviationDraftWrite, actor: User
) -> AviationDraft:
    async with session.begin():
        previous = (
            await session.execute(
                select(AviationDraft)
                .where(AviationDraft.id == body.id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if (previous.revision if previous else 0) != body.expected_revision:
            raise RevisionConflict()
        if previous and (
            previous.kind != body.kind or previous.station != body.station
        ):
            raise RevisionConflict(
                "Report type and station cannot change on a saved draft. Start a new draft."
            )
        content = body.model_dump(mode="json", exclude={"id", "expected_revision"})
        now = datetime.now(UTC)
        values = {
            "kind": body.kind,
            "station": body.station,
            "content": content,
            "revision": body.expected_revision + 1,
            "actor_id": str(actor.id),
            # Id only (#3423): the name is looked up when the draft is shown.
            "actor_name": None,
            "updated_at": now,
        }
        if previous is None:
            row = (
                await session.execute(
                    insert(AviationDraft)
                    .values(id=body.id, **values)
                    .on_conflict_do_nothing(index_elements=["id"])
                    .returning(AviationDraft)
                )
            ).scalar_one_or_none()
            if row is None:
                raise RevisionConflict()
        else:
            row = previous
            for name, value in values.items():
                setattr(row, name, value)
            session.add(row)
        session.add(
            AviationDraftRevision(
                draft_id=body.id,
                revision=row.revision,
                content=content,
                actor_id=row.actor_id,
                recorded_at=now,
            )
        )
        await session.flush()
    return row


async def list_aviation_drafts(
    session: AsyncSession, kind: AviationKind, station: str
) -> list[AviationDraft]:
    return list(
        (
            await session.execute(
                select(AviationDraft)
                .where(AviationDraft.kind == kind, AviationDraft.station == station)
                .order_by(AviationDraft.updated_at.desc(), AviationDraft.id.desc())
                .limit(50)
            )
        ).scalars()
    )


async def aviation_history(
    session: AsyncSession, draft_id: UUID
) -> list[AviationHistoryRow]:
    rows = list(
        (
            await session.execute(
                select(AviationDraftRevision)
                .where(AviationDraftRevision.draft_id == draft_id)
                .order_by(AviationDraftRevision.revision.desc())
                .limit(100)
            )
        ).scalars()
    )
    return await aviation_history_rows(rows)


async def pdf_source(
    session: AsyncSession,
    product_id: UUID,
    revision: int,
    allowed_kinds: list[str] | None,
) -> ProductPdfSource:
    """One saved revision; ``allowed_kinds=None`` skips the kind filter (the
    caller then checks product access itself)."""
    from src.exceptions import NotFoundError

    statement = (
        select(ProductRevision, AuthoredProduct)
        .join(AuthoredProduct, ProductRevision.product_id == AuthoredProduct.id)
        .where(
            ProductRevision.product_id == product_id,
            ProductRevision.revision == revision,
        )
    )
    if allowed_kinds is not None:
        statement = statement.where(AuthoredProduct.kind.in_(allowed_kinds))
    row = (await session.execute(statement)).first()
    if row is None:
        raise NotFoundError("Saved product revision not found")
    record, product = row
    (named,) = await name_forecasters([record.content])
    return ProductPdfSourceAdapter.validate_python(
        {
            "product_id": product_id,
            "revision": revision,
            "kind": record.content["kind"],
            "values": named["values"],
            "guidance": record.content.get("guidance"),
            "action": record.action,
            "recorded_at": record.created_at,
            "current_publication": bool(
                product.published and product.published["revision"] == revision
            ),
        }
    )
