"""Transfer queued WIS2 CSV files to wis2box (ARQ job body).

The send log row is the durable job: ``queued`` until the file is stored, then
``sent`` (handed to wis2box, which converts to BUFR itself). A failed attempt
keeps the row ``queued`` with ``next_retry_at`` (exponential backoff) until
``WIS2BOX_MAX_ATTEMPTS`` is reached, then it becomes ``failed``.

Only an ``accepted`` observation is sent. Its state is read in the register, and its
file delivered, under the station-hour lock that a correction takes before it commits
(``sends.lock_wis2_hour``), so a reading cannot be replaced while its file is on the
way (#2597). That lock is in the application database: no register lock is held
during a transfer.
"""

import asyncio
import logging
import os
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

from sqlalchemy import or_, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src import provider_health
from src.storage.config import StorageConfig
from src.storage.service import StorageService
from src.utils.datetime import utc_now
from src.utils.retry_state import backoff_seconds, is_exhausted

from . import database as register_database
from . import sends, stations, transitions
from .config import Wis2boxConfig, wis2box_settings
from .models import (
    STATUS_FAILED,
    STATUS_QUEUED,
    STATUS_SENT,
    TARGET_WIS2,
    ERegisterSend,
)

logger = logging.getLogger(__name__)

RETRY_BASE_SECONDS = 60
RETRY_MAX_SECONDS = 3600

# (last_error, log warning) for a deferred row. Whole literals: Sentry Logs
# redacts text arguments.
SWITCH_UNREAD = (
    "Could not read the station sending switch",
    "eRegister sends deferred: the station sending switch is unreadable",
)
STATE_UNREAD = (
    "Could not read the observation state",
    "eRegister sends deferred: the observation state is unreadable",
)
# A run starts no file after this long. A silent storage endpoint ends one file in
# about 80 s (timeouts and retries), so the run ends before the worker's 300 s job
# limit, which would free the hour's lock while the transfer thread is still sending.
RUN_SECONDS = 120
OBSERVATION_MISSING = "Not sent: the register does not have this observation"
# What ``_observation_state`` answers for it; not a register state.
_MISSING = "missing"

# (object key, CSV text) -> stored
Sink = Callable[[str, str], None]


def retry_delay_seconds(attempts: int) -> int:
    return backoff_seconds(
        attempts, base_seconds=RETRY_BASE_SECONDS, max_seconds=RETRY_MAX_SECONDS
    )


def directory_sink(config: Wis2boxConfig) -> Sink:
    def put(key: str, content: str) -> None:
        root = Path(config.WIS2BOX_INCOMING_DIR or "")
        target = (root / key).resolve()
        if root.resolve() not in target.parents:
            raise ValueError("Object key escapes the incoming directory")
        target.parent.mkdir(parents=True, exist_ok=True)
        # Write then rename so wis2box never reads a half-written file.
        handle, temporary = tempfile.mkstemp(dir=target.parent, suffix=".part")
        try:
            with os.fdopen(handle, "w", encoding="utf-8", newline="") as stream:
                stream.write(content)
            Path(temporary).replace(target)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise

    return put


def s3_sink(config: Wis2boxConfig) -> Sink:
    service = StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL=config.WIS2BOX_S3_ENDPOINT_URL,
            STORAGE_BUCKET=config.WIS2BOX_S3_BUCKET,
            STORAGE_ACCESS_KEY_ID=config.WIS2BOX_S3_ACCESS_KEY_ID,
            STORAGE_SECRET_ACCESS_KEY=config.WIS2BOX_S3_SECRET_ACCESS_KEY,
        )
    )

    def put(key: str, content: str) -> None:
        service.put_object(key, content.encode("utf-8"), content_type="text/csv")

    return put


def default_sink(config: Wis2boxConfig) -> Sink | None:
    kind = config.sink
    if kind == "dir":
        return directory_sink(config)
    if kind == "s3":
        return s3_sink(config)
    return None


