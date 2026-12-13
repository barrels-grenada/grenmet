"""The sweep of unattached janitorial-photo uploads (#3590).

A cleaner's photo is uploaded to the contractor's organisation, then attached to a
visit or a problem through the API. When the attach fails for good, the object stays
in storage with no proof row pointing at it. The sweep deletes such an object and its
upload row once the upload is older than the grace period. Attached photos are never
taken, and nothing recent is taken (an upload may still be in flight). The fake store
only records deletions; the attach path runs through the real API.
"""

import logging
import re
import uuid
from collections.abc import AsyncGenerator, Callable
from datetime import datetime, timedelta
from typing import cast

import httpx
import pytest
from botocore.exceptions import ClientError
from sqlalchemy import Engine, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from src.database import async_session_factory
from src.janitorial import photo_sweep
from src.janitorial.work import qr
from src.storage import service as storage
from src.storage import uploads
from src.storage.config import StorageConfig
from src.storage.models import OrgUpload
from src.storage.service import StorageService
from src.utils.datetime import utc_now

from .test_cleaner_api import WORK, _roster
from .test_portal_api import BASE, Accounts
from .test_problems_api import REPORT, _own, _visit

pytestmark = pytest.mark.usefixtures("clock")

PURPOSE = "janitorial-photo"
DAY = timedelta(hours=24)
#: The sweep's log line, which must carry a count and nothing that names a file.
COUNT_LINE = re.compile(r"\b1\b")


class FakeStore(StorageService):
    def __init__(self) -> None:
        super().__init__(
            StorageConfig(
                STORAGE_ENDPOINT_URL="https://nyc3.digitaloceanspaces.com",
                STORAGE_REGION="nyc3",
                STORAGE_BUCKET="test-space",
                STORAGE_ACCESS_KEY_ID="AKIATESTKEY",
                STORAGE_SECRET_ACCESS_KEY="secretdummy",
            )
        )
        self.deleted: list[str] = []
        self.fail_deletes = False

    def delete_object(self, key: str) -> None:
        if self.fail_deletes:
            raise ClientError(
                {"Error": {"Code": "InternalError", "Message": "down"}}, "DeleteObject"
            )
        self.deleted.append(key)


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> FakeStore:
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


@pytest.fixture
def every_file_is_a_finished_upload(monkeypatch: pytest.MonkeyPatch) -> None:
    """Stand in for the attach-time storage check, so the attach route accepts the file."""

    async def accept(*_args: object, **_kwargs: object) -> bool:
        return True

    monkeypatch.setattr(uploads, "file_is_usable", accept)


@pytest.fixture
async def janitor_session(
    api: Callable[..., httpx.AsyncClient], fresh_weather_engine: Engine
) -> AsyncGenerator[AsyncSession]:
    """A session on the janitorial database the API fixture has migrated and seeded."""
    _ = api
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
    await engine.dispose()


async def _upload(
    db: AsyncSession,
    org_id: str,
    *,
    purpose: str = PURPOSE,
    app: str = "janitorial",
    created_ago: timedelta = 2 * DAY,
    completed_ago: timedelta | None = 2 * DAY,
    status: str = "complete",
) -> OrgUpload:
    """A stored upload on the main database whose clocks are set in the past."""
    now = utc_now()
    upload_id = uuid.uuid4()
    row = OrgUpload(
        id=upload_id,
        organisation_id=org_id,
        app=app,
        purpose=purpose,
        object_key=f"org/{org_id}/{app}/{purpose}/{upload_id}.jpg",
        content_type="image/jpeg",
        size_bytes=1000,
        status=status,
        created_by_user_id=None,
        created_at=now - created_ago,
        expires_at=now + timedelta(minutes=15),
        completed_at=None if completed_ago is None else now - completed_ago,
    )
    db.add(row)
    await db.commit()
    return row


