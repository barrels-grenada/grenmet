"""The request-kind migration can roll back only when the old check fits."""

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, inspect, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.requests.models import RequestSettings, SenderRequest
from tests.requests.support import open_desk


def _migrate(connection: Connection, *, upgrade: bool = False) -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(
        "requestkinds20270123"
    )
    assert script is not None
    with Operations.context(MigrationContext.configure(connection)):
        if upgrade:
            script.module.upgrade()
        else:
            script.module.downgrade()


def _check_history_column(connection: Connection) -> None:
    def columns() -> set[str]:
        return {
            column["name"]
            for column in inspect(connection).get_columns(
                "request_event", schema="requests"
            )
        }

    assert "assignee_user_id" in columns()
    _migrate(connection)
    assert "assignee_user_id" not in columns()
    _migrate(connection, upgrade=True)
    assert "assignee_user_id" in columns()


async def test_history_column_round_trip(db_async: AsyncSession) -> None:
    await (await db_async.connection()).run_sync(_check_history_column)


@pytest.mark.parametrize("kind", ["noise", "footage"])
async def test_downgrade_refuses_open_forms_and_stored_requests(
    async_client: httpx.AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=(kind,))
    with pytest.raises(RuntimeError, match="Close the new forms before downgrading"):
        async with db_async.begin_nested():
            await (await db_async.connection()).run_sync(_migrate)

    sent = await desk.send(kind)
    assert sent.status_code == 201, sent.text
    reference = sent.json()["reference"]
    settings = await db_async.get(RequestSettings, desk.org_id)
    assert settings is not None
    settings.open_kinds = []
    await db_async.commit()

    with pytest.raises(
        RuntimeError, match="noise or camera footage requests are stored"
    ):
        await (await db_async.connection()).run_sync(_migrate)
    request = await db_async.scalar(
        select(SenderRequest).where(SenderRequest.reference == reference)
    )
    assert request is not None
    assert request.kind == kind
