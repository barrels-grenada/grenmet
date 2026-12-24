"""Summary of CAP alerts and GMS bulletins in force, captured into forecasts.

A forecast is a summary document: CAP alerts and hazard bulletins remain the
authoritative warnings. When a forecast is saved or previewed, the alerts and
bulletins in force are copied into its revision so the issued PDF records what
applied at the time, without a live join. The snapshot is JSON in the
`advisories` value (all product values are strings).
"""

import json
import logging
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Literal, cast, get_args
from uuid import UUID

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources, published_products
from src.advisory_snapshot import ITEM_LIMIT, SIZE_LIMIT, is_all_clear
from src.sectors import SECTORS_PARAMETER, parse_sectors
from src.sheet_format import local
from src.utils.timezones import GRENADA

from .schemas import BulletinNoticeType, SectorOutlook, SectorOutlookItem

logger = logging.getLogger(__name__)

BULLETIN_TITLES = {
    "cyclone": "Tropical cyclone",
    "marine": "Marine",
    "flood": "Flood",
    "thunderstorm": "Thunderstorm",
    "wind": "Wind",
    "heat": "Heat",
    "dust": "Dust haze",
    "coastal": "Coastal hazard",
    "tsunami": "Tsunami",
}
# Colour names follow CAP `awareness_level`; bulletins say "Amber".
COLOURS = {"green", "yellow", "orange", "red"}
COLOUR_RANK = {"red": 0, "orange": 1, "yellow": 2, "green": 3, "": 4}
NOTICE_TYPES: tuple[str, ...] = get_args(BulletinNoticeType)
# CAP certainty/severity mapped onto the IBF matrix axes. The colour a source
# declares is authoritative; the mapping only positions the matrix mark.
LIKELIHOOD_FROM_CERTAINTY = {
    "Observed": "High",
    "Likely": "Medium",
    "Possible": "Low",
    "Unlikely": "Very low",
}
IMPACT_FROM_SEVERITY = {
    "Minor": "Minor",
    "Moderate": "Significant",
    "Severe": "Severe",
    "Extreme": "Severe",
}
# Every free text in an item has a bound. Advice and areas shorten further, down
# to the floor, when the whole would not fit (`_document`).
TEXT_LIMIT = 400
TEXT_FLOOR = 100
AREAS_LIMIT = 200
TITLE_LIMIT = 100
WORD_LIMIT = 40
STORED_LIMITS = {
    "title": TITLE_LIMIT,
    "areas": AREAS_LIMIT,
    **dict.fromkeys(
        (
            "product",
            "likelihood",
            "impact",
            "validFrom",
            "validTo",
            "issuedAt",
            "noticeType",
        ),
        WORD_LIMIT,
    ),
}


def _clip(text: str | None, limit: int = TEXT_LIMIT) -> str:
    value = " ".join((text or "").split())
    return value if len(value) <= limit else f"{value[: limit - 1]}…"


def _iso(value: datetime | None) -> str:
    return value.astimezone(UTC).isoformat() if value else ""


def _colour(value: str) -> str:
    colour = value.strip().lower().replace("amber", "orange")
    return colour if colour in COLOURS else ""


def _stored(item: dict[str, str]) -> dict[str, str]:
    """The item as a snapshot keeps it. Only there: other readers get the full words."""
    return item | {
        key: _clip(item[key], limit)
        for key, limit in STORED_LIMITS.items()
        if key in item
    }


async def _cap_items(
    session: AsyncSession,
    now: datetime,
    until: datetime | None = None,
    at: datetime | None = None,
) -> tuple[list[dict[str, str]], bool]:
    """The warnings in force, and whether these are all of them."""
    items = []
    found = await advisory_sources.active_warnings(session, now, until, at)
    for alert in found.warnings:
        awareness = alert.parameters.get("awareness_level", "").split(";")
        product = alert.parameters.get("GMS:product") or "Alert"
        items.append(
            {
                "source": "CAP",
                "title": alert.event,
                "product": product,
                "colour": _colour(awareness[1]) if len(awareness) > 1 else "",
                "likelihood": LIKELIHOOD_FROM_CERTAINTY.get(alert.certainty, ""),
                "impact": IMPACT_FROM_SEVERITY.get(alert.severity, ""),
                "impacts": _clip(alert.description),
                "response": _clip(alert.instruction),
                "validFrom": _iso(alert.onset or alert.effective or alert.sent),
                "validTo": _iso(alert.expires),
                "reference": f"CAP {alert.identifier}",
                "identifier": alert.identifier,
                "areas": ", ".join(alert.areas),
                "issuedAt": _iso(alert.sent),
                **({"otherParts": "yes"} if alert.more_parts else {}),
                "sectors": ",".join(
                    parse_sectors(alert.parameters.get(SECTORS_PARAMETER))
                ),
            }
        )
    return items, found.complete


