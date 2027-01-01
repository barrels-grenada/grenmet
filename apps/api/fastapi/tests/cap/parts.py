"""Published messages with several parts, for the tests of what each channel tells."""

from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import (
    CapAlert,
    CapArea,
    CapCertainty,
    CapInfo,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapUrgency,
)
from src.hazard_library.cap_codes import CapSeverity
from src.utils.datetime import utc_now
from tests.cap.test_dispatch import _add_published_alert

HOUR = timedelta(hours=1)
SQUARE = [[-61.8, 12.0], [-61.6, 12.0], [-61.6, 12.2], [-61.8, 12.0]]


async def message(
    db: AsyncSession, msg_type: CapMessageType = CapMessageType.ALERT, **fields: object
) -> CapAlert:
    """A published Public Actual message without a text of its own."""
    row = await _add_published_alert(db, with_info=False)
    row.msg_type = msg_type
    for name, value in fields.items():
        setattr(row, name, value)
    await db.commit()
    return row


async def add_part(
    db: AsyncSession,
    row: CapAlert,
    area: str,
    severity: CapSeverity,
    starts: float,
    ends: float,
    *,
    all_clear: bool = False,
    language: str = "en",
    now: datetime | None = None,
) -> datetime:
    """Give a message a part for ``area``, from and until so many hours from now.

    Parts that must have equal times take one ``now``: a minute can pass between two
    calls. Returns its start.
    """
    now = (now or utc_now()).replace(second=0, microsecond=0)
    info = CapInfo(
        alert_id=row.id,
        # Written in the order of the start, so the first part is never the answer by
        # chance when the later one is asked for.
        sequence=int(starts) + 100,
        event="Heavy rain",
        language=language,
        urgency=CapUrgency.EXPECTED,
        severity=severity,
        certainty=CapCertainty.LIKELY,
        headline=f"{severity.value} rain in the {area}",
        description=f"Made-up text for the {area}.",
        effective=now + starts * HOUR,
        expires=now + ends * HOUR,
        response_types=["AllClear"] if all_clear else [],
    )
    db.add(info)
    await db.flush()
    db.add(CapArea(info_id=info.id, area_desc=area, polygons=[SQUARE]))
    await db.commit()
    return now + starts * HOUR


async def now_and_later(db: AsyncSession) -> tuple[CapAlert, datetime]:
    """Moderate in the north now, Extreme in the south in four hours; and that start."""
    row = await message(db)
    await add_part(db, row, "North", CapSeverity.MODERATE, -1, 6)
    start = await add_part(db, row, "South", CapSeverity.EXTREME, 4, 9)
    return row, start


async def refer(
    db: AsyncSession,
    row: CapAlert,
    earlier: CapAlert,
    *,
    hours_ago: float,
    state: CapLifecycleState = CapLifecycleState.CANCELLED,
    sequence: int = 0,
) -> None:
    """Publishing ``row`` ended ``earlier`` so many hours ago: one instant in both."""
    db.add(
        CapReference(
            alert_id=row.id,
            sender=earlier.sender,
            identifier=earlier.identifier,
            sent=earlier.sent,
            sequence=sequence,
        )
    )
    earlier.lifecycle_state = state
    earlier.expired_at = row.published_at = row.sent = utc_now() - hours_ago * HOUR
    await db.commit()


async def cancel_of_two(db: AsyncSession) -> CapAlert:
    """One Cancel without a text that ended two warnings; the second is the stronger.

    It also refers to the message that the first of them had replaced (#913).
    """
    cancel = await message(db, CapMessageType.CANCEL, note="Issued in error")
    for sequence, (area, severity, state) in enumerate(
        (
            ("North", CapSeverity.MODERATE, CapLifecycleState.CANCELLED),
            ("South", CapSeverity.SEVERE, CapLifecycleState.CANCELLED),
            ("East", CapSeverity.EXTREME, CapLifecycleState.EXPIRED),
        )
    ):
        warning = await message(db)
        await add_part(db, warning, area, severity, -1, 6)
        await refer(db, cancel, warning, hours_ago=0, state=state, sequence=sequence)
    return cancel
