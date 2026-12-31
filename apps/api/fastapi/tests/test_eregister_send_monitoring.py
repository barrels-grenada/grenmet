"""Check the delivery alert counts against stored sends."""

import importlib.util
import re
from datetime import datetime, timedelta
from pathlib import Path
from types import ModuleType
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.eregister import models

SCRIPT = Path(__file__).resolve().parents[4] / "scripts/agents/audit-operations.py"


def _load_audit() -> ModuleType:
    spec = importlib.util.spec_from_file_location("audit_operations", SCRIPT)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ops = _load_audit()


def _select_only(sql: str) -> str:
    """Keep the single SELECT inside the test transaction."""
    match = re.fullmatch(
        r"BEGIN READ ONLY;\s*SET LOCAL statement_timeout = '3s';\s*"
        r"(SELECT\b[^;]+);\s*COMMIT;\s*",
        sql,
    )
    assert match is not None, "Unexpected transaction or statements in send_sql"
    return match.group(1)


async def _counts(db: AsyncSession, sql: str) -> tuple[int, int]:
    await db.flush()
    failed, overdue = (await db.execute(text(_select_only(sql)))).one()
    return failed, overdue


@pytest.fixture
async def db_now(db_async: AsyncSession) -> datetime:
    """Use the transaction time without a time zone, like the send columns."""
    now = await db_async.scalar(text("SELECT LOCALTIMESTAMP"))
    assert isinstance(now, datetime)
    return now


def _send(
    created_at: datetime,
    *,
    target: str = "wis2",
    status: str = "failed",
    refused_by_policy: bool = False,
) -> models.ERegisterSend:
    return models.ERegisterSend(
        observation_id=uuid4(),
        station_id="78958",
        observed_at=created_at,
        created_at=created_at,
        target=target,
        status=status,
        refused_by_policy=refused_by_policy,
    )


async def test_policy_refusal_is_excluded(
    db_async: AsyncSession, db_now: datetime
) -> None:
    """A staging refusal has the same status as a delivery failure."""
    row = _send(db_now, refused_by_policy=True)
    db_async.add(row)
    sql = ops.send_sql("wis2")
    assert await _counts(db_async, sql) == (0, 0)

    row.refused_by_policy = False
    assert await _counts(db_async, sql) == (1, 0)


async def test_recent_delivery_failure_counts_until_seven_days(
    db_async: AsyncSession, db_now: datetime
) -> None:
    cutoff = db_now - timedelta(days=7)
    row = _send(cutoff + timedelta(minutes=1))
    db_async.add(row)
    sql = ops.send_sql("wis2")
    assert await _counts(db_async, sql) == (1, 0)

    row.created_at = cutoff
    assert await _counts(db_async, sql) == (1, 0)
    row.created_at = cutoff - timedelta(minutes=1)
    assert await _counts(db_async, sql) == (0, 0)


@pytest.mark.parametrize("age", [timedelta(minutes=20), timedelta(days=30)])
async def test_overdue_queue_counts_independently_of_failure_age(
    db_async: AsyncSession, db_now: datetime, age: timedelta
) -> None:
    row = _send(db_now - age, status="queued")
    db_async.add(row)
    sql = ops.send_sql("wis2")
    assert await _counts(db_async, sql) == (0, 1)

    row.next_retry_at = db_now + timedelta(minutes=1)
    assert await _counts(db_async, sql) == (0, 0)
    row.next_retry_at = db_now - timedelta(minutes=15)
    assert await _counts(db_async, sql) == (0, 0)
    row.next_retry_at = db_now - timedelta(minutes=16)
    assert await _counts(db_async, sql) == (0, 1)


async def test_email_failure_counts_only_for_email(
    db_async: AsyncSession, db_now: datetime
) -> None:
    db_async.add(_send(db_now, target="email"))
    assert await _counts(db_async, ops.send_sql("email")) == (1, 0)
    assert await _counts(db_async, ops.send_sql("wis2")) == (0, 0)


async def test_fallback_counts_recent_policy_refusals(
    db_async: AsyncSession, db_now: datetime
) -> None:
    """Only the advisory audit retries on permission errors, never the daily run."""
    db_async.add_all(
        [
            _send(db_now, refused_by_policy=True),
            _send(db_now),
            _send(db_now - timedelta(days=8), refused_by_policy=True),
            _send(db_now - timedelta(days=30), status="queued"),
        ]
    )
    sql = ops.send_sql("wis2", skip_refusals=False)
    assert await _counts(db_async, sql) == (2, 1)
