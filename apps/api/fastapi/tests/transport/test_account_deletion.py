"""Account deletion clears the rider's saved stop and check-ins (#2894)."""

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.account_deletion import AccountDeletion
from src.transport import account_deletion, database, outbox_handlers
from src.transport.models import CheckIn, RiderStop
from tests.transport.test_runs import transport_db as transport_db


def _message(user_id: UUID) -> outbox.OutboxMessage:
    return outbox.OutboxMessage(
        id=uuid4(),
        organisation_id=None,
        topic=account_deletion.CLEAR_RIDER,
        payload={"user_id": str(user_id)},
        dedupe_key=str(user_id),
        attempts=0,
    )


async def test_the_step_queues_the_account_id(db_async: AsyncSession) -> None:
    user_id = uuid4()
    after = await account_deletion.on_account_deleted(
        db_async,
        AccountDeletion(user_id=user_id, now=datetime.now(UTC), organisations=()),
    )
    await after()
    row = (
        await db_async.execute(
            select(outbox.Outbox).where(
                outbox.Outbox.topic == account_deletion.CLEAR_RIDER,
                outbox.Outbox.dedupe_key == str(user_id),
            )
        )
    ).scalar_one()
    assert row.payload == {"user_id": str(user_id)}


async def test_only_the_deleted_riders_rows_go(
    transport_db: Callable[[], AsyncSession],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gone, kept = uuid4(), uuid4()
    async with transport_db() as session, session.begin():
        await session.execute(
            text(
                "INSERT INTO runs (id, trip_id, service_date) VALUES (70, 1, '2026-03-10')"
            )
        )
        for rider in (gone, kept):
            await session.execute(
                text(
                    "INSERT INTO check_ins (run_id, rider_user_id, stop_id, "
                    "checked_in_at) VALUES (70, :rider, 1, now())"
                ),
                {"rider": rider},
            )
            await session.execute(
                text(
                    "INSERT INTO rider_stops (rider_user_id, stop_id, direction, "
                    "saved_at) VALUES (:rider, 1, 'inbound', now())"
                ),
                {"rider": rider},
            )
    monkeypatch.setattr(database, "create_session", transport_db)

    # The outbox may deliver twice.
    await outbox_handlers.clear_rider(db_async, _message(gone))
    await outbox_handlers.clear_rider(db_async, _message(gone))

    async with transport_db() as session:
        assert list(await session.scalars(select(CheckIn.rider_user_id))) == [kept]
        assert list(await session.scalars(select(RiderStop.rider_user_id))) == [kept]


async def test_a_failure_is_logged_with_the_id_and_left_to_retry(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    class Down:
        async def __aenter__(self) -> None:
            raise OSError("bus database down")

        async def __aexit__(self, *exc: object) -> None:
            return None

    monkeypatch.setattr(database, "create_session", lambda: Down())
    user_id = uuid4()
    with pytest.raises(OSError, match="down"):
        await outbox_handlers.clear_rider(db_async, _message(user_id))
    record = next(r for r in caplog.records if "clean-up failed" in r.message)
    assert record.__dict__["user_id"] == str(user_id)
