"""GMS notification sweeps of the wxproducts module (#2873).

They moved here from ``src/notifications/gms_sweeps.py``, which keeps the shared
helpers and the runner. ``run`` is listed in ``register.py``
(``notification_sweeps``) and runs every five minutes in the worker job
``run_gms_notification_sweeps``. Each sweep calls ``gms.tell`` with a
``dedupe_key`` built from the item, so a second run never notifies twice.
Notifications carry a summary and a link only.
"""

from datetime import datetime, time, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import gms, gms_sweeps
from src.utils.timezones import GRENADA
from src.worker import cron_monitor

# The forecasts due each day are in wxproducts.validation.DAILY_ISSUE_HOURS (the
# land forecasts and the 05:00 Marine Forecast); this is how a notification
# names the ones whose kind is not a plain word.
PRODUCT_LABELS = {"marine-forecast": "Marine"}
FORECAST_GRACE = timedelta(minutes=15)
FORECAST_GIVE_UP = timedelta(hours=6)


async def forecast_overdue(
    session: AsyncSession, weather: AsyncSession, now: datetime | None = None
) -> int:
    """Tell the duty forecasters when a scheduled forecast is 15 minutes late.

    The Marine Forecast is due at 05:00 like the others are at their hours; its
    validity (05:00 to 05:00) does not matter here, only whether an issue dated
    today is published.
    """
    from src.wxproducts.validation import DAILY_ISSUE_HOURS

    moment = gms_sweeps.utc_moment(now)
    local = moment.astimezone(GRENADA)
    day = local.date().isoformat()
    told = 0
    for kind, hour in DAILY_ISSUE_HOURS.items():
        scheduled = datetime.combine(local.date(), time(hour), tzinfo=GRENADA)
        late_from = scheduled + FORECAST_GRACE
        if not late_from <= local < scheduled + FORECAST_GIVE_UP:
            continue
        issued = await weather.scalar(
            text(
                "SELECT 1 FROM authored_products WHERE kind = :kind"
                " AND published IS NOT NULL"
                " AND left(published -> 'values' ->> 'issuedAt', 10) = :day LIMIT 1"
            ),
            {"kind": kind, "day": day},
        )
        if issued:
            continue
        told += await gms.tell(
            session,
            gms.FORECAST_OVERDUE,
            await gms.duty_forecasters(session, kind, now=moment),
            {
                "product": PRODUCT_LABELS.get(kind, kind.capitalize()),
                "due": f"{hour:02}:00",
            },
            link_path="/wxproducts/fcsts",
            entity_type="forecast",
            entity_id=f"{kind}:{day}",
            dedupe_key=f"{gms.FORECAST_OVERDUE}:{kind}:{day}",
        )
    return told


async def run(session: AsyncSession, now: datetime | None = None) -> int:
    """Forecast overdue, when the weather products database is configured."""
    from src.wxproducts import database as weather_database

    weather = weather_database.create_session()
    if weather is None:
        await cron_monitor.missing_database(
            "run_gms_notification_sweeps", "WXPRODUCTS_DATABASE_URL"
        )
        return 0
    async with weather:
        return await gms_sweeps.run_steps(
            session,
            {"forecast_overdue": lambda: forecast_overdue(session, weather, now)},
            sources=(weather,),
        )