@pytest.fixture
async def some_photo_is_attached(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    db_async: AsyncSession,
    every_file_is_a_finished_upload: None,
    clock: Callable[[datetime], None],
) -> None:
    """One old photo attached to a visit, so ``proof_photos`` is not empty (the sweep
    refuses to run against an empty proof table)."""
    _ = every_file_is_a_finished_upload
    _ = clock  # the shift window is checked against the fixed 10:00, not the real hour
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    kept = await _upload(db_async, orgs["cleanco"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await _visit(client, qr.sign_area("GND-A0010"))
        attached = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(kept.id)}
        )
    assert attached.status_code == 201, attached.text


async def _row_exists(upload_id: uuid.UUID) -> bool:
    """Read the row from the database, not this session's identity map."""
    async with async_session_factory() as fresh:
        found = await fresh.scalar(
            select(OrgUpload.id).where(OrgUpload.id == upload_id)
        )
    return found is not None


def _proof_file_ids(engine: Engine) -> set[str]:
    with engine.begin() as connection:
        return {
            str(row[0])
            for row in connection.execute(text("SELECT file_id FROM proof_photos"))
        }


async def _sweep(janitor_session: AsyncSession) -> photo_sweep.SweepResult:
    async with async_session_factory() as main:
        return await photo_sweep.sweep_unattached_photos(main, janitor_session)


