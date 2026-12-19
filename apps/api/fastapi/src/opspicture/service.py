"""Ops picture read (ADR-0079 decision 4). Reads only; the handlers write."""

from collections.abc import Sequence

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants
from src.organisations.models import Membership
from src.utils.datetime import utc_now

from .models import PictureItem
from .schemas import OpsPicture, PictureItemPublic, PictureSection

#: Section key to the entitlement that feeds it, in display order. A switched-off
#: product leaves its section empty rather than failing the call.
SECTIONS: dict[str, str] = {
    "aviationmet": "aviationmet",
    "incidents": "incidents",
    "opslog": "opslog",
}

#: Section key to the other module's read key the caller must also hold. A section
#: that shows another module's free text (an ops log entry) is not an exception
#: to that module's own permission: without the key it is returned empty and off.
READ_KEYS: dict[str, str] = {
    "opslog": "opslog.entries.read",
    "incidents": "incidents.incidents.read",
}


async def _readable(
    session: AsyncSession, membership: Membership, entitled: set[str]
) -> set[str]:
    """The sections the caller may see: entitled, and the read key where one is set."""
    keys: set[str] = set()
    for key, product in SECTIONS.items():
        if product not in entitled:
            continue
        needed = READ_KEYS.get(key)
        if needed is None or await grants.has_org_permission(
            session, membership=membership, permission_key=needed
        ):
            keys.add(key)
    return keys


async def read_picture(
    session: AsyncSession, organisation_id: str, membership: Membership
) -> OpsPicture:
    """Every section of the organisation's current picture."""
    now = utc_now()
    entitled = await grants.entitled_products(session, organisation_id)
    visible = await _readable(session, membership, entitled)
    wanted = [key for key in SECTIONS if key in visible]
    rows: Sequence[PictureItem] = []
    if wanted:
        rows = (
            await session.scalars(
                select(PictureItem)
                .where(
                    PictureItem.organisation_id == organisation_id,
                    PictureItem.active.is_(True),
                    PictureItem.section.in_(wanted),
                    or_(
                        PictureItem.valid_until.is_(None),
                        PictureItem.valid_until > now,
                    ),
                )
                .order_by(PictureItem.occurred_at.desc(), PictureItem.source_id)
            )
        ).all()
    by_section: dict[str, list[PictureItemPublic]] = {key: [] for key in SECTIONS}
    for row in rows:
        by_section[row.section].append(
            PictureItemPublic(
                id=row.source_id,
                title=row.title,
                severity=row.severity,
                occurred_at=row.occurred_at,
                valid_until=row.valid_until,
                location=row.location,
                checks_done=row.checks_done,
                checks_total=row.checks_total,
            )
        )
    return OpsPicture(
        organisation_id=organisation_id,
        generated_at=now,
        sections=[
            PictureSection(key=key, enabled=key in visible, items=by_section[key])
            for key in SECTIONS
        ],
    )
