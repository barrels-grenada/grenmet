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
    other_parts,
    part_to_tell,
)
from src.cap.schemas import CapAlertPublic, CapInfoPublic


def _start(info: CapInfoPublic) -> datetime | None:
    """When its weather begins, as the sheets say it."""
    return info.onset or info.effective


def _begins_by(info: CapInfoPublic, until: datetime | None) -> bool:
    start = _start(info)
    return until is None or start is None or _as_naive(start) <= _as_naive(until)


def _started(info: CapInfoPublic, instant: datetime) -> bool:
    start = _start(info)
    return start is None or _as_naive(start) <= instant


def _parts_for_snapshot(
    parts: list[CapInfoPublic], captured: datetime, issue: datetime
) -> list[CapInfoPublic]:
    """The parts a product captured now and issued at ``issue`` tells of: at most three.

    The strongest in force at the capture, the strongest in force at the issue and the
    strongest of all that are not over, each once. No part hides a danger of another
    moment.
    """
    in_force = [
        [
            part
            for part in parts
            if _started(part, moment) and not has_ended(part, moment)
        ]
        for moment in (captured, issue)
    ]
    chosen: list[CapInfoPublic] = []
    for group in (parts, *in_force):
        # ``part_to_tell`` measures "over" at the capture; every part here outlasts it.
        part = part_to_tell(group, captured)
        if part is not None and not any(part is other for other in chosen):
            chosen.append(part)
    return chosen


def _warning(
    alert: CapAlertPublic, info: CapInfoPublic, *, more_parts: bool
) -> ActiveWarning:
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
        more_parts=more_parts,
    )


async def active_warnings(
    session: AsyncSession,
    now: datetime,
    until: datetime | None = None,
    at: datetime | None = None,
) -> ActiveWarnings:
    from . import public_queries

    captured = _as_naive(now)
    issue = max(captured, _as_naive(at)) if at else captured
    # One more than the lists give, to know when there are more.
    limit = public_queries.ACTIVE_LIMIT
    alerts = await public_queries.public_latest_active(
        session=session, now=captured, limit=limit + 1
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
            chosen = _parts_for_snapshot(warns, captured, issue)
        else:
            strongest = part_to_tell(warns, captured)
            chosen = [strongest] if strongest else []
        for info in chosen:
            unlisted = [part for part in warns if not any(part is c for c in chosen)]
            # Said once, with the strongest part.
            more = info is chosen[0] and bool(
                other_parts([info, *unlisted], info, captured)
            )
            warnings.append(_warning(alert, info, more_parts=more))
    return ActiveWarnings(warnings, complete=len(alerts.data) <= limit)


def register() -> None:
    advisory_sources.register_source(active_warnings)