def _failed_try(row: ERegisterSend, reason: str, max_attempts: int) -> None:
    """Wait longer after each failed try; the last one ends the row as ``failed``.

    A failed row is not ``refused_by_policy``, so the failed-send sweep tells duty.
    """
    row.last_error = reason
    if is_exhausted(row.attempts, max_attempts):
        row.status = STATUS_FAILED
        row.next_retry_at = None
    else:
        row.next_retry_at = utc_now() + timedelta(
            seconds=retry_delay_seconds(row.attempts)
        )


async def _deliver(row: ERegisterSend, sink: Sink, max_attempts: int) -> bool:
    """Try one transfer. Returns True when wis2box has the file."""
    row.attempts += 1
    try:
        await asyncio.to_thread(
            sink, str(row.detail["key"]), str(row.detail["content"])
        )
    except Exception as exc:
        _failed_try(row, str(exc)[:1000] or type(exc).__name__, max_attempts)
        logger.warning("WIS2 transfer failed", extra={"send_id": str(row.id)})
        provider_health.record_failure("wis2box", "transfer", exc)
        return False
    provider_health.record_success("wis2box", "transfer")
    row.status = STATUS_SENT
    row.sent_at = utc_now()
    row.last_error = None
    row.next_retry_at = None
    # The CSV is no longer needed once wis2box has it.
    row.detail = {k: v for k, v in row.detail.items() if k != "content"}
    return True


@dataclass(frozen=True)
class PublicationRun:
    """One batch: rows handled, and rows that should have gone out and did not."""

    handled: int
    failed: int


async def process_due_publications(
    *,
    session: AsyncSession,
    sink: Sink | None = None,
    limit: int = 20,
    config: Wis2boxConfig | None = None,
    register: AsyncSession | None = None,
) -> int:
    """Store due CSV files. Returns how many rows were handled."""
    run = await run_due_publications(
        session=session, sink=sink, limit=limit, config=config, register=register
    )
    return run.handled


async def run_due_publications(
    *,
    session: AsyncSession,
    sink: Sink | None = None,
    limit: int = 20,
    config: Wis2boxConfig | None = None,
    register: AsyncSession | None = None,
) -> PublicationRun:
    """Store due CSV files and count the transfers that did not succeed.

    Each row is checked against the station's sending switch first (#4261), so a
    file queued before the switch went off is retired, never sent. The register
    session is opened here when the caller gives none. Then the observation's state
    is read from the register:

    * ``accepted``: delivered.
    * ``superseded``: held (``sends.hold_row``), not counted as failed.
    * any other state, or no such observation: not sent; the try counts and backs
      off like a failed transfer, and the last one ends the row as ``failed``.
    * unreadable (no register configured, or it errors), as for the switch: looked at
      again in a minute without counting a try, so an outage never fails a file.

    A switch-off that commits during a transfer already past its check does not stop
    that one file. Files held after their correction was rejected are released first
    (``sends.release_lost_holds``).
    """
    config = config or wis2box_settings
    sink = sink or default_sink(config)
    if sink is None:
        return PublicationRun(handled=0, failed=0)
    if register is not None:
        return await _run(session, register, sink, limit, config)
    own = register_database.create_session()
    if own is None:
        return await _run(session, None, sink, limit, config)
    async with own:
        return await _run(session, own, sink, limit, config)


async def _switch_is_off(
    register: AsyncSession | None, row: ERegisterSend
) -> bool | None:
    """True when the station is record only; None when that could not be read.

    Fails closed: no register session, or an error reading it, is "cannot tell", and
    the caller sends nothing. The read holds no register lock: it is committed state,
    and the transaction ends here so no lock is held during the transfer.
    """
    if register is None:
        return None
    try:
        return not await stations.sends_enabled(register, row.station_id)
    except SQLAlchemyError, OSError:
        return None
    finally:
        await register.rollback()