async def _bulletin_items(
    session: AsyncSession, now: datetime, at: datetime | None = None
) -> tuple[list[dict[str, str]], bool]:
    """The bulletins in force now and, for a product issued later, at its issue."""
    items = []
    products = {
        p.id: p for p in await published_products.list_current(session, now=now)
    }
    if at and at > now:
        later = await published_products.list_current(session, now=at)
        products |= {p.id: p for p in later}
    for product in products.values():
        if product.kind not in BULLETIN_TITLES:
            continue
        values = product.values
        title = BULLETIN_TITLES[product.kind]
        items.append(
            {
                "source": "Bulletin",
                "title": title,
                "product": "Bulletin",
                "colour": _colour(values.get("level", "")),
                "likelihood": values.get("likelihood", "").strip(),
                "impact": values.get("impact", "").strip(),
                "impacts": _clip(values.get("impacts")),
                "response": _clip(values.get("response")),
                "validFrom": values.get("validFrom", "").strip(),
                "validTo": values.get("validTo", "").strip(),
                "reference": f"GMS {title} bulletin r{product.revision}",
                "productId": str(product.id),
                "areas": values.get("area", "").strip(),
                "issuedAt": values.get("issuedAt", "").strip(),
                "sectors": ",".join(parse_sectors(values.get("sectors"))),
                "noticeType": values.get("notice", "").strip(),
            }
        )
    return items, True


async def snapshot(
    cap_session: AsyncSession | None,
    weather_session: AsyncSession | None,
    at: datetime | None = None,
) -> str:
    """JSON summary; `complete` is false when a source could not be read in full.

    One moment decides what is in force, is stored as the time of capture and is the
    time the sheets print. What ends before the issue at ``at`` is kept with its
    period: the product can be public from now on.
    """
    now = datetime.now(UTC)
    items: list[dict[str, str]] = []
    complete = True
    for loader, session in (
        (partial(_cap_items, now=now, at=at), cap_session),
        (partial(_bulletin_items, now=now, at=at), weather_session),
    ):
        if session is None:
            complete = False
            continue
        try:
            found, all_read = await loader(session)
            items.extend(found)
            complete = complete and all_read
        except SQLAlchemyError, OSError, TimeoutError:
            logger.warning("Advisory source unavailable for forecast snapshot")
            complete = False
        finally:
            # End the read's autobegun transaction; the caller may reuse the
            # session for `session.begin()` (write_product).
            if session.in_transaction():
                await session.rollback()
    items.sort(key=lambda item: COLOUR_RANK[item["colour"]])
    # All clear bulletins are recorded as information and never take one of
    # the advisory places.
    in_force = [item for item in items if not is_all_clear(item)]
    all_clear = [item for item in items if is_all_clear(item) and _began(item, now)]
    return _document(in_force, all_clear, captured_at=now, complete=complete)


