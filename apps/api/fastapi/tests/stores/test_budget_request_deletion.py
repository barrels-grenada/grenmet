"""A budget request and the deletion of an account: names in notices, and late changes."""

import asyncio
import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth.models import User
from src.database import async_session_factory
from src.notifications.models import Notification
from src.notifications.named_people import ABOUT_DELETED
from src.organisations import grants
from src.stores import notifications
from src.stores.models import BudgetDeputy, BudgetRequest, BudgetRequestStatus
from tests.stores.budget_support import (
    API,
    BODY,
    act,
    ask,
    asked,
    auth,
    deputy_admin,
    manager,
    person,
    requester,
    with_role,
)
from tests.utils.lock_waits import wait_until_blocked


async def _delete(user_id: uuid.UUID) -> None:
    async with async_session_factory() as other:
        gone = await other.get_one(User, user_id)
        await auth_service.delete_user(session=other, user=gone)


def _deleted_before_the_lock(
    monkeypatch: pytest.MonkeyPatch, user_id: uuid.UUID
) -> None:
    """The person is let in, and the account is gone before the change takes its turn."""
    hold = grants.hold_accounts

    async def deleted_meanwhile(session: AsyncSession, *user_ids: uuid.UUID) -> None:
        monkeypatch.setattr(grants, "hold_accounts", hold)
        await _delete(user_id)
        await hold(session, *user_ids)

    monkeypatch.setattr(grants, "hold_accounts", deleted_meanwhile)


@pytest.mark.parametrize("step", ["sent", "approved"])
async def test_a_request_and_the_deletion_of_whoever_asked_take_turns(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    step: str,
) -> None:
    """The step is written and nobody is told yet when the deletion starts. Both go
    through, and nobody keeps a notice with the name."""
    maria = await requester(db_async)
    maria.first_name, maria.last_name = "Maria", "Joseph"
    await db_async.commit()
    head = await with_role(
        db_async,
        await manager(db_async),
        "stores-budget-manager",
        department="dept_a",
    )
    await with_role(
        db_async,
        await person(db_async, "dept_a"),
        "stores-budget-director",
        department="dept_a",
    )
    maria_id = maria.id
    draft = await asked(async_client, maria)
    if step == "approved":
        sent = await act(async_client, maria, draft["id"], "submit")
        assert sent.status_code == 200, sent.text
    deletions: list[asyncio.Task[None]] = []
    tell = notifications.budget_waiting

    async def the_deletion_starts(
        session: AsyncSession, *args: Any, **told: Any
    ) -> int:
        await session.flush()
        deletions.append(asyncio.create_task(_delete(maria_id)))
        await wait_until_blocked()
        return await tell(session, *args, **told)

    monkeypatch.setattr(notifications, "budget_waiting", the_deletion_starts)
    who, verb = (maria, "submit") if step == "sent" else (head, "approve")
    done = await act(async_client, who, draft["id"], verb)
    assert done.status_code == 200, done.text
    await asyncio.wait_for(deletions[0], 20)

    texts = await db_async.execute(select(Notification.title, Notification.body))
    left = str(texts.all())
    assert "Maria" not in left
    assert ABOUT_DELETED in left


@pytest.mark.parametrize("change", ["edit", "submit", "cancel"])
async def test_a_change_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    change: str,
) -> None:
    maria = await requester(db_async)
    draft = await asked(async_client, maria)
    url = f"{API}/budget-requests/{draft['id']}"
    seen = {"revision": draft["revision"], "round": draft["round"]}
    _deleted_before_the_lock(monkeypatch, maria.id)
    if change == "edit":
        late = await async_client.patch(
            url, headers=auth(maria), json={**BODY, "item": "Too late", **seen}
        )
    else:
        late = await async_client.post(
            f"{url}/{change}", headers=auth(maria), json=seen
        )
    assert late.status_code == 409, late.text
    assert late.json()["detail"] == "This account has been deleted"
    saved = await db_async.get_one(
        BudgetRequest, uuid.UUID(draft["id"]), populate_existing=True
    )
    assert (saved.status, saved.item) == (BudgetRequestStatus.DRAFT, BODY["item"])


async def test_a_new_request_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    maria = await requester(db_async)
    _deleted_before_the_lock(monkeypatch, maria.id)
    late = await ask(async_client, maria)
    assert late.status_code == 409, late.text
    assert (await db_async.scalars(select(BudgetRequest))).all() == []


async def test_somebody_who_was_deleted_meanwhile_is_not_named_deputy(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    admin = await deputy_admin(db_async)
    chosen = await person(db_async, "dept_hq", "stores.budget_request.read")
    _deleted_before_the_lock(monkeypatch, chosen.id)
    late = await async_client.put(
        f"{API}/budget-deputy", headers=auth(admin), json={"user_id": str(chosen.id)}
    )
    assert late.status_code == 409, late.text
    assert (await db_async.scalars(select(BudgetDeputy))).all() == []
