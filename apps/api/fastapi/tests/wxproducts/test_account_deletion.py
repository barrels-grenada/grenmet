"""Account deletion clears the name aviation drafts kept for the person (#3423)."""

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.account_deletion import AccountDeletion
from src.wxproducts import account_deletion, database, outbox_handlers
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions


def _message(user_id: object) -> outbox.OutboxMessage:
    return outbox.OutboxMessage(
        id=uuid4(),
        organisation_id=None,
        topic=account_deletion.CLEAR_DRAFT_NAMES,
        payload={"user_id": str(user_id)},
        dedupe_key=str(user_id),
        attempts=0,
    )


async def test_the_step_queues_the_account_id_in_the_deletions_transaction(
    db_async: AsyncSession,
) -> None:
    user_id = uuid4()
    after = await account_deletion.on_account_deleted(
        db_async,
        AccountDeletion(user_id=user_id, now=datetime.now(UTC), organisations=()),
    )
    await after()
    row = (
        await db_async.execute(
            select(outbox.Outbox).where(
                outbox.Outbox.topic == account_deletion.CLEAR_DRAFT_NAMES
            )
        )
    ).scalar_one()
    assert row.payload == {"user_id": str(user_id)}


async def test_handler_clears_only_the_deleted_persons_draft_name(
    weather_sessions: Callable[[], AsyncSession],
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gone, kept = uuid4(), uuid4()
    async with weather_sessions() as session, session.begin():
        for actor_id in (gone, kept):
            await session.execute(
                text(
                    "INSERT INTO aviation_drafts(id,kind,station,content,revision,"
                    "actor_id,actor_name,updated_at) VALUES "
                    "(:id,'METAR','TGPY','{}',1,:actor,'Legacy Name',now())"
                ),
                {"id": uuid4(), "actor": str(actor_id)},
            )
    monkeypatch.setattr(database, "create_session", lambda: weather_sessions())

    await outbox_handlers.clear_draft_names(db_async, _message(gone))

    async with weather_sessions() as session:
        result = await session.execute(
            text("SELECT actor_id, actor_name FROM aviation_drafts")
        )
        rows = {row[0]: row[1] for row in result}
    assert rows == {str(gone): None, str(kept): "Legacy Name"}


async def test_missing_deployed_database_leaves_draft_cleanup_to_retry(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.config import settings

    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(database, "create_session", lambda: None)
    with pytest.raises(RuntimeError, match="WXPRODUCTS_DATABASE_URL"):
        await outbox_handlers.clear_draft_names(db_async, _message(uuid4()))


async def test_a_weather_failure_is_logged_with_the_id_and_left_to_retry(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    class Down:
        async def __aenter__(self) -> None:
            raise OSError("weather database down")

        async def __aexit__(self, *exc: object) -> None:
            return None

    monkeypatch.setattr(database, "create_session", lambda: Down())
    user_id = uuid4()
    with pytest.raises(OSError, match="down"):
        await outbox_handlers.clear_draft_names(db_async, _message(user_id))
    record = next(r for r in caplog.records if "clean-up failed" in r.message)
    assert record.__dict__["user_id"] == str(user_id)
