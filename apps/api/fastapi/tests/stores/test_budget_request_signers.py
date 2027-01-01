"""A budget request nobody can move on says so, and the people who can repair it are
told (#1894)."""

import asyncio
import importlib.util
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import database
from src.auth.config import auth_settings
from src.auth.models import Role, User
from src.config import settings
from src.feature_flags import service as flags
from src.notifications import service as notification_service
from src.notifications.dispatch import link_url
from src.notifications.models import (
    NotificationDelivery,
    NotificationSetting,
    NotificationSnooze,
)
from src.organisations.models import PlatformOrganisation
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.stores import budget_signers, router
from src.stores import notifications as n
from src.stores.access import Context
from src.stores.jobs import check_budget_signers
from src.stores.models import BudgetRequest
from src.stores.schemas import BudgetRequestPublic
from tests.factories import make_user
from tests.stores.budget_support import (
    ALL,
    DEPARTMENT,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    RECEIVE,
    SELF,
    SUBMIT,
    WRITE,
    act,
    asked,
    auth,
    director,
    general_manager,
    grant,
    manager,
    name_deputy,
    person,
    read,
    requester,
    told,
    with_role,
)
from tests.utils.lock_waits import wait_until_blocked


async def _role_giver(db: AsyncSession) -> User:
    return await make_user(db, superuser=True)


async def _leaves(db: AsyncSession, user: User, *, back: bool = False) -> None:
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user.id)
        .values(status=EmploymentStatus.ACTIVE if back else EmploymentStatus.TERMINATED)
    )
    await db.commit()


async def test_a_step_nobody_holds_is_said_and_told(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True, requested_amount_minor=777_66)
    assert sent["nobody_can_sign"] is True

    mine = await told(db_async, user, n.BUDGET_NOBODY_ASKER)
    theirs = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    assert (len(mine), len(theirs)) == (1, 1)
    assert "stores-budget-manager" in theirs[0].body
    assert "for the department of the request" in theirs[0].body
    # Who gives roles cannot open the request; who asked can.
    assert theirs[0].link_path is None
    slug = await db_async.scalar(
        select(PlatformOrganisation.slug).where(PlatformOrganisation.id == "gaa")
    )
    assert mine[0].link_path == (
        f"{auth_settings.OPS_APP_URL}/{slug}/budget/{sent['id']}"
    )
    assert link_url(mine[0].link_path) == mine[0].link_path
    for notice in (*mine, *theirs):
        text = f"{notice.title} {notice.body}"
        for secret in ("777", "Folding", user.full_name):
            assert secret not in text

    # Checked again: nobody is told twice.
    assert await budget_signers.sweep(db_async) == 0
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 1


