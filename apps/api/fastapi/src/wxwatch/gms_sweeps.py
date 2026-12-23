"""GMS notification sweeps of the wxwatch module (#2873).

They moved here from ``src/notifications/gms_sweeps.py``, which keeps the shared
helpers and the runner. ``run`` is listed in ``register.py``
(``notification_sweeps``) and runs every five minutes in the worker job
``run_gms_notification_sweeps``. Each sweep calls ``gms.tell`` with a
``dedupe_key`` built from the item, so a second run never notifies twice.
Notifications carry a summary and a link only.
"""

from datetime import datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import gms, gms_sweeps
from src.notifications import service as notification_service
from src.worker import cron_monitor

NHC_LOOKBACK = timedelta(hours=1)
# The collector's own cap for one run. A smaller limit would fill up with
# downloads already announced and leave the later ones out.
NHC_MAX_ROWS = 500


async def nhc_products(
    session: AsyncSession, archive: AsyncSession, now: datetime | None = None
) -> int:
    """A National Hurricane Center product was downloaded into the archive."""
    moment = gms_sweeps.utc_moment(now)
    rows = (
        (
            await archive.execute(
                text(
                    "SELECT id, product_key FROM archive_nhc_events"
                    " WHERE outcome = 'downloaded'"
                    " AND retrieved_at BETWEEN :since AND :now"
                    " ORDER BY retrieved_at LIMIT :limit"
                ),
                {
                    "since": moment - NHC_LOOKBACK,
                    "now": moment,
                    "limit": NHC_MAX_ROWS,
                },
            )
        )
        .mappings()
        .all()
    )
    if not rows:
        return 0
    staff = await gms.gms_staff(session)
    batch = notification_service.NotificationBatch(variable="product")
    told = 0
    for row in rows:
        told += await gms.tell(
            session,
            gms.NHC_PRODUCT,
            staff,
            {"product": row["product_key"]},
            link_path="/wxproducts/nhc",
            entity_type="nhc_event",
            entity_id=str(row["id"]),
            dedupe_key=f"{gms.NHC_PRODUCT}:{row['id']}",
            batch=batch,
        )
    return told


async def run(session: AsyncSession, now: datetime | None = None) -> int:
    """New NHC products, when the NHC archive database is configured."""
    from src.wxwatch import database as archive_database

    archive = archive_database.create_session()
    if archive is None:
        await cron_monitor.missing_database(
            "run_gms_notification_sweeps", "WXWATCH_DATABASE_URL"
        )
        return 0
    async with archive:
        return await gms_sweeps.run_steps(
            session,
            {"nhc_products": lambda: nhc_products(session, archive, now)},
            sources=(archive,),
        )
