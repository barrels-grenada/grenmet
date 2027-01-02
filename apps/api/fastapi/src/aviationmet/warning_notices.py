from datetime import datetime

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import aviationmet_handlers
from src.utils.datetime import utc_now

from .approval_source import WARNING_PATH
from .models import AviationWarning, WarningStatus


def _reference(warning: AviationWarning) -> str:
    return f"No. {warning.sequence} ({warning.issue_day:%d %b %Y} UTC)"


async def _warning_details(
    session: AsyncSession, organisation_id: str, warning_id: str, step: str
) -> aviationmet_handlers.WarningDetails | None:
    query = (
        select(AviationWarning)
        .where(
            AviationWarning.id == warning_id,
            AviationWarning.organisation_id == organisation_id,
        )
        .execution_options(populate_existing=True)
    )
    warning = await session.scalar(query)
    if warning is None:
        return None
    now = utc_now()
    cutoff = now - aviationmet_handlers.CANCELLATION_USEFUL_FOR
    stale = False
    ended = warning.valid_to <= now or warning.status == WarningStatus.EXPIRED.value
    # At send time even a stale issue needs its original audience check.
    checking = step == "delivery"
    if checking:
        if warning.status not in (
            WarningStatus.ISSUED.value,
            WarningStatus.CANCELLED.value,
            WarningStatus.SUPERSEDED.value,
            WarningStatus.EXPIRED.value,
        ):
            return None
    elif step == "cancelled":
        if (
            warning.status != WarningStatus.CANCELLED.value
            or warning.cancelled_at is None
        ):
            return None
        stale = warning.cancelled_at <= cutoff
    elif ended:
        if (
            step not in ("amended", "expired")
            or not warning.supersedes_id
            or warning.status
            not in (WarningStatus.ISSUED.value, WarningStatus.EXPIRED.value)
        ):
            return None
        stale = warning.valid_to <= cutoff
    elif step == "expired" or warning.status != WarningStatus.ISSUED.value:
        return None

    previous: dict[str, str] = {}
    prior_id = warning.supersedes_id
    while prior_id and prior_id not in previous:
        prior = await session.scalar(
            select(AviationWarning).where(
                AviationWarning.id == prior_id,
                AviationWarning.organisation_id == organisation_id,
            )
        )
        if prior is None:
            break
        previous[prior_id] = _reference(prior)
        prior_id = prior.supersedes_id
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
    trend = warning.trend.replace("_", " ").capitalize()
    if warning.remarks:
        trend += f". Remarks: {warning.remarks.rstrip('. ')}"
    return aviationmet_handlers.WarningDetails(
        reference=_reference(warning),
        conditions=f"{description} {conditions}. {trend}",
        aerodrome=warning.aerodrome,
        kind=warning.kind,
        valid_from=warning.valid_from,
        valid_to=warning.valid_to,
        cancelled_at=None if checking else warning.cancelled_at,
        superseded=warning.status == WarningStatus.SUPERSEDED.value,
        cancelled=warning.status == WarningStatus.CANCELLED.value,
        previous=previous,
        ended=ended,
        stale=stale,
        link_path=WARNING_PATH,
    )


def _issues() -> Select[tuple[str, datetime | None]]:
    return select(AviationWarning.id, AviationWarning.issued_at)


def _replacements() -> Select[tuple[str | None, str]]:
    """Follow issued amendments only, including ones that skipped an intermediate notice."""
    warning = AviationWarning
    chain = (
        select(warning.supersedes_id, warning.id)
        .where(warning.supersedes_id.is_not(None), warning.issued_at.is_not(None))
        .cte(recursive=True)
    )
    chain = chain.union(
        select(chain.c.supersedes_id, warning.id).where(
            warning.supersedes_id == chain.c.id, warning.issued_at.is_not(None)
        )
    )
    return select(chain.c.supersedes_id, chain.c.id)


def register() -> None:
    aviationmet_handlers.set_warning_source(_warning_details, _replacements, _issues)
