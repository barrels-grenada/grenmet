"""CAP's part of the advisory snapshot (#3249): the public warnings in force.

Installed by ``register()`` from the CAP manifest's ``registrations``, so
``wxproducts`` imports no CAP code (see ``src/advisory_sources.py``).
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_sources
from src.advisory_sources import ActiveWarning
from src.cap.leading import part_to_tell
from src.utils.datetime import utc_now


async def active_warnings(session: AsyncSession) -> list[ActiveWarning]:
    from . import public_queries

    alerts = await public_queries.public_latest_active(session=session)
    warnings = []
    for alert in alerts.data:
        # Copied into a product that is read later; each item carries its start.
        info = part_to_tell(alert.info, utc_now())
        if info is None:
            continue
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
            )
        )
    return warnings


def register() -> None:
    advisory_sources.register_source(active_warnings)
