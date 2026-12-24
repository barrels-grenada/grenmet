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
from src.cap.schemas import CapInfoPublic


def _start(info: CapInfoPublic) -> datetime | None:
    """When its weather begins, as the sheets say it."""
    return info.onset or info.effective


def _begins_by(info: CapInfoPublic, until: datetime | None) -> bool:
    start = _start(info)
    return until is None or start is None or _as_naive(start) <= _as_naive(until)


def _started(info: CapInfoPublic, instant: datetime) -> bool:
    start = _start(info)
    return start is None or _as_naive(start) <= instant


def _part_for_issue(
    parts: list[CapInfoPublic], captured: datetime, issue: datetime
) -> CapInfoPublic | None:
    """The part a product captured now and issued at ``issue`` tells of.

    The strongest that is not over at the issue. When all of those start only after
    the issue, a part in force at the capture goes first: it is the danger now.
    """
    left = [part for part in parts if not has_ended(part, issue)]
    if not any(_started(part, issue) for part in left):
        left = [part for part in parts if _started(part, captured)] or left
    return part_to_tell(left, captured)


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
        info = _part_for_issue(warns, captured, issue)
        if info is None:
            continue
        others = other_parts(warns, info, captured)
        parameters: dict[str, str] = {}
        for parameter in info.parameters:
            parameters.setdefault(parameter.value_name, str(parameter.value))
        warnings.append(
            ActiveWarning(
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
                other_parts=""
                if not others
                else "now"
                if any(
                    _started(other, issue) and not has_ended(other, issue)
                    for other in others
                )
                else "later",
            )
        )
    return ActiveWarnings(warnings, complete=len(alerts.data) <= limit)


def register() -> None:
    advisory_sources.register_source(active_warnings)
