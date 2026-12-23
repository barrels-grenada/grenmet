"""CAP's part of the daily climate newsletter (#2873): the alerts in effect.

Installed by ``register()`` from the CAP manifest's ``registrations``, so the
subscriptions platform module imports no CAP code. Moved unchanged from
``subscriptions.newsletter.public_alerts``.
"""

from urllib.parse import quote

from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.leading import leading_info
from src.subscriptions import newsletter
from src.subscriptions import service as subscriptions_service
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA


async def public_alerts(session: AsyncSession) -> list[newsletter.DigestAlert]:
    """Public CAP alerts in effect now (the same list the website shows)."""
    from . import public_queries

    listing = await public_queries.public_latest_active(session=session)
    alerts: list[newsletter.DigestAlert] = []
    for alert in listing.data:
        info = leading_info(alert.info, utc_now())
        if info is None:
            continue
        encoded = quote(alert.identifier, safe="")
        alerts.append(
            newsletter.DigestAlert(
                headline=info.headline,
                event=info.event,
                areas="; ".join(area.area_desc for area in info.areas),
                expires=(
                    info.expires.astimezone(GRENADA).strftime("%d %b %Y, %H:%M")
                    if info.expires
                    else None
                ),
                link=f"{subscriptions_service.site_url(CAP_ALERTS_LIST_KEY)}/alerts/{encoded}",
            )
        )
    return alerts


def register() -> None:
    newsletter.set_alerts_source(public_alerts)
