"""Compare the number of a new alert with the last one published.

Advice only: nothing here may stop an alert, and it speaks only when it is sure. The
desk offers its number by a rule of its own (``proposeBulletinNumber`` in
``packages/gms/src/products.ts``).
"""

import logging
import re
from asyncio import timeout
from collections.abc import Mapping
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.product_values import local_time

from .filenames import PRODUCT_TITLES
from .models import AuthoredProduct, ProductRevision

logger = logging.getLogger(__name__)

# The desk stops waiting for a preview after 15 seconds.
CHECK_SECONDS = 5
NOT_CHECKED = (
    "The number could not be checked. Compare it with the last alert yourself."
)
_COUNTED = re.compile(r"[1-9][0-9]{0,2}")


def number_advice(
    kind: str, values: Mapping[str, str], last: Mapping[str, Any]
) -> list[str]:
    """What to say about the number, given the values of the last published alert."""
    try:
        issued = local_time(values.get("issuedAt") or "")
        in_force = (
            local_time(last.get("issuedAt") or "")
            <= issued
            <= local_time(last.get("validTo") or "")
        )
    except ValueError:
        return []
    label = (last.get("bulletinNumber") or "").strip()
    if (
        not in_force
        or (last.get("notice") or "").strip() == "All clear"
        or not _COUNTED.fullmatch(label)
        or (values.get("bulletinNumber") or "").strip() == str(int(label) + 1)
    ):
        return []
    return [
        f"The last {PRODUCT_TITLES[kind]} was number {label}. "
        "Check the number of this one."
    ]


async def _last_published(
    session: AsyncSession, kind: str, values: Mapping[str, str], own_id: UUID | None
) -> Mapping[str, Any] | None:
    """The values of the alert to compare with, or None when there is none."""
    published = AuthoredProduct.published["values"]
    same = [AuthoredProduct.kind == kind, published["issuedAt"].astext.is_not(None)]
    if kind == "cyclone":
        system = (values.get("systemName") or "").strip().lower()
        if not system:
            return None
        same.append(func.lower(func.btrim(published["systemName"].astext)) == system)
    # A correction publishes an alert again: its place is that of the first time.
    first = (
        select(
            ProductRevision.product_id,
            func.min(ProductRevision.created_at).label("at"),
            func.min(ProductRevision.id).label("id"),
        )
        .where(ProductRevision.action == "publish")
        .group_by(ProductRevision.product_id)
        .subquery()
    )
    if own_id is not None and await session.scalar(
        select(first.c.id).where(first.c.product_id == own_id)
    ):
        # Published before, so this is an edit or a correction, not the next alert.
        return None
    last: Mapping[str, Any] | None = await session.scalar(
        select(published)
        .join(first, first.c.product_id == AuthoredProduct.id)
        .where(*same)
        .order_by(first.c.at.desc(), first.c.id.desc())
        .limit(1)
    )
    return last


async def preview_warnings(
    session: AsyncSession | None,
    kind: str,
    values: dict[str, str],
    own_id: UUID | None,
) -> list[str]:
    """What the forecaster should know about the number. Never raises: it is advice."""
    if session is None:
        return [NOT_CHECKED]
    try:
        async with timeout(CHECK_SECONDS):
            last = await _last_published(session, kind, values, own_id)
        return number_advice(kind, values, last) if last else []
    except Exception:
        logger.exception("The bulletin number could not be checked")
        return [NOT_CHECKED]
