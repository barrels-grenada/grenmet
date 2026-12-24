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

# Long enough that a slow or failed run still finds the download.
NHC_LOOKBACK = timedelta(hours=3)
# New products in one run: small so one run stays far inside the job's 300 s limit.
# The sweep runs every 5 minutes, oldest first, so 50 a run clears 1800 products
# inside the 3-hour lookback; a bigger backlog would lose its oldest products.
NHC_MAX_ROWS = 50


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
                    " ORDER BY retrieved_at"
                ),
                {"since": moment - NHC_LOOKBACK, "now": moment},
            )
        )
        .mappings()
        .all()
    )
    if not rows:
        return 0
    staff = await gms.gms_staff(session)
    # Before the limit, one query leaves out what everyone was told already:
    # staff, and whoever a configured role adds.
    people = await notification_service.effective_recipients(
        session,
        event_key=gms.NHC_PRODUCT,
        organisation_id=gms.organisation_id(),
        recipients=staff,
    )
    keys = {
        f"{gms.NHC_PRODUCT}:{row['id']}:{user_id}": row["id"]
        for row in rows
        for user_id in people
    }
    counted = await notification_service.counted_keys(session, list(keys))
    waiting = {keys[key] for key in keys.keys() - counted}
    # A snoozed product is never counted, so it would take a place on every run:
    # leave it out before the limit.
    snoozed = await notification_service.snoozed_entity_ids(
        session, gms.organisation_id(), gms.NHC_PRODUCT, "nhc_event", waiting
    )
    rows = [
        row for row in rows if row["id"] in waiting and str(row["id"]) not in snoozed
    ][:NHC_MAX_ROWS]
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
