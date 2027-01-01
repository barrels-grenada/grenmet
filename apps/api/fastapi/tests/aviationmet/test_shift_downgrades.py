"""A downgrade must keep signed handovers and report records."""

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications.config import notification_settings
from tests.aviationmet.test_handover import CORRECTION, _body, _signed, _staffed, _write
from tests.aviationmet.test_sent_reports import SENT
from tests.aviationmet.test_sent_reports import _body as report_body


async def _refused(db: AsyncSession, revision: str, table: str) -> None:
    def downgrade(connection: Connection) -> None:
        script = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(
            revision
        )
        assert script is not None
        with (
            Operations.context(MigrationContext.configure(connection)),
            pytest.raises(RuntimeError, match="Downgrade refused"),
        ):
            script.module.downgrade()
        assert (
            connection.execute(
                text("SELECT to_regclass(:name)"), {"name": f"aviationmet.{table}"}
            ).scalar_one()
            is not None
        )

    await (await db.connection()).run_sync(downgrade)


@pytest.mark.asyncio
async def test_downgrade_keeps_a_signed_handover(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    staff, observer, _ = await _staffed(db_async)
    await _write(async_client, staff, observer, _body())
    await _refused(db_async, "aviationmethandover20270115", "shift_handover")


@pytest.mark.asyncio
async def test_downgrade_keeps_a_sent_report(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    staff, observer, _ = await _staffed(db_async)
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_GMS_ORGANISATION_ID", staff.org_id
    )
    saved = await async_client.post(SENT, headers=staff.h(observer), json=report_body())
    assert saved.status_code == 201, saved.text
    await _refused(db_async, "aviationmetsent20270116", "sent_report")


@pytest.mark.asyncio
async def test_downgrade_keeps_corrections(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    staff, writer, _ = await _staffed(db_async)
    url = await _signed(async_client, staff, _body())
    added = await async_client.post(
        f"{url}/corrections", headers=staff.h(writer), json=CORRECTION
    )
    assert added.status_code == 201, added.text
    await _refused(db_async, "metcorrection20270116", "shift_handover_correction")
