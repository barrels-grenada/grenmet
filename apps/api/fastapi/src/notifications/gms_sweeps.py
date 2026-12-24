"""Shared kit for the time-based GMS notification sweeps (#2873).

Each sweep lives in the module that owns its data (``src/cap``, ``src/eregister``,
``src/wxproducts``, ``src/wxwatch``: ``gms_sweeps.py``) and is listed in that
module's manifest as ``notification_sweeps``. The worker job
``run_gms_notification_sweeps`` runs them every five minutes with ``run``: one
failing module never blocks another, and ``run_steps`` keeps one failing step
from blocking the next inside a module. This file imports no product module.

Each sweep reads its source (the main database, or the weather products, eRegister
or NHC archive database), decides who is owed a notification, and calls
``gms.tell`` with a ``dedupe_key`` built from the item, so running a sweep twice,
or the cron firing again after a restart, never notifies twice for the same item.
Missing databases fail the deployed job after the other sweeps. Notifications carry a
summary and a link only: no error text, medical or personal detail.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable, Iterable
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import MissingDatabaseError

logger = logging.getLogger(__name__)

MAX_ROWS = 50
# One notice per item makes this the longest sweep: it must not delay the rest.
_RUNS_LAST = "src.wxwatch.gms_sweeps"

Step = Callable[[], Awaitable[int]]
Sweep = Callable[[AsyncSession, datetime | None], Awaitable[int]]


def utc_moment(now: datetime | None) -> datetime:
    return (now or datetime.now(UTC)).astimezone(UTC)


def naive_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC).replace(tzinfo=None)


def hour_text(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%d %b %H:%M UTC")


def user_id_or_none(value: object) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


async def run_steps(
    session: AsyncSession,
    steps: dict[str, Step],
    *,
    sources: Iterable[AsyncSession] = (),
) -> int:
    """Run each step, committing after it; a failing step is logged and rolled
    back (main session and the module's source sessions) and never blocks the next."""
    used = (session, *sources)
    total = 0
    for name, step in steps.items():
        try:
            total += await step()
            await session.commit()
        except Exception:
            logger.exception("GMS notification sweep failed", extra={"sweep": name})
            for each in {id(s): s for s in used}.values():
                try:
                    await each.rollback()
                except Exception:
                    logger.exception("GMS sweep rollback failed", extra={"sweep": name})
    return total


async def run(
    session: AsyncSession, sweeps: Iterable[Sweep], now: datetime | None = None
) -> int:
    """Run every module's sweeps (``src.domains.notification_sweeps``); one failing
    module never blocks another. Report missing configuration after the loop.
    Other module and step errors remain isolated and logged."""
    total = 0
    missing: MissingDatabaseError | None = None
    for sweep in sorted(
        sweeps, key=lambda s: getattr(s, "__module__", "") == _RUNS_LAST
    ):
        module = getattr(sweep, "__module__", "")
        try:
            total += await sweep(session, now)
        except MissingDatabaseError as exc:
            missing = exc
        except Exception:
            logger.exception("GMS notification sweep failed", extra={"sweep": module})
            try:
                await session.rollback()
            except Exception:
                logger.exception("GMS sweep rollback failed", extra={"sweep": module})
    if missing is not None:
        raise missing
    logger.info("GMS notification sweeps finished", extra={"notified": total})
    return total
