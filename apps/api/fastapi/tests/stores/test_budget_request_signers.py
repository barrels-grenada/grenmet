"""A budget request nobody can move on says so, and the people who can repair it are
told; the same new request sent twice is one request (#1894)."""

import importlib.util
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Connection, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import Role, User
from src.notifications.dispatch import link_url
from src.notifications.models import NotificationSetting
from src.organisations.models import PlatformOrganisation
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.stores import budget_signers
from src.stores import notifications as n
from src.stores.models import BudgetRequest
from tests.factories import make_user
from tests.stores.budget_support import (
    ALL,
    API,
    BODY,
    DEPARTMENT,
    DEPUTY_ADMIN,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    RECEIVE,
    SUBMIT,
    WRITE,
    act,
    asked,
    auth,
    deputy_admin,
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


async def test_many_requests_for_one_missing_role_are_one_notice(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    giver = await _role_giver(db_async)
    user = await requester(db_async)
    for _ in range(3):
        await asked(async_client, user, submit=True)
    assert len(await told(db_async, giver, n.BUDGET_NEEDS_ROLE)) == 1
    assert len(await told(db_async, user, n.BUDGET_NOBODY_ASKER)) == 3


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


async def test_the_administrator_sees_and_hears_whether_the_deputy_can_sign(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    keeper = await deputy_admin(db_async)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        done = await act(async_client, signer, sent["id"], "approve")
        assert done.status_code == 200, done.text

    async def shown() -> tuple[bool, int, int]:
        answer = await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
        body = answer.json()
        return (
            body["can_sign"],
            body["waiting_count"],
            body["waiting_for_nobody_count"],
        )

    assert await shown() == (True, 1, 0)
    assert await budget_signers.sweep(db_async) == 0

    await _leaves(db_async, deputy)
    assert await shown() == (False, 1, 0)
    # The deputy and the request that waits for them.
    assert await budget_signers.sweep(db_async) == 2
    assert await budget_signers.sweep(db_async) == 0
    [notice] = await told(db_async, keeper, n.BUDGET_DEPUTY_CHANGED)
    assert (notice.link_path or "").endswith("/budget/deputy")
    assert "can no longer sign" in notice.title
    assert notice.body.startswith("1 budget request")
    assert deputy.full_name not in f"{notice.title} {notice.body}"
    assert len(await told(db_async, boss, n.BUDGET_NOBODY_ASKER)) == 1

    await _leaves(db_async, deputy, back=True)
    assert await budget_signers.sweep(db_async) == 2
    assert len(await told(db_async, keeper, n.BUDGET_DEPUTY_CHANGED)) == 2


async def test_requests_of_an_earlier_deputy_are_counted(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    earlier = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, earlier)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        await act(async_client, signer, sent["id"], "approve")
    await name_deputy(db_async, async_client, await person(db_async, "dept_a", READ))
    keeper = await deputy_admin(db_async)

    async def counts() -> tuple[int, int, int]:
        body = (
            await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
        ).json()
        return (
            body["waiting_count"],
            body["waiting_for_other_count"],
            body["waiting_for_nobody_count"],
        )

    assert await counts() == (0, 1, 0)
    await _leaves(db_async, earlier)
    assert await counts() == (0, 0, 1)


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


async def test_naming_a_deputy_clears_the_mark(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    signers = (
        await manager(db_async, "dept_hq"),
        await director(db_async, "dept_hq"),
    )
    sent = await asked(async_client, boss, submit=True)
    for signer in signers:
        await act(async_client, signer, sent["id"], "approve")
    await _leaves(db_async, first)
    await budget_signers.sweep(db_async)
    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, second)
    assert (await read(async_client, boss, sent["id"])).json()[
        "nobody_can_sign"
    ] is False
    assert await budget_signers.sweep(db_async) == 0
    # Told by the notice of the naming, not by a second one.
    assert await told(db_async, second, n.BUDGET_WAITING_GENERAL) == []


async def test_only_who_names_the_deputy_reads_the_counts(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    keeper = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    empty = await async_client.get(f"{API}/budget-deputy", headers=auth(keeper))
    assert empty.json()["can_sign"] is False
    refused = await async_client.get(
        f"{API}/budget-deputy", headers=auth(await requester(db_async))
    )
    assert refused.status_code == 403


# --- One request for each try ----------------------------------------------------------


async def _send(
    client: httpx.AsyncClient, user: User, key: str | None, **changes: object
) -> httpx.Response:
    headers = auth(user) | ({"Idempotency-Key": key} if key else {})
    return await client.post(
        f"{API}/budget-requests", headers=headers, json={**BODY, **changes}
    )


async def test_the_same_new_request_twice_is_one_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await _send(async_client, user, "one-try")
    assert first.status_code == 201, first.text
    await act(async_client, user, first.json()["id"], "submit")
    again = await _send(async_client, user, "one-try")
    assert again.status_code == 201, again.text
    # The first one, as it is now: not a copy of the first answer.
    assert again.json()["id"] == first.json()["id"]
    assert again.json()["status"] != "draft"
    count = await db_async.scalar(
        select(func.count())
        .select_from(BudgetRequest)
        .where(BudgetRequest.requester_user_id == user.id)
    )
    assert count == 1


async def test_two_tries_at_once_make_one_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    import asyncio

    user = await requester(db_async)
    answers = await asyncio.gather(
        *(_send(async_client, user, "at-once") for _ in range(4))
    )
    assert {a.status_code for a in answers} == {201}
    assert len({a.json()["id"] for a in answers}) == 1


async def test_a_key_belongs_to_one_person_and_one_content(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await _send(async_client, user, "shared")
    changed = await _send(async_client, user, "shared", item="Chairs")
    assert changed.status_code == 409
    other = await _send(async_client, await requester(db_async), "shared")
    assert other.status_code == 201
    assert other.json()["id"] != first.json()["id"]
    assert (await _send(async_client, user, None)).status_code == 400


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
