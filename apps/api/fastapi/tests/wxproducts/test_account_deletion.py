"""Account deletion clears the name aviation drafts kept for the person (#3423)."""

from collections.abc import Callable
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.wxproducts import account_deletion, database
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions


async def test_step_clears_only_the_deleted_persons_draft_name(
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

    after = await account_deletion.on_account_deleted(
        db_async,
        AccountDeletion(user_id=gone, now=datetime.now(UTC), organisations=()),
    )
    await after()

    async with weather_sessions() as session:
        result = await session.execute(
            text("SELECT actor_id, actor_name FROM aviation_drafts")
        )
        rows = {row[0]: row[1] for row in result}
    assert rows == {str(gone): None, str(kept): "Legacy Name"}


async def test_a_weather_database_failure_does_not_block_the_deletion(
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
    after = await account_deletion.on_account_deleted(
        db_async,
        AccountDeletion(user_id=uuid4(), now=datetime.now(UTC), organisations=()),
    )
    await after()
    assert "clean-up failed" in caplog.text
