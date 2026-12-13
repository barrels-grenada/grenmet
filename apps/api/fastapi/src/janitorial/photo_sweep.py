"""Sweep of unattached ``janitorial-photo`` uploads (#3590).

A cleaner's photo is uploaded to the contractor's organisation, then attached to a
visit or problem (``work/photos.py``). When the attach fails for good, the object stays
in storage with no ``proof_photos`` row. This sweep deletes such an upload (object and
``org_uploads`` row) once it is more than ``MIN_AGE`` old.

Decisions (engineering, #3590):

* **System-wide.** It takes any ``janitorial-photo`` upload that is complete, older than
  ``MIN_AGE`` from both creation and completion, and not named by a ``proof_photos``
  row, whichever contractor or organisation owns it. It never touches other purposes
  (booking uploads have their own sweep, ``src/storage/sweep.py``) or attached photos.
* **24 hours is safe** because the Janitor phone app's outbox gives up on a photo after
  12 hours (``apps/pwa/janitor/AGENTS.md``), so no client attaches an upload older than
  that. Keep ``MIN_AGE`` at least twice that give-up time.
* The attach (``work/photos.py``) checks the upload on the main database and writes the
  proof row on the janitorial database: two databases, so no lock spans both. The grace
  period, not a lock, is what keeps the sweep away from an attach in flight. A
  candidate batch is locked ``FOR UPDATE SKIP LOCKED`` on the main database, and its
  proof rows are read after the lock, so a photo attached before the lock is seen.
* The row is deleted and committed first, then the object, as in the booking sweep: a
  failed delete leaves an object nothing serves. Failures are logged as counts only,
  never as keys or ids.
* **Empty-table guard.** When old candidates exist but ``proof_photos`` has no row at
  all, the run does nothing and logs why (no ids): an empty or wrong janitorial database
  would otherwise make every old upload look unattached. If the janitorial database is
  unreachable the read raises and nothing is deleted.
* **Nothing-attached guard.** A non-empty but stale or wrong janitorial database makes
  every upload look unattached too. So when the newest ``SAMPLE_SIZE`` window uploads
  (the same age band the sweep scans) number at least ``MIN_SAMPLE`` and not one of them
  is attached, the run does nothing. A working deployment attaches most photos, so none
  attached among five or more is a sign of the wrong database, not of strays. Five is
  small enough that a quiet new deployment (fewer than five uploads in the window) is
  never blocked, and large enough that two or three failed attaches cannot trip it.
  The newest uploads are sampled because the check needs only evidence, not the whole
  window, which can hold thousands of rows.
* A skipped run is reported by the job as failed (``jobs.py``), so monitoring alerts.
* The scan covers uploads from ``LOOKBACK`` to ``MIN_AGE`` old, oldest first, so the
  attached photos (which stay forever) cannot crowd out new candidates. An outage of
  more than ``LOOKBACK`` minus ``MIN_AGE`` leaves older strays for a manual clean-up.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import ColumnElement, and_, delete, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from src.storage import service as storage
from src.storage.models import OrgUpload
from src.utils.datetime import utc_now

from .models import ProofPhoto

logger = logging.getLogger(__name__)

PURPOSE = "janitorial-photo"
#: Created and completed this recently means possibly in flight: never swept. The
#: Janitor outbox gives up after 12 hours, so 24 leaves a full margin.
MIN_AGE = timedelta(hours=24)
#: Older than this is outside the scan (see the module note).
LOOKBACK = timedelta(days=14)
BATCH_SIZE = 100
#: At most this many batches per run; the rest wait for the next run.
MAX_BATCHES = 10
#: Nothing-attached guard: how many window uploads to check, and how few are too few
#: to judge (see the module note).
SAMPLE_SIZE = 200
MIN_SAMPLE = 5
#: Skip reasons, also read by the job.
EMPTY_PROOFS = "proof_photos is empty"
NONE_ATTACHED = "no window upload is attached"


@dataclass(frozen=True)
class SweepResult:
    swept: int = 0
    batches: int = 0
    #: Rows deleted whose object the storage call could not delete (left unserved).
    objects_failed: int = 0
    #: Why the run did nothing, when it refused to start (see ``_refusal``).
    skipped: str | None = None


async def _attached(janitor: AsyncSession, ids: list[uuid.UUID]) -> set[uuid.UUID]:
    return set(
        await janitor.scalars(
            select(ProofPhoto.file_id).where(ProofPhoto.file_id.in_(ids))
        )
    )


async def _proof_table_is_empty(janitor: AsyncSession) -> bool:
    """True when no ``proof_photos`` row exists at all.

    The sweep deletes what no proof row names, so an empty table (a wrong or freshly
    restored janitorial database) would make every old upload look unattached, the same
    danger as the booking sweep's empty reference list. An unreachable database raises,
    so the run stops with nothing deleted."""
    first = await janitor.execute(select(ProofPhoto.id).limit(1))
    return first.first() is None


async def _old_candidate_exists(
    main: AsyncSession, *, cutoff: datetime, floor: datetime
) -> bool:
    found = await main.scalar(
        select(OrgUpload.id).where(*_candidate_conditions(cutoff, floor)).limit(1)
    )
    return found is not None


async def _none_of_the_window_is_attached(
    main: AsyncSession, janitor: AsyncSession, *, cutoff: datetime, floor: datetime
) -> bool:
    """True when at least ``MIN_SAMPLE`` of the newest window uploads exist and none is
    named by a proof row (a stale or wrong janitorial database; see the module note)."""
    ids = list(
        await main.scalars(
            select(OrgUpload.id)
            .where(*_candidate_conditions(cutoff, floor))
            .order_by(OrgUpload.created_at.desc(), OrgUpload.id)
            .limit(SAMPLE_SIZE)
        )
    )
    if len(ids) < MIN_SAMPLE:
        return False
    return not await _attached(janitor, ids)


def _candidate_conditions(
    cutoff: datetime, floor: datetime
) -> list[ColumnElement[bool]]:
    return [
        OrgUpload.purpose == PURPOSE,
        OrgUpload.status == "complete",
        OrgUpload.created_at < cutoff,
        OrgUpload.created_at >= floor,
        and_(OrgUpload.completed_at.is_not(None), OrgUpload.completed_at < cutoff),
    ]


async def _sweep_batch(
    main: AsyncSession,
    janitor: AsyncSession,
    *,
    cutoff: datetime,
    floor: datetime,
    after: tuple[datetime, uuid.UUID] | None,
    batch_size: int,
) -> tuple[list[tuple[datetime, uuid.UUID]], list[str]]:
    """Scan one batch past ``after``; delete the unattached rows and commit.

    Returns the scanned (created_at, id) keys and the object keys of deleted rows."""
    conditions = _candidate_conditions(cutoff, floor)
    if after is not None:
        conditions.append(tuple_(OrgUpload.created_at, OrgUpload.id) > after)
    rows = (
        await main.execute(
            select(OrgUpload.id, OrgUpload.object_key, OrgUpload.created_at)
            .where(*conditions)
            .order_by(OrgUpload.created_at, OrgUpload.id)
            .limit(batch_size)
            .with_for_update(of=OrgUpload, skip_locked=True)
        )
    ).all()
    if not rows:
        return [], []
    # The lock does not protect a concurrent attach: the attach writes its proof row on
    # the other database and takes no lock here. Only the 24 hour grace (``MIN_AGE``)
    # keeps this sweep away from an attach in flight; a proof row committed before this
    # read is seen below.
    attached = await _attached(janitor, [row.id for row in rows])
    doomed = [row for row in rows if row.id not in attached]
    if doomed:
        await main.execute(
            delete(OrgUpload).where(OrgUpload.id.in_([row.id for row in doomed]))
        )
    await main.commit()
    return [(row.created_at, row.id) for row in rows], [
        row.object_key for row in doomed
    ]


async def _refusal(
    main: AsyncSession, janitor: AsyncSession, *, cutoff: datetime, floor: datetime
) -> str | None:
    """Why the run must not delete anything, or ``None``."""
    if not await _old_candidate_exists(main, cutoff=cutoff, floor=floor):
        return None
    if await _proof_table_is_empty(janitor):
        return EMPTY_PROOFS
    if await _none_of_the_window_is_attached(main, janitor, cutoff=cutoff, floor=floor):
        return NONE_ATTACHED
    return None


async def sweep_unattached_photos(
    main: AsyncSession,
    janitor: AsyncSession,
    *,
    batch_size: int = BATCH_SIZE,
    max_batches: int = MAX_BATCHES,
) -> SweepResult:
    """Delete old unattached ``janitorial-photo`` uploads. Commits per batch.

    ``main`` is the main database (``org_uploads``), ``janitor`` the janitorial one
    (``proof_photos``, read only). Does nothing when storage is not configured, so no
    row goes without its object being removable."""
    if not storage.storage_service.is_configured:
        return SweepResult()
    now = utc_now()
    cutoff, floor = now - MIN_AGE, now - LOOKBACK
    reason = await _refusal(main, janitor, cutoff=cutoff, floor=floor)
    if reason is not None:
        await main.rollback()
        logger.warning(
            "Janitor photo sweep skipped: the proof database cannot vouch for old uploads",
            extra={"area": "janitorial"},
        )
        return SweepResult(skipped=reason)
    swept = batches = failed = 0
    after: tuple[datetime, uuid.UUID] | None = None
    for _ in range(max_batches):
        seen, keys = await _sweep_batch(
            main,
            janitor,
            cutoff=cutoff,
            floor=floor,
            after=after,
            batch_size=batch_size,
        )
        if not seen:
            break
        batches += 1
        after = seen[-1]
        swept += len(keys)
        for key in keys:
            try:
                await run_in_threadpool(storage.storage_service.delete_object, key)
            except Exception:
                # Broad on purpose: the batch is committed, so one error must not
                # abandon the rest. Counted only: a key or id must not reach the log.
                failed += 1
        if len(seen) < batch_size:
            break
    if swept or failed:
        logger.info(
            "Janitor photo sweep: %s unattached upload(s) removed, %s object(s) not deleted",
            swept,
            failed,
            extra={"area": "janitorial"},
        )
    return SweepResult(swept=swept, batches=batches, objects_failed=failed)