# --- what gets swept -------------------------------------------------------------------


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_an_old_unattached_photo_is_deleted_from_storage_and_its_row_removed(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    row = await _upload(db_async, orgs["cleanco"])

    result = await _sweep(janitor_session)

    assert result.swept == 1
    assert store.deleted == [row.object_key]
    assert not await _row_exists(row.id)


@pytest.mark.parametrize(
    ("created_ago", "completed_ago", "status", "swept"),
    [
        # Older than a day from both creation and completion: swept.
        (DAY + timedelta(hours=1), DAY + timedelta(hours=1), "complete", True),
        # Created long ago but completed inside the grace period: in flight, kept.
        (2 * DAY, timedelta(hours=1), "complete", False),
        # Completed long ago but created inside the grace period: kept.
        (timedelta(hours=1), 2 * DAY, "complete", False),
        # Just inside the grace period: kept.
        (DAY - timedelta(hours=1), DAY - timedelta(hours=1), "complete", False),
        # Never completed (still pending): not this sweep's to take.
        (2 * DAY, None, "pending", False),
    ],
    ids=[
        "old-complete-swept",
        "completed-recently-kept",
        "created-recently-kept",
        "just-inside-grace-kept",
        "pending-kept",
    ],
)
@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_only_an_old_complete_unattached_photo_is_swept(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
    created_ago: timedelta,
    completed_ago: timedelta | None,
    status: str,
    swept: bool,
) -> None:
    row = await _upload(
        db_async,
        orgs["cleanco"],
        created_ago=created_ago,
        completed_ago=completed_ago,
        status=status,
    )

    await _sweep(janitor_session)

    assert (not await _row_exists(row.id)) is swept
    assert (row.object_key in store.deleted) is swept


# --- what is never touched -------------------------------------------------------------


@pytest.mark.usefixtures("every_file_is_a_finished_upload")
async def test_a_photo_attached_to_a_visit_or_a_problem_is_never_touched(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    db_async: AsyncSession,
    janitor_session: AsyncSession,
    fresh_weather_engine: Engine,
    store: FakeStore,
) -> None:
    ids = await _roster(api, accounts)
    await _own(api, "CleanCo", "cleanco")
    on_visit = await _upload(db_async, orgs["cleanco"])
    on_problem = await _upload(db_async, orgs["cleanco"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = await _visit(client, qr.sign_area("GND-A0010"))
        visit_photo = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(on_visit.id)}
        )
        problem = (await client.post(f"{BASE}/me/problems", json=REPORT)).json()["id"]
        problem_photo = await client.post(
            f"{BASE}/me/problems/{problem}/photos", json={"fileId": str(on_problem.id)}
        )
    assert visit_photo.status_code == 201, visit_photo.text
    assert problem_photo.status_code == 201, problem_photo.text

    result = await _sweep(janitor_session)

    assert result.swept == 0
    assert store.deleted == []
    assert await _row_exists(on_visit.id)
    assert await _row_exists(on_problem.id)
    assert {str(on_visit.id), str(on_problem.id)} <= _proof_file_ids(
        fresh_weather_engine
    )


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_another_organisations_uploads_are_untouched(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    other_logo = await _upload(
        db_async,
        orgs["other-cleaners"],
        purpose="booking-logo",
        app="bookings",
    )
    cleanco_logo = await _upload(
        db_async,
        orgs["cleanco"],
        purpose="booking-logo",
        app="bookings",
    )

    await _sweep(janitor_session)

    # Booking uploads belong to the booking sweep, whichever organisation owns them.
    assert await _row_exists(other_logo.id)
    assert await _row_exists(cleanco_logo.id)
    assert store.deleted == []


# --- idempotence, logging and failure -----------------------------------------------------


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_a_second_sweep_finds_nothing_and_deletes_nothing_again(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    row = await _upload(db_async, orgs["cleanco"])

    first = await _sweep(janitor_session)
    second = await _sweep(janitor_session)

    assert first.swept == 1
    assert second.swept == 0
    assert store.deleted == [row.object_key]


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_the_sweep_logs_a_count_and_no_file_identity(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    row = await _upload(db_async, orgs["cleanco"])
    caplog.set_level(logging.INFO)

    await _sweep(janitor_session)

    lines = [
        record.getMessage()
        for record in caplog.records
        if record.name.startswith("src.janitorial")
    ]
    joined = " ".join(lines)
    assert COUNT_LINE.search(joined), joined
    assert row.object_key not in joined
    assert str(row.id) not in joined


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_a_failed_object_delete_is_counted_and_does_not_abort_the_sweep(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    await _upload(db_async, orgs["cleanco"])
    store.fail_deletes = True

    result = await _sweep(janitor_session)

    assert result.swept == 1
    assert result.objects_failed == 1


# --- the job ---------------------------------------------------------------------------


def test_the_sweep_job_is_scheduled_hourly_and_monitored() -> None:
    from src.worker import main

    assert main.sweep_janitor_photos in main.WorkerSettings.functions
    assert hasattr(main.sweep_janitor_photos, "__wrapped__")
    assert any(
        job.coroutine is main.sweep_janitor_photos and job.minute == {40}
        for job in main.WorkerSettings.cron_jobs
    )


def test_the_grace_period_is_at_least_twice_the_janitor_outbox_give_up_time() -> None:
    # The phone outbox gives up on a photo after 12 hours (apps/pwa/janitor/AGENTS.md).
    assert timedelta(hours=24) <= photo_sweep.MIN_AGE


# --- review additions (#3594) ------------------------------------------------------------


@pytest.mark.usefixtures("orgs")
async def test_a_janitorial_database_error_deletes_nothing(
    db_async: AsyncSession, orgs: dict[str, str], store: FakeStore
) -> None:
    row = await _upload(db_async, orgs["cleanco"])

    class UnreachableJanitorialSession:
        async def scalars(self, *_args: object, **_kwargs: object) -> None:
            raise RuntimeError("janitorial database unreachable")

        async def execute(self, *_args: object, **_kwargs: object) -> None:
            raise RuntimeError("janitorial database unreachable")

    with pytest.raises(RuntimeError):
        await _sweep(cast(AsyncSession, UnreachableJanitorialSession()))

    assert await _row_exists(row.id)
    assert store.deleted == []


@pytest.mark.usefixtures("orgs")
async def test_an_empty_proof_table_with_old_candidates_skips_the_run(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    # Nothing is attached anywhere: the janitorial database may be empty or wrong, not
    # the photos unattached. The run must not delete old uploads it cannot check.
    row = await _upload(db_async, orgs["cleanco"])

    result = await _sweep(janitor_session)

    assert result.skipped == "proof_photos is empty"
    assert await _row_exists(row.id)
    assert store.deleted == []


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_a_window_with_many_uploads_and_none_attached_skips_the_run(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    # The proof table is not empty (one photo is attached), but that photo is old: a
    # stale janitorial database knows nothing of the window's uploads.
    await db_async.execute(update(OrgUpload).values(created_at=utc_now() - 20 * DAY))
    await db_async.commit()
    rows = [
        await _upload(db_async, orgs["cleanco"]) for _ in range(photo_sweep.MIN_SAMPLE)
    ]

    result = await _sweep(janitor_session)

    assert result.skipped == photo_sweep.NONE_ATTACHED
    assert result.swept == 0
    for row in rows:
        assert await _row_exists(row.id)
    assert store.deleted == []


@pytest.mark.usefixtures("orgs")
async def test_a_quiet_window_is_judged_by_the_empty_guard_alone(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
    some_photo_is_attached: None,
) -> None:
    # Fewer than MIN_SAMPLE window uploads: a new deployment is not blocked forever.
    _ = some_photo_is_attached
    stray = await _upload(
        db_async, orgs["cleanco"], created_ago=3 * DAY, completed_ago=3 * DAY
    )

    result = await _sweep(janitor_session)

    assert result.skipped is None
    assert not await _row_exists(stray.id)
    assert store.deleted == [stray.object_key]


@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_a_second_contractors_unattached_old_photo_is_swept(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
) -> None:
    row = await _upload(db_async, orgs["other-cleaners"])

    await _sweep(janitor_session)

    assert not await _row_exists(row.id)
    assert store.deleted == [row.object_key]


@pytest.mark.parametrize("purpose", ["janitorial-photo-x", "janitorial-problem"])
@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_a_near_miss_purpose_is_never_swept(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
    purpose: str,
) -> None:
    row = await _upload(db_async, orgs["cleanco"], purpose=purpose)

    result = await _sweep(janitor_session)

    assert result.skipped is None
    assert await _row_exists(row.id)
    assert store.deleted == []


@pytest.mark.parametrize(
    ("age", "swept"),
    [
        (DAY - timedelta(minutes=1), False),
        (DAY + timedelta(minutes=1), True),
    ],
    ids=["just-under-24h-kept", "just-over-24h-swept"],
)
@pytest.mark.usefixtures("orgs", "some_photo_is_attached")
async def test_the_grace_period_boundary_is_exactly_24_hours(
    db_async: AsyncSession,
    orgs: dict[str, str],
    janitor_session: AsyncSession,
    store: FakeStore,
    age: timedelta,
    swept: bool,
) -> None:
    row = await _upload(db_async, orgs["cleanco"], created_ago=age, completed_ago=age)

    await _sweep(janitor_session)

    assert (not await _row_exists(row.id)) is swept
    assert (row.object_key in store.deleted) is swept


# --- the job records a skipped run as failed ------------------------------------------------


class _FakeSession:
    async def __aenter__(self) -> _FakeSession:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None


@pytest.mark.parametrize(
    ("result", "recorded", "raises"),
    [
        (photo_sweep.SweepResult(skipped=photo_sweep.EMPTY_PROOFS), False, True),
        (photo_sweep.SweepResult(skipped=photo_sweep.NONE_ATTACHED), False, True),
        (photo_sweep.SweepResult(swept=2), True, False),
    ],
    ids=["empty-skip-fails", "none-attached-skip-fails", "clean-run-succeeds"],
)
async def test_a_skipped_run_is_recorded_as_a_failed_job(
    monkeypatch: pytest.MonkeyPatch,
    result: photo_sweep.SweepResult,
    recorded: bool,
    raises: bool,
) -> None:
    from src import database as main_database
    from src import operational_metrics
    from src.janitorial import database as janitor_database
    from src.janitorial import jobs

    calls: list[tuple[str, bool]] = []

    async def record(_redis: object, name: str, _job_id: str, success: bool) -> None:
        calls.append((name, success))

    async def fake_sweep(*_args: object, **_kwargs: object) -> photo_sweep.SweepResult:
        return result

    monkeypatch.setattr(operational_metrics, "record_job", record)
    monkeypatch.setattr(photo_sweep, "sweep_unattached_photos", fake_sweep)
    monkeypatch.setattr(janitor_database, "create_session", _FakeSession)
    monkeypatch.setattr(main_database, "async_session_factory", _FakeSession)

    run = jobs.sweep_janitor_photos.__wrapped__({"job_id": "j1"})
    if raises:
        with pytest.raises(RuntimeError, match="skipped"):
            await run
    else:
        assert await run == 2
    assert calls == [("sweep_janitor_photos", recorded)]
