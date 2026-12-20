"""Read the approved hazard library entry and its matrix for an alert kind (#3002).

The library entry for an alert kind is the newest APPROVED hazard profile with
the key ``ibf-<kind>`` (for example ``ibf-flood``). Without one, the colour still
comes from the WMO grid and only the wording is left to the forecaster.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.hazard_library.models import CapHazardProfile, CapProfileState
from src.hazard_library.schemas import CapProfileDefinition
from src.utils import risk_matrix as ibf


def library_key(kind: str) -> str:
    return f"ibf-{kind}"


async def latest_approved(
    session: AsyncSession, kind: str
) -> tuple[CapHazardProfile, CapProfileDefinition] | None:
    row = (
        (
            await session.execute(
                select(CapHazardProfile)
                .where(
                    CapHazardProfile.key == library_key(kind),
                    CapHazardProfile.state == CapProfileState.APPROVED.value,
                )
                .order_by(CapHazardProfile.version.desc())
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    if row is None:
        return None
    return row, CapProfileDefinition.model_validate(row.definition)


def grid_of(definition: CapProfileDefinition | None) -> list[list[str]]:
    if definition is not None and definition.matrix is not None:
        return definition.matrix.grid()
    return [list(row) for row in ibf.WMO_MATRIX]


def colour_for_kind(
    definition: CapProfileDefinition | None, likelihood: str, impact: str
) -> str:
    return ibf.colour_for(likelihood, impact, grid_of(definition))
