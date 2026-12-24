"""CAP's part of the advisory snapshot (#3249): the public warnings in force.

Installed by ``register()`` from the CAP manifest's ``registrations``, so
``wxproducts`` imports no CAP code (see ``src/advisory_sources.py``).
"""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.advisory_sources import ActiveWarning
from src.cap.common import _as_naive
from src.cap.leading import (
    has_ended,
    is_all_clear,
    other_parts,
    part_to_tell,
)
from src.cap.schemas import CapInfoPublic
from src.utils.datetime import utc_now


def _start(info: CapInfoPublic) -> datetime | None:
    """When its weather begins, as the sheets say it."""
    return info.onset or info.effective


def _begins_by(info: CapInfoPublic, until: datetime | None) -> bool:
    start = _start(info)
    return until is None or start is None or _as_naive(start) <= _as_naive(until)


async def active_warnings(
    session: AsyncSession,
    until: datetime | None = None,
    at: datetime | None = None,
) -> list[ActiveWarning]:
    from . import public_queries

    # The later of the capture and the issue: a part over by then is not chosen,
    # so it cannot take a warning that another part keeps in force off the sheet.
    now = _as_naive(utc_now())
    instant = max(now, _as_naive(at)) if at else now
    alerts = await public_queries.public_latest_active(session=session)
    warnings = []
    for alert in alerts.data:
        # Copied into a product that is read later; each item carries its start. A part
        # that is over, an All Clear or one beyond the days asked for never stands for
        # the warning.
        warns = [
            info
            for info in alert.info
            if _begins_by(info, until)
            and not has_ended(info, instant)
            and not is_all_clear(info)
        ]
        info = part_to_tell(warns, instant)
        if info is None:
            continue
        others = other_parts(warns, info, instant)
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
                    (start := _start(other)) is None or _as_naive(start) <= instant
                    for other in others
                )
                else "later",
            )
        )
    return warnings


def register() -> None:
    advisory_sources.register_source(active_warnings)
