"""The request-kind migration can roll back only when the old check fits."""

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.requests.models import RequestSettings, SenderRequest
from tests.requests.support import open_desk


def _downgrade(connection: Connection) -> None:
    script = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(
        "requestkinds20270123"
    )
    assert script is not None
    with Operations.context(MigrationContext.configure(connection)):
        script.module.downgrade()


@pytest.mark.parametrize("kind", ["noise", "footage"])
async def test_downgrade_refuses_open_forms_and_stored_requests(
    async_client: httpx.AsyncClient, db_async: AsyncSession, kind: str
) -> None:
    desk = await open_desk(db_async, async_client, open_kinds=(kind,))
    with pytest.raises(RuntimeError, match="Close the new forms before downgrading"):
        async with db_async.begin_nested():
            await (await db_async.connection()).run_sync(_downgrade)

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
        await (await db_async.connection()).run_sync(_downgrade)
    request = await db_async.scalar(
        select(SenderRequest).where(SenderRequest.reference == reference)
    )
    assert request is not None
    assert request.kind == kind
