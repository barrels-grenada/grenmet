from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import aviationmet_handlers
from src.utils.datetime import utc_now

from .approval_source import WARNING_PATH
from .models import AviationWarning, WarningStatus


def _reference(warning: AviationWarning) -> str:
    return f"No. {warning.sequence} ({warning.issue_day:%d %b %Y} UTC)"


async def _warning_details(
    session: AsyncSession, organisation_id: str, warning_id: str, cancelled: bool
) -> aviationmet_handlers.WarningDetails | None:
    query = select(AviationWarning).where(
        AviationWarning.id == warning_id,
        AviationWarning.organisation_id == organisation_id,
        AviationWarning.status
        == (WarningStatus.CANCELLED.value if cancelled else WarningStatus.ISSUED.value),
    )
    if not cancelled:
        query = query.where(AviationWarning.valid_to > utc_now())
    warning = await session.scalar(query)
    if warning is None:
        return None
    prior = None
    if warning.supersedes_id and not cancelled:
        prior = await session.scalar(
            select(AviationWarning).where(
                AviationWarning.id == warning.supersedes_id,
                AviationWarning.organisation_id == organisation_id,
            )
        )
    conditions = warning.phenomenon.replace("_", " ")
    if warning.runway:
        conditions += f" on runway {warning.runway}"
    if warning.wind_speed_kt is not None:
        direction = (
            f" from {warning.wind_direction_deg:03d}°"
            if warning.wind_direction_deg is not None
            else ""
        )
        conditions += f", wind {warning.wind_speed_kt} kt{direction}"
    if warning.gust_kt is not None:
        conditions += f", gusts {warning.gust_kt} kt"
    description = "Observed" if warning.observed else "Forecast"
    return aviationmet_handlers.WarningDetails(
        reference=_reference(warning),
        conditions=f"{description} {conditions}",
        replaces=_reference(prior) if prior is not None else None,
        link_path=WARNING_PATH,
    )


def register() -> None:
    aviationmet_handlers.set_warning_source(_warning_details)
