"""One auth lock order: account, then credential, then session (#3357, #3364)."""

import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import event, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service
from src.auth.account_security import recovery_hash
from src.auth.config import auth_settings
from src.auth.lockout import (
    factor_lockout,
    passkey_fail_account_limit,
    passkey_make_limit,
)
from src.auth.models import Session as LoginSession
from src.auth.passkeys import two_step
from src.database import async_engine, async_session_factory
from src.exceptions import AppException
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now
from tests.auth.test_passkey_two_step import code_session, staff_with_passkey
from tests.auth.test_passkeys import sign_in
from tests.factories import make_user

pytestmark = [pytest.mark.asyncio, pytest.mark.real_step_up]


@pytest.fixture(autouse=True)
def limits(monkeypatch: pytest.MonkeyPatch) -> None:
    for limit in (passkey_fail_account_limit, passkey_make_limit):
        monkeypatch.setattr(limit, "_enabled", False)
    monkeypatch.setattr(
        factor_lockout, "_client", FakeAsyncRedis(decode_responses=True)
    )
    monkeypatch.setattr(factor_lockout, "_enabled", True)
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")


@pytest.fixture(autouse=True)
async def flags_on(db_async: AsyncSession):
    db_async.add(FeatureFlag(key="passkeys", enabled=True, audience={"everyone": True}))
    await db_async.commit()
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


async def test_revoke_access_material_locks_the_account_before_the_sessions(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await sign_in(db_async, user)
    statements: list[str] = []
    engine = async_engine.sync_engine

    def record(_c: object, _cur: object, statement: str, *_rest: object) -> None:
        statements.append(" ".join(statement.split()).lower())

    event.listen(engine, "before_cursor_execute", record)
    try:
        await app_service.revoke_access_material(db_async, user)
    finally:
        event.remove(engine, "before_cursor_execute", record)

    lock = next(
        i
        for i, s in enumerate(statements)
        if s.startswith("select") and 'from "user"' in s and "for update" in s
    )
    delete_sessions = next(
        i for i, s in enumerate(statements) if s.startswith("delete from session")
    )
    assert lock < delete_sessions


async def test_a_recovery_code_is_not_spent_on_a_session_ended_meanwhile(
    async_client, db_async: AsyncSession
) -> None:
    person, _ = await staff_with_passkey(async_client, db_async)
    session = await code_session(db_async, person.user)
    code = "ABCDEF123456ABCDEF123456"
    person.user.mfa_recovery_hashes = [recovery_hash(code)]
    db_async.add(person.user)
    await db_async.commit()
    token = session.headers["Authorization"].removeprefix("Bearer ")
    # The session is loaded in memory as active, then another request rotates it away.
    await db_async.refresh(session.row)
    assert session.row.revoked_at is None
    async with async_session_factory() as other:
        await other.execute(
            update(LoginSession)
            .where(LoginSession.id == session.row.id)
            .values(revoked_at=utc_now())
        )
        await other.commit()

    with pytest.raises(AppException) as refused:
        await two_step.second_step_recovery(db_async, person.user, token, code)

    assert refused.value.status_code == 401
    await db_async.refresh(person.user)
    assert person.user.mfa_recovery_hashes == [recovery_hash(code)]
