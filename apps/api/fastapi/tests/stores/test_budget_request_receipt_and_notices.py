"""Budget requests: the accounts office, ``waiting_for_me`` and the notices."""

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import events
from src.stores import notifications as n
from tests.stores.budget_support import (
    ALL,
    API,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    RECEIVE,
    WRITE,
    accounts,
    act,
    asked,
    auth,
    director,
    general_manager,
    manager,
    name_deputy,
    person,
    read,
    requester,
    told,
    with_role,
)

# --- Receive ---------------------------------------------------------------------


async def _approved(
    client: httpx.AsyncClient, db: AsyncSession, dept: str = "dept_a"
) -> tuple[dict, object]:
    user = await requester(db, dept)
    created = await asked(client, user, submit=True)
    for signer in (
        await manager(db, dept),
        await director(db, dept),
        await general_manager(db),
    ):
        response = await act(client, signer, created["id"], "approve")
        assert response.status_code == 200, response.text
    return created, user


async def test_the_accounts_office_takes_an_approved_request_over(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    created, user = await _approved(async_client, db_async)
    office = await accounts(db_async)

    assert (await read(async_client, office, created["id"])).json()["can_receive"]
    response = await act(
        async_client, office, created["id"], "receive", note="Ledger ref 2027-114"
    )
    assert response.status_code == 200, response.text
    detail = response.json()
    assert detail["status"] == "received"
    assert detail["receipt_note"] == "Ledger ref 2027-114"
    assert detail["received_by_name"] == office.full_name
    assert detail["received_at"] is not None
    assert detail["can_receive"] is False
    assert (
        await act(async_client, office, created["id"], "receive")
    ).status_code == 409
    assert (await act(async_client, user, created["id"], "cancel")).status_code == 409


async def test_the_receipt_note_is_at_most_one_hundred_characters(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    created, _ = await _approved(async_client, db_async)
    office = await accounts(db_async)
    assert (
        await act(async_client, office, created["id"], "receive", note="x" * 101)
    ).status_code == 422
    assert (
        await act(async_client, office, created["id"], "receive", note="x" * 100)
    ).status_code == 200


async def test_only_the_accounts_office_for_the_whole_organisation_may_receive(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    created, user = await _approved(async_client, db_async)
    scoped = await person(db_async, "dept_a", READ, RECEIVE)
    gm = await general_manager(db_async, "dept_hq2")
    for who in (scoped, gm):
        assert (await act(async_client, who, created["id"], "receive")).status_code in (
            403,
            404,
        )
    assert (await act(async_client, user, created["id"], "receive")).status_code == 403
    assert (await read(async_client, user, created["id"])).json()[
        "status"
    ] == "approved"


async def test_a_request_that_is_not_approved_cannot_be_received(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    created = await asked(async_client, await requester(db_async), submit=True)
    office = await accounts(db_async)
    assert (
        await act(async_client, office, created["id"], "receive")
    ).status_code == 409


async def test_the_accounts_office_does_not_receive_its_own_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    office = await person(db_async, "dept_fin", READ, WRITE, RECEIVE, scope=ALL)
    created = await asked(async_client, office, submit=True)
    for signer in (
        await manager(db_async, "dept_fin"),
        await director(db_async, "dept_fin"),
        await general_manager(db_async),
    ):
        await act(async_client, signer, created["id"], "approve")
    assert (
        await act(async_client, office, created["id"], "receive")
    ).status_code == 403


# --- waiting_for_me ----------------------------------------------------------------


async def _waiting(client: httpx.AsyncClient, user, query: str = "") -> dict:
    response = await client.get(
        f"{API}/budget-requests?waiting_for_me=true{query}", headers=auth(user)
    )
    assert response.status_code == 200, response.text
    return response.json()


async def test_waiting_for_me_is_exactly_what_the_caller_can_decide_now(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await manager(db_async, "dept_a")
    head = await director(db_async, "dept_a")
    gm = await general_manager(db_async)
    user = await requester(db_async, "dept_a")
    other = await requester(db_async, "dept_b")
    at_manager = await asked(async_client, user, submit=True)
    at_director = await asked(async_client, user, submit=True)
    await act(async_client, boss, at_director["id"], "approve")
    at_general = await asked(async_client, user, submit=True)
    await act(async_client, boss, at_general["id"], "approve")
    await act(async_client, head, at_general["id"], "approve")
    elsewhere = await asked(async_client, other, submit=True)
    await asked(async_client, user)  # a draft

    def ids(body: dict) -> set[str]:
        return {r["id"] for r in body["data"]}

    assert ids(await _waiting(async_client, boss)) == {at_manager["id"]}
    assert ids(await _waiting(async_client, head)) == {at_director["id"]}
    assert ids(await _waiting(async_client, gm)) == {at_general["id"]}
    assert ids(await _waiting(async_client, user)) == set()
    # Somebody else's department manager does not see the first department's.
    other_boss = await manager(db_async, "dept_b")
    assert ids(await _waiting(async_client, other_boss)) == {elsewhere["id"]}


async def test_waiting_for_me_agrees_with_can_decide_on_every_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    both = await person(db_async, "dept_a", READ, MANAGER, DIRECTOR)
    user = await requester(db_async, "dept_a")
    for _ in range(3):
        await asked(async_client, user, submit=True)
    first = (
        await async_client.get(f"{API}/budget-requests?size=100", headers=auth(both))
    ).json()
    # After deciding one, the person has used up that round for it.
    await act(async_client, both, first["data"][0]["id"], "approve")

    everything = (
        await async_client.get(f"{API}/budget-requests?size=100", headers=auth(both))
    ).json()["data"]
    expected = {r["id"] for r in everything if r["can_decide"]}
    assert len(expected) == 2
    assert {
        r["id"] for r in (await _waiting(async_client, both, "&size=100"))["data"]
    } == expected


async def test_waiting_for_me_counts_and_pages_in_the_query(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await manager(db_async, "dept_a")
    user = await requester(db_async, "dept_a")
    for _ in range(5):
        await asked(async_client, user, submit=True)
    page = await _waiting(async_client, boss, "&size=2&page=3")
    assert page["count"] == 5
    assert len(page["data"]) == 1


async def test_a_deputy_sees_the_request_waiting_for_them_and_general_holders_do_not(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    other_gm = await general_manager(db_async, "dept_fin")
    gm = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    created = await asked(async_client, gm, submit=True)
    assert created["status"] == "waiting_general"

    assert [r["id"] for r in (await _waiting(async_client, deputy))["data"]] == [
        created["id"]
    ]
    assert (await _waiting(async_client, other_gm))["count"] == 0
    assert (await _waiting(async_client, gm))["count"] == 0


# --- Notices -----------------------------------------------------------------------


async def _setup_roles(db: AsyncSession, dept: str = "dept_a") -> dict:
    return {
        "manager": await with_role(
            db, await person(db, dept), "stores-budget-manager", department=dept
        ),
        "other_manager": await with_role(
            db, await person(db, "dept_b"), "stores-budget-manager", department="dept_b"
        ),
        "director": await with_role(
            db, await person(db, dept), "stores-budget-director", department=dept
        ),
        "general": await with_role(
            db, await person(db, "dept_hq"), "stores-budget-general-manager", scope=ALL
        ),
        "accounts": await with_role(
            db, await person(db, "dept_fin"), "stores-budget-accounts", scope=ALL
        ),
    }


async def test_the_events_are_registered_with_their_roles() -> None:
    for key, role in (
        (n.BUDGET_WAITING_MANAGER, "stores-budget-manager"),
        (n.BUDGET_WAITING_DIRECTOR, "stores-budget-director"),
        (n.BUDGET_WAITING_GENERAL, "stores-budget-general-manager"),
        (n.BUDGET_WAITING_ACCOUNTS, "stores-budget-accounts"),
    ):
        assert events.get(key).default_roles == (role,)
    for key in (
        n.BUDGET_APPROVED,
        n.BUDGET_REJECTED,
        n.BUDGET_RETURNED,
        n.BUDGET_RECEIVED,
    ):
        assert events.get(key).key == key


async def test_each_step_is_told_in_turn_and_the_asker_at_the_end(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async)
    scoped_accounts = await with_role(
        db_async,
        await person(db_async, "dept_a"),
        "stores-budget-accounts",
        department="dept_a",
    )
    user = await requester(db_async)
    created = await asked(async_client, user, submit=True)

    assert len(await told(db_async, team["manager"], n.BUDGET_WAITING_MANAGER)) == 1
    # Another department's manager and the later steps are not told yet.
    assert await told(db_async, team["other_manager"], n.BUDGET_WAITING_MANAGER) == []
    assert await told(db_async, team["director"], n.BUDGET_WAITING_DIRECTOR) == []
    assert await told(db_async, user, n.BUDGET_WAITING_MANAGER) == []

    await act(async_client, team["manager"], created["id"], "approve")
    assert len(await told(db_async, team["director"], n.BUDGET_WAITING_DIRECTOR)) == 1
    assert await told(db_async, team["manager"], n.BUDGET_WAITING_DIRECTOR) == []

    await act(async_client, team["director"], created["id"], "approve")
    assert len(await told(db_async, team["general"], n.BUDGET_WAITING_GENERAL)) == 1

    assert await told(db_async, user, n.BUDGET_APPROVED) == []
    await act(async_client, team["general"], created["id"], "approve")
    assert len(await told(db_async, user, n.BUDGET_APPROVED)) == 1
    assert len(await told(db_async, team["accounts"], n.BUDGET_WAITING_ACCOUNTS)) == 1
    assert await told(db_async, scoped_accounts, n.BUDGET_WAITING_ACCOUNTS) == []

    await act(async_client, team["accounts"], created["id"], "receive")
    assert len(await told(db_async, user, n.BUDGET_RECEIVED)) == 1


async def test_nobody_is_told_about_a_step_that_is_not_needed(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async)
    # A department manager asks: their own step is left out, the director is told.
    asking = await person(db_async, "dept_a", READ, WRITE, MANAGER)
    await with_role(db_async, asking, "stores-budget-manager", department="dept_a")
    await asked(async_client, asking, submit=True)

    assert len(await told(db_async, team["director"], n.BUDGET_WAITING_DIRECTOR)) == 1
    assert await told(db_async, team["manager"], n.BUDGET_WAITING_MANAGER) == []
    assert await told(db_async, asking, n.BUDGET_WAITING_MANAGER) == []


async def test_the_deputy_is_told_and_the_general_managers_are_not(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async, "dept_hq")
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    gm = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    await asked(async_client, gm, submit=True)

    assert len(await told(db_async, deputy, n.BUDGET_WAITING_GENERAL)) == 1
    assert await told(db_async, team["general"], n.BUDGET_WAITING_GENERAL) == []


async def test_a_rejection_and_a_return_tell_the_person_who_asked(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async)
    user = await requester(db_async)
    first = await asked(async_client, user, submit=True)
    second = await asked(async_client, user, submit=True)
    await act(
        async_client, team["manager"], first["id"], "reject", note="Secret reason"
    )
    await act(async_client, team["manager"], second["id"], "return", note="Secret note")

    rejected = await told(db_async, user, n.BUDGET_REJECTED)
    returned = await told(db_async, user, n.BUDGET_RETURNED)
    assert [x.entity_id for x in rejected] == [first["id"]]
    assert [x.entity_id for x in returned] == [second["id"]]


async def test_a_notice_holds_no_amount_and_no_note(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async)
    user = await requester(db_async)
    created = await asked(
        async_client, user, submit=True, requested_amount_minor=123_456_78
    )
    await act(
        async_client,
        team["manager"],
        created["id"],
        "return",
        note="Quote XJ-4471 missing",
    )
    every = []
    for who, key in (
        (team["manager"], n.BUDGET_WAITING_MANAGER),
        (user, n.BUDGET_RETURNED),
    ):
        every += await told(db_async, who, key)
    assert every
    for notice in every:
        text = f"{notice.title} {notice.body}"
        assert "BUD-" in text
        for secret in ("123456", "1,234", "XJ-4471", "Folding tables"):
            assert secret not in text


async def test_a_new_round_tells_the_step_again(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    team = await _setup_roles(db_async)
    user = await requester(db_async)
    created = await asked(async_client, user, submit=True)
    await act(async_client, team["manager"], created["id"], "return", note="Change it")
    await act(async_client, user, created["id"], "submit")
    assert len(await told(db_async, team["manager"], n.BUDGET_WAITING_MANAGER)) == 2
