"""CAP's part of the daily climate newsletter (#2873): the alerts in effect.

Installed by ``register()`` from the CAP manifest's ``registrations``, so the
subscriptions platform module imports no CAP code. Moved unchanged from
``subscriptions.newsletter.public_alerts``.
"""

from datetime import UTC, datetime
from urllib.parse import quote

from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.common import _as_naive
from src.cap.leading import has_started, note_on_other_parts, part_to_tell
from src.subscriptions import newsletter
from src.subscriptions import service as subscriptions_service
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA


def _local(value: datetime) -> str:
    """Grenada time. The database gives UTC without a zone; the zone of the machine
    must not be taken for it."""
    local = _as_naive(value).replace(tzinfo=UTC).astimezone(GRENADA)
    return f"{local:%d %b %Y, %H:%M}"


async def public_alerts(session: AsyncSession) -> list[newsletter.DigestAlert]:
    """Public CAP alerts in effect now (the same list the website shows)."""
    from . import public_queries

    listing = await public_queries.public_latest_active(session=session)
    alerts: list[newsletter.DigestAlert] = []
    for alert in listing.data:
        now = utc_now()
        info = part_to_tell(alert.info, now)
        if info is None:
            continue
        # The letter is read once, so it also tells what starts later, with the time.
        starts = (
            None
            if has_started(info, now) or info.effective is None
            else _local(info.effective)
        )
        areas = "; ".join(area.area_desc for area in info.areas)
        others = note_on_other_parts(alert.info, info, now)
        encoded = quote(alert.identifier, safe="")
        alerts.append(
            newsletter.DigestAlert(
                headline=(
                    f"{info.headline} (from {starts})" if starts else info.headline
                ),
                event=info.event,
                areas=f"{areas} (other areas have their own level)"
                if others
                else areas,
                expires=_local(info.expires) if info.expires else None,
                link=f"{subscriptions_service.site_url(CAP_ALERTS_LIST_KEY)}/alerts/{encoded}",
            )
        )
    return alerts


def register() -> None:
    newsletter.set_alerts_source(public_alerts)
