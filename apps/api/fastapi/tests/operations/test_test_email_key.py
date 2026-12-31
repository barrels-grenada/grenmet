"""``POST /utils/test-email/`` behind its own global key (#3424 slice 4).

It was superuser-only. It sends a fixed template, but to any address, so it now has an
elevated key and a limit per account.
"""

import logging
import uuid
from unittest.mock import MagicMock

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.auth.permissions import DEFAULT_ROLES, TWO_STEP_PERMISSION_KEYS
from src.rate_limit import limiter
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

KEY = "operations.test_email.send"
RECIPIENT = "someone@example.com"
URL = f"/api/v1/utils/test-email/?email_to={RECIPIENT}"

pytestmark = pytest.mark.usefixtures("encryption_keys", "production_delivery")


@pytest.fixture(autouse=True)
def sent(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    mail = MagicMock(return_value=None)
    monkeypatch.setattr("src.operations.router.send_email", mail)
    return mail


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


async def test_a_superuser_still_sends_it_without_a_step_up(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    sent: MagicMock,
) -> None:
    response = await async_client.post(URL, headers=superuser_token_headers_async)
    assert response.status_code == 201, response.text
    assert sent.call_args.kwargs["email_to"] == RECIPIENT


async def test_a_holder_of_only_the_key_sends_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    response = await async_client.post(URL, headers=await _headers(db_async, KEY))
    assert response.status_code == 201, response.text
    sent.assert_called_once()


@pytest.mark.usefixtures("db_async")
async def test_a_signed_out_caller_is_refused(
    async_client: httpx.AsyncClient, sent: MagicMock
) -> None:
    assert (await async_client.post(URL)).status_code == 401
    sent.assert_not_called()


async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    response = await async_client.post(URL, headers=await _headers(db_async))
    assert response.status_code == 403
    sent.assert_not_called()


@pytest.mark.parametrize("role", sorted(r for r in DEFAULT_ROLES if "console" in r))
async def test_the_keys_of_a_console_role_do_not_open_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock, role: str
) -> None:
    headers = await _headers(db_async, *DEFAULT_ROLES[role][1])
    assert (await async_client.post(URL, headers=headers)).status_code == 403
    sent.assert_not_called()


async def test_a_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    headers = await _headers(db_async, KEY, verified=False)
    assert (await async_client.post(URL, headers=headers)).status_code == 403
    sent.assert_not_called()


async def test_a_department_scoped_grant_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    department = await make_department(db_async, f"dept_{uuid.uuid4().hex[:8]}")
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, KEY)
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    response = await async_client.post(URL, headers=await mfa_headers(db_async, user))
    assert response.status_code == 403
    sent.assert_not_called()


async def test_five_a_minute_for_each_account(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    sent: MagicMock,
) -> None:
    monkeypatch.setattr(limiter, "enabled", True)
    first, second = await _headers(db_async, KEY), await _headers(db_async, KEY)
    statuses = [
        (await async_client.post(URL, headers=first)).status_code for _ in range(6)
    ]
    assert statuses == [201] * 5 + [429]
    assert (await async_client.post(URL, headers=second)).status_code == 201
    assert sent.call_count == 6


async def test_the_log_names_the_sender_and_not_the_address(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, KEY)
    user.roles = [role]
    await db_async.commit()
    headers = await mfa_headers(db_async, user)
    with caplog.at_level(logging.INFO, logger="src.operations.router"):
        assert (await async_client.post(URL, headers=headers)).status_code == 201
    [record] = [r for r in caplog.records if r.name == "src.operations.router"]
    assert record.__dict__["actor_id"] == str(user.id)
    assert RECIPIENT not in repr(record.__dict__)


def test_the_key_is_elevated_and_in_no_default_role() -> None:
    assert KEY in TWO_STEP_PERMISSION_KEYS
    assert not [role for role, (_, keys) in DEFAULT_ROLES.items() if KEY in keys]