def _document(
    in_force: list[dict[str, str]],
    all_clear: list[dict[str, str]],
    *,
    captured_at: datetime,
    complete: bool,
) -> str:
    """The snapshot as one product value: at most SIZE_LIMIT characters.

    It is measured as stored, so quotes and escapes count. Too long, the advice
    and areas are shortened; then All Clear lines are dropped, and last of all
    alerts, lowest colour first, which the sheet counts as left out.
    """
    kept = [_stored(item) for item in in_force[:ITEM_LIMIT]]
    # An All clear is one line on a sheet: its advice and areas are not printed.
    cleared = [
        _stored(item) | {"impacts": "", "response": "", "areas": ""}
        for item in all_clear[:ITEM_LIMIT]
    ]
    limit = TEXT_LIMIT
    while True:
        omitted = len(in_force) - len(kept)
        document = json.dumps(
            {
                "capturedAt": captured_at.isoformat(),
                "complete": complete,
                "items": kept + cleared,
                **({"omitted": omitted} if omitted else {}),
            },
            ensure_ascii=False,
        )
        if len(document) <= SIZE_LIMIT:
            return document
        if limit > TEXT_FLOOR:
            limit -= 50
            kept = [
                item
                | {
                    "impacts": _clip(item["impacts"], limit),
                    "response": _clip(item["response"], limit),
                    "areas": _clip(item["areas"], min(limit, AREAS_LIMIT)),
                }
                for item in kept
            ]
        elif cleared:
            cleared.pop()
        else:
            kept.pop()


def _moment(value: str) -> datetime | None:
    """A stored time as an aware datetime. Bulletin times are Grenada local."""
    parsed = local(value)
    if parsed is None or parsed.tzinfo:
        return parsed
    return parsed.replace(tzinfo=GRENADA)


def _began(item: dict[str, str], instant: datetime) -> bool:
    """An All clear only says that it is safe once it applies: the product can be public
    before then. A start that cannot be read is not taken for one."""
    if not item["validFrom"]:
        return True
    begins = _moment(item["validFrom"])
    return begins is not None and begins <= instant


def _applies(item: dict[str, str], start: datetime, end: datetime) -> bool:
    """True when the item's validity overlaps the window; no end means no expiry."""
    begins, ends = _moment(item["validFrom"]), _moment(item["validTo"])
    return (begins is None or begins <= end) and (ends is None or ends >= start)


async def sector_outlook(
    cap_session: AsyncSession | None,
    weather_session: AsyncSession | None,
    *,
    now: datetime,
    days: int,
) -> SectorOutlook:
    """Alerts and warnings that apply from today for `days` days, with sectors.

    Reads the same two sources as the forecast snapshot. Untagged items are
    returned with `affects_everyone` so the site can show them under every
    sector. `complete` is false when a source could not be read.
    """
    start = now.astimezone(GRENADA).replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=days)
    items: list[dict[str, str]] = []
    complete = True
    for loader, session in (
        (partial(_cap_items, now=now, until=end), cap_session),
        (partial(_bulletin_items, now=now), weather_session),
    ):
        if session is None:
            complete = False
            continue
        try:
            found, all_read = await loader(session)
            items.extend(found)
            complete = complete and all_read
        except SQLAlchemyError, OSError, TimeoutError:
            logger.warning("Advisory source unavailable for the sector outlook")
            complete = False
        finally:
            if session.in_transaction():
                await session.rollback()
    items = [item for item in items if _applies(item, start, end)]
    items.sort(
        key=lambda item: (
            COLOUR_RANK[item["colour"]],
            _moment(item["validFrom"]) or start,
        )
    )
    return SectorOutlook(
        as_of=now,
        window_start=start,
        window_end=end,
        complete=complete,
        items=[_outlook_item(item) for item in items],
    )


def _outlook_item(item: dict[str, str]) -> SectorOutlookItem:
    sectors = [s for s in item.get("sectors", "").split(",") if s]
    return SectorOutlookItem(
        source="CAP" if item["source"] == "CAP" else "Bulletin",
        title=item["title"],
        product=item["product"],
        colour=cast(
            "Literal['green', 'yellow', 'orange', 'red'] | None",
            item["colour"] or None,
        ),
        likelihood=item["likelihood"] or None,
        impact=item["impact"] or None,
        impacts=item["impacts"],
        response=item["response"],
        valid_from=_moment(item["validFrom"]),
        valid_to=_moment(item["validTo"]),
        reference=item["reference"],
        identifier=item.get("identifier") or None,
        product_id=UUID(product_id) if (product_id := item.get("productId")) else None,
        sectors=sectors,
        affects_everyone=not sectors,
        notice_type=_notice_type(item.get("noticeType", "")),
    )


def _notice_type(value: str) -> BulletinNoticeType | None:
    return cast("BulletinNoticeType", value) if value in NOTICE_TYPES else None