async def test_budget_switch_controls_signer_checks(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    @asynccontextmanager
    async def session_factory() -> AsyncIterator[AsyncSession]:
        yield db_async

    monkeypatch.setattr(database, "async_session_factory", session_factory)
    monkeypatch.setattr(
        flags, "settings", settings.model_copy(update={"ENVIRONMENT": "production"})
    )
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    req = await db_async.get(BudgetRequest, uuid.UUID(sent["id"]))
    assert req is not None
    assert req.nobody_since is None
    assert await check_budget_signers({}) == 0
    assert not await told(db_async, user, n.BUDGET_NOBODY_ASKER)

    monkeypatch.setattr(flags, "settings", settings)
    assert await check_budget_signers({}) == 1
    since = req.nobody_since
    assert since is not None
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 1

    monkeypatch.setattr(
        flags, "settings", settings.model_copy(update={"ENVIRONMENT": "production"})
    )
    await manager(db_async)
    assert not await budget_signers.note_state(db_async, req, sent["reference"])
    assert await check_budget_signers({}) == 0
    assert req.nobody_since == since


async def test_many_requests_for_one_missing_role_are_one_notice(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    user = await requester(db_async)
    for _ in range(3):
        await asked(async_client, user, submit=True)
    assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 1
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 3


async def test_a_snoozed_missing_role_notice_is_sent_once_after_expiry(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    giver = await _role_giver(db_async)
    user = await requester(db_async)
    now = datetime(2026, 12, 30, 3, tzinfo=UTC).replace(tzinfo=None)
    until = now + timedelta(hours=2)
    monkeypatch.setattr(notification_service, "utc_now", lambda: now)
    monkeypatch.setattr(budget_signers, "utc_now", lambda: now)
    db_async.add(
        NotificationSnooze(
            organisation_id="gaa",
            event_key=n.BUDGET_NEEDS_ROLE,
            created_at=now,
            until=until,
        )
    )
    await db_async.commit()

    sent = await asked(async_client, user, submit=True)
    req = await db_async.get_one(BudgetRequest, uuid.UUID(sent["id"]))
    since = req.nobody_since
    assert since == now
    assert await told(db_async, giver, n.BUDGET_NEEDS_ROLE) == []
    (notice,) = await told(db_async, user, n.BUDGET_NOBODY_ASKER)
    assert notice.body == "Your request is still open. You do not have to ask again."

    now = until
    assert await budget_signers.sweep(db_async) == 0
    assert req.nobody_since == since
    (escalation,) = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    assert escalation.dedupe_key == (
        f"{n.BUDGET_NEEDS_ROLE}:gaa:dept_a:stores-budget-manager:2026-12-29:{giver.id}"
    )

    assert await budget_signers.sweep(db_async) == 0
    assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 1
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 1


async def test_missing_role_notice_supports_maximum_length_ids(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    user = await person(
        db_async, "d" * 100, READ, WRITE, scope=SELF, organisation="o" * 100
    )

    sent = await asked(async_client, user, submit=True)

    assert sent["nobody_can_sign"] is True
    (notice,) = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    assert "stores-budget-manager" in notice.body
    assert await budget_signers.sweep(db_async) == 0
    assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 1


async def test_missing_role_notices_follow_grenada_midnight(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    giver = await _role_giver(db_async)
    user = await requester(db_async)
    for day, hour in ((27, 23), (28, 0), (28, 4)):
        monkeypatch.setattr(
            budget_signers,
            "utc_now",
            lambda d=day, h=hour: datetime(2026, 12, d, h, tzinfo=UTC).replace(
                tzinfo=None
            ),
        )
        await asked(async_client, user, submit=True)
        notices = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
        assert len(notices) == (2 if hour == 4 else 1)


async def test_a_missing_organisation_role_is_reported_for_each_department(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    for department in ("dept_a", "dept_b", "dept_a"):
        user = await requester(db_async, department)
        draft = await asked(async_client, user)
        req = await db_async.get_one(BudgetRequest, uuid.UUID(draft["id"]))
        await n.budget_needs_role(
            db_async,
            req,
            "Budget request",
            role="stores-budget-general-manager",
            whole_organisation=True,
            recipients={giver.id},
            since=datetime(2026, 12, 28, 12, tzinfo=UTC),
        )
    assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 2


async def test_concurrent_submissions_share_one_missing_role_notice(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    giver = await _role_giver(db_async)
    first = await requester(db_async)
    second = await requester(db_async)
    first_draft = await asked(async_client, first)
    second_draft = await asked(async_client, second)
    saving = asyncio.Event()
    finish = asyncio.Event()
    save = router._budget_saved

    async def hold_first(
        session: AsyncSession, ctx: Context, req: BudgetRequest
    ) -> BudgetRequestPublic:
        if str(req.id) == first_draft["id"]:
            saving.set()
            await finish.wait()
        return await save(session, ctx, req)

    monkeypatch.setattr(router, "_budget_saved", hold_first)
    async with asyncio.TaskGroup() as tasks:
        one = tasks.create_task(act(async_client, first, first_draft["id"], "submit"))
        try:
            await asyncio.wait_for(saving.wait(), timeout=10)
            two = tasks.create_task(
                act(async_client, second, second_draft["id"], "submit")
            )
            await wait_until_blocked()
        finally:
            finish.set()
    for submission in (one, two):
        response = submission.result()
        assert response.status_code == 200, response.text
        assert response.json()["nobody_can_sign"] is True
    [notice] = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    deliveries = await db_async.scalar(
        select(func.count()).where(NotificationDelivery.notification_id == notice.id)
    )
    assert deliveries == 1


async def test_one_check_that_fails_stops_no_other(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signer = await manager(db_async)
    user = await requester(db_async)
    first = await asked(async_client, user, submit=True)
    second = await asked(async_client, user, submit=True)
    broken = min(first["id"], second["id"])
    await _leaves(db_async, signer)
    real = budget_signers.check_request

    async def fails(session: AsyncSession, one: uuid.UUID, asker: uuid.UUID) -> bool:
        if str(one) == broken:
            raise TypeError("a text of the organisation that cannot be written")
        return await real(session, one, asker)

    monkeypatch.setattr(budget_signers, "check_request", fails)
    with pytest.raises(RuntimeError, match=r"^1 budget check"):
        await budget_signers.sweep(db_async)
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 1


async def test_an_organisation_does_not_write_the_text_for_role_givers(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    saved = await async_client.put(
        f"/api/v1/notifications/settings/{n.BUDGET_NEEDS_ROLE}",
        params={"organisation_id": "gaa"},
        headers=auth(giver),
        json={
            "enabled": True,
            "email_enabled": True,
            "title_template": "Sign in here",
        },
    )
    assert saved.status_code == 400, saved.text
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=n.BUDGET_NEEDS_ROLE,
            title_template="Sign in here",
            body_template="Sign in here",
        )
    )
    await db_async.commit()
    await asked(async_client, await requester(db_async), submit=True)
    [notice] = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    assert "Sign in here" not in f"{notice.title} {notice.body}"


async def test_a_new_holder_is_told_and_the_request_goes_on(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    signer = await with_role(
        db_async,
        await person(db_async, "dept_a"),
        "stores-budget-manager",
        department="dept_a",
    )
    assert (await read(async_client, user, sent["id"])).json()[
        "nobody_can_sign"
    ] is False
    assert await budget_signers.sweep(db_async) == 1
    assert len(await told(db_async, signer, n.BUDGET_WAITING_MANAGER)) == 1
    assert (await act(async_client, signer, sent["id"], "approve")).status_code == 200


async def test_the_last_holder_leaving_is_told_each_time_it_happens(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    signer = await manager(db_async)
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    assert sent["nobody_can_sign"] is False
    assert await told(db_async, giver, n.BUDGET_NEEDS_ROLE) == []

    for times in (1, 2):
        await _leaves(db_async, signer)
        assert await budget_signers.sweep(db_async) == 1
        # Whoever gives roles hears once a day of each role that is missing.
        assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 1
        assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == times
        await _leaves(db_async, signer, back=True)
        assert await budget_signers.sweep(db_async) == 1


async def test_a_holder_counts_only_where_they_may_sign(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # Another department, another organisation, no key to open requests, an account
    # that is switched off: none of them can sign, so none of them counts.
    await manager(db_async, "dept_b")
    await person(db_async, "dept_far", READ, MANAGER, scope=ALL, organisation="other")
    await person(db_async, "dept_a", MANAGER)
    off = await manager(db_async)
    off.is_active = False
    await db_async.commit()
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    assert sent["nobody_can_sign"] is True

    # A grant for the whole organisation covers the department.
    await person(db_async, "dept_b", READ, MANAGER, scope=ALL)
    assert (await read(async_client, user, sent["id"])).json()[
        "nobody_can_sign"
    ] is False


async def test_one_person_with_two_steps_leaves_the_second_to_nobody(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    both = await manager(db_async)
    await grant(db_async, both, READ, DIRECTOR, scope=DEPARTMENT, department="dept_a")
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    signed = await act(async_client, both, sent["id"], "approve")
    assert signed.json()["nobody_can_sign"] is True
    [notice] = await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    assert "stores-budget-director" in notice.body


async def test_an_earlier_signer_is_not_told_to_decide_after_another_signer(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    both = await with_role(
        db_async, await manager(db_async), "stores-budget-general-manager", scope=ALL
    )
    other = await director(db_async)
    user = await requester(db_async)
    sent = await asked(async_client, user, submit=True)
    signed = await act(async_client, both, sent["id"], "approve")
    assert signed.status_code == 200, signed.text
    advanced = await act(async_client, other, sent["id"], "approve")
    assert advanced.status_code == 200, advanced.text
    assert advanced.json()["nobody_can_sign"] is True
    assert await told(db_async, both, n.BUDGET_WAITING_GENERAL) == []


async def test_the_accounts_office_asking_alone_is_told(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    clerk = await person(db_async, "dept_a", READ, WRITE, SUBMIT, RECEIVE, scope=ALL)
    sent = await asked(async_client, clerk, submit=True)
    for signer in (
        await manager(db_async),
        await director(db_async),
        await general_manager(db_async),
    ):
        done = await act(async_client, signer, sent["id"], "approve")
        assert done.status_code == 200, done.text
    detail = (await read(async_client, clerk, sent["id"])).json()
    assert (detail["status"], detail["nobody_can_sign"]) == ("approved", True)
    assert any(
        "stores-budget-accounts" in notice.body
        and "for the whole organisation" in notice.body
        for notice in await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    )


async def test_a_draft_and_a_closed_request_wait_for_nobody(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    draft = await asked(async_client, user)
    assert draft["nobody_can_sign"] is False
    await asked(async_client, user, submit=True)
    sent = await asked(async_client, user, submit=True)
    cancelled = await act(async_client, user, sent["id"], "cancel")
    assert cancelled.json()["nobody_can_sign"] is False
    stored = await db_async.scalar(
        select(BudgetRequest.nobody_since).where(
            BudgetRequest.id == uuid.UUID(sent["id"])
        )
    )
    assert stored is None


# --- The deputy ----------------------------------------------------------------------


async def test_with_no_one_to_name_a_deputy_the_role_givers_are_told(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    admins = await budget_signers.deputy_admins(db_async, "gaa")
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        await act(async_client, signer, sent["id"], "approve")
    for user_id in (deputy.id, *admins):
        user = await db_async.get(User, user_id)
        assert user is not None
        await _leaves(db_async, user)
    await budget_signers.sweep(db_async)
    assert any(
        "stores-budget-deputy-admin" in notice.body
        for notice in await told(db_async, giver, n.BUDGET_NEEDS_ROLE)
    )


# --- Roles in a database that has them already -------------------------------------------


@pytest.fixture
def migration() -> Any:
    path = Path("alembic/versions/2027-01-15_budget_signers.py")
    spec = importlib.util.spec_from_file_location("budget_signers_migration", path)
    assert spec
    assert spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def test_the_migration_changes_the_seeded_text_only(
    db_async: AsyncSession, migration: Any
) -> None:
    names = list(migration._ROLES)
    for name in names:
        role = await db_async.scalar(select(Role).where(Role.name == name))
        text = "Not in use yet. " + migration._ROLES[name]
        if name == names[0]:
            text = "Our own words"
        if role is None:
            db_async.add(Role(name=name, description=text))
        else:
            role.description = text
    await db_async.commit()

    def run(connection: Connection) -> None:
        with Operations.context(MigrationContext.configure(connection)):
            migration._describe(before=migration._PREFIX, after="")

    await (await db_async.connection()).run_sync(run)
    rows = await db_async.execute(
        select(Role.name, Role.description).where(Role.name.in_(names))
    )
    shown = dict(rows.tuples().all())
    await db_async.rollback()
    assert shown.pop(names[0]) == "Our own words"
    assert shown == {name: migration._ROLES[name] for name in names[1:]}


async def test_a_notice_carries_no_address_that_only_this_computer_has(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    ask = n._budget_link(db_async, "gaa", "/deputy")
    assert (await ask or "").endswith("/budget/deputy")
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", "staging")
    for address, reachable in (
        ("http://localhost:3044", False),
        ("https://ops.example.test/", True),
    ):
        monkeypatch.setattr(auth_settings, "OPS_APP_URL", address)
        link = await n._budget_link(db_async, "gaa", "/deputy")
        assert (link is not None) is reachable
