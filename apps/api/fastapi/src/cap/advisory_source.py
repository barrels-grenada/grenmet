"""CAP's part of the advisory snapshot (#3249): the public warnings in force.

Installed by ``register()`` from the CAP manifest's ``registrations``, so
``wxproducts`` imports no CAP code (see ``src/advisory_sources.py``).
"""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.advisory_sources import ActiveWarning, ActiveWarnings
from src.cap.common import _as_naive
from src.cap.leading import (
    has_ended,
    is_all_clear,
    main_language,
    part_to_tell,
    strongest_first,
)
from src.cap.levels import PRODUCT_PARAMETER
from src.cap.schemas import CapAlertPublic, CapInfoPublic


def _start(info: CapInfoPublic) -> datetime | None:
    """When its weather begins, as the sheets say it."""
    return info.onset or info.effective


def _begins_by(info: CapInfoPublic, until: datetime | None) -> bool:
    start = _start(info)
    return until is None or start is None or _as_naive(start) <= _as_naive(until)


def _level_areas_period(info: CapInfoPublic) -> tuple[object, ...]:
    """What makes two parts one entry: level, areas and period."""
    awareness = next(
        (p.value for p in info.parameters if p.value_name == "awareness_level"), ""
    )
    return (
        info.severity,
        str(awareness).lower().split(";")[:2],
        {area.area_desc.strip().casefold() for area in info.areas},
        _start(info),
        info.expires,
    )


def _told(info: CapInfoPublic) -> tuple[str | None, ...]:
    """What a sheet tells of a part beside its level, areas and period."""
    product = next(
        (str(p.value) for p in info.parameters if p.value_name == PRODUCT_PARAMETER),
        None,
    )
    return (
        info.event,
        info.description,
        info.instruction,
        info.certainty,
        product,
    )


def _entries(parts: list[CapInfoPublic]) -> list[CapInfoPublic]:
    """Every part, the strongest first, each once.

    A part is another's double only when its level, areas, period, language, words,
    certainty and product are all the same. A part in another language always stays:
    nothing in the alert says whether it is a translation or another danger.
    """
    entries: list[CapInfoPublic] = []
    for part in strongest_first(parts):
        if not any(
            _level_areas_period(part) == _level_areas_period(other)
            and main_language(part) == main_language(other)
            and _told(part) == _told(other)
            for other in entries
        ):
            entries.append(part)
    return entries


def _warning(alert: CapAlertPublic, info: CapInfoPublic) -> ActiveWarning:
    parameters: dict[str, str] = {}
    for parameter in info.parameters:
        parameters.setdefault(parameter.value_name, str(parameter.value))
    return ActiveWarning(
        identifier=alert.identifier,
        sent=alert.sent,
        event=info.event,
        certainty=info.certainty,
        severity=info.severity,
        description=info.description,
        instruction=info.instruction,
        onset=info.onset,
        effective=info.effective,
        expires=info.expires,
        parameters=parameters,
        areas=tuple(area.area_desc for area in info.areas),
    )


async def active_warnings(
    session: AsyncSession,
    now: datetime,
    until: datetime | None = None,
) -> ActiveWarnings:
    from . import public_queries

    captured = _as_naive(now)
    # One more than the lists give, to know when there are more.
    limit = public_queries.ACTIVE_LIMIT
    alerts = await public_queries.public_latest_active(
        session=session,
        now=captured,
        limit=limit + 1,
        sent_by=public_queries.AT_THE_READ,
    )
    warnings = []
    for alert in alerts.data[:limit]:
        # Copied into a product that is read later; each item carries its period. A
        # part that is over, an All Clear or one beyond the days asked for never
        # stands for the warning.
        warns = [
            info
            for info in alert.info
            if _begins_by(info, until)
            and not has_ended(info, captured)
            and not is_all_clear(info)
        ]
        if until is None:
            chosen = _entries(warns)
        else:
            strongest = part_to_tell(warns, captured)
            chosen = [strongest] if strongest else []
        warnings += [_warning(alert, info) for info in chosen]
    return ActiveWarnings(warnings, complete=len(alerts.data) <= limit)


def register() -> None:
    advisory_sources.register_source(active_warnings)