async def _observation_state(
    register: AsyncSession | None, row: ERegisterSend
) -> str | None:
    """The observation's register state; None when that could not be read.

    ``_MISSING`` when the register has no such observation. The transaction ends here
    so no register lock is held during the transfer.
    """
    if register is None:
        return None
    try:
        state: str | None = await register.scalar(
            text("SELECT state FROM register_observations WHERE id = :id"),
            {"id": str(row.observation_id)},
        )
        return state or _MISSING
    except SQLAlchemyError, OSError:
        return None
    finally:
        await register.rollback()


def _defer(row: ERegisterSend, now: datetime, reason: str) -> None:
    """Cannot tell: do not send; look again in a minute."""
    row.next_retry_at = now + timedelta(seconds=RETRY_BASE_SECONDS)
    row.last_error = reason


async def _release_lost_holds(session: AsyncSession, register: AsyncSession) -> None:
    """Best effort: a failure leaves the files held and the run goes on."""
    try:
        await sends.release_lost_holds(session, register)
    except SQLAlchemyError, OSError:
        await session.rollback()
        logger.warning("eRegister held files not checked: a database is unreadable")
    finally:
        await register.rollback()


async def _next_due(
    session: AsyncSession, now: datetime, busy: set[UUID]
) -> ERegisterSend | None:
    """Lock the next due file, its station-hour first; None when there is none.

    An hour someone else holds (a send being queued, a correction being saved, another
    publisher) is left for the next run and added to ``busy``: waiting would hold up
    every other hour. Files tried least often go first, so files that keep failing
    never hold back a newer one.
    """
    due = (
        ERegisterSend.target == TARGET_WIS2,
        ERegisterSend.status == STATUS_QUEUED,
        or_(
            ERegisterSend.next_retry_at.is_(None),
            ERegisterSend.next_retry_at <= now,
        ),
    )
    while True:
        found = (
            await session.execute(
                select(
                    ERegisterSend.id,
                    ERegisterSend.station_id,
                    ERegisterSend.observed_at,
                )
                .where(*due, ERegisterSend.id.not_in(busy))
                .order_by(ERegisterSend.attempts, ERegisterSend.created_at)
                .limit(1)
            )
        ).first()
        if found is None:
            return None
        if await sends.try_lock_wis2_hour(
            session, found.station_id, found.observed_at.replace(tzinfo=UTC)
        ):
            # Read again under the lock: it may have been retired, held or sent.
            row: ERegisterSend | None = await session.scalar(
                select(ERegisterSend)
                .where(ERegisterSend.id == found.id, *due)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
            if row is not None:
                return row
            await session.rollback()
        busy.add(found.id)


async def _run(
    session: AsyncSession,
    register: AsyncSession | None,
    sink: Sink,
    limit: int,
    config: Wis2boxConfig,
) -> PublicationRun:
    handled = 0
    failed = 0
    warned = False
    started = time.monotonic()
    busy: set[UUID] = set()
    max_attempts = config.WIS2BOX_MAX_ATTEMPTS
    if register is not None:
        await _release_lost_holds(session, register)
    for _ in range(limit):
        now = utc_now()
        row = await _next_due(session, now, busy)
        if row is None:
            break
        off = await _switch_is_off(register, row)
        state = None
        if off is False:
            state = await _observation_state(register, row)
        if off:
            sends.retire_row(session, row, None)
        elif state is None:
            reason, warning = SWITCH_UNREAD if off is None else STATE_UNREAD
            _defer(row, now, reason)
            failed += 1
            if not warned:
                warned = True
                logger.warning(warning)
        elif state == transitions.SUPERSEDED:
            sends.hold_row(row)
        elif state != transitions.ACCEPTED:
            row.attempts += 1
            reason = f"Not sent: the observation is {state}, not accepted"
            if state == _MISSING:
                reason = OBSERVATION_MISSING
            _failed_try(row, reason, max_attempts)
            failed += 1
        elif not await _deliver(row, sink, max_attempts):
            failed += 1
        await session.commit()
        handled += 1
        if time.monotonic() - started >= RUN_SECONDS:
            break
    return PublicationRun(handled=handled, failed=failed)
