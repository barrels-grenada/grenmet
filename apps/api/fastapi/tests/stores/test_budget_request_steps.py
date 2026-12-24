"""Budget requests: the three steps, reject, return, and who may sign what."""

import asyncio

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.stores.models import BudgetRequestDecision
from tests.stores.budget_support import (
    ALL,
    API,
    BODY,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    WRITE,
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
    step_states,
)


async def _rows(db: AsyncSession, request_id: str) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(BudgetRequestDecision)
            .where(BudgetRequestDecision.request_id == request_id)
        )
        or 0
    )


async def _all_three_yes(
    client: httpx.AsyncClient, db: AsyncSession, request_id: str, dept: str = "dept_a"
) -> None:
    for signer in (
        await manager(db, dept),
        await director(db, dept),
        await general_manager(db),
    ):
        response = await act(client, signer, request_id, "approve")
        assert response.status_code == 200, response.text


# --- The ordinary path ----------------------------------------------------------


async def test_three_yes_in_order_end_with_the_accounts_office(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    head = await director(db_async)
    gm = await general_manager(db_async)
    created = await asked(async_client, user, submit=True)

    first = await act(async_client, boss, created["id"], "approve", note="Fine")
    assert first.json()["status"] == "waiting_director"
    second = await act(async_client, head, created["id"], "approve")
    assert second.json()["status"] == "waiting_general"
    last = await act(async_client, gm, created["id"], "approve")
    detail = last.json()
    assert detail["status"] == "approved"
    assert step_states(detail) == {
        "manager": "approved",
        "director": "approved",
        "general": "approved",
    }
    assert [d["decided_by_user_id"] for d in detail["decisions"]] == [
        str(boss.id),
        str(head.id),
        str(gm.id),
    ]
    assert detail["decisions"][0]["decided_by_name"] == boss.full_name
    assert detail["decisions"][0]["note"] == "Fine"


async def test_a_step_cannot_be_signed_out_of_order_or_by_the_wrong_holder(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    head = await director(db_async)
    gm = await general_manager(db_async)
    nobody = await person(db_async, "dept_a", READ, scope=ALL)
    created = await asked(async_client, user, submit=True)

    # Waiting at the manager: the director and the general manager must wait their turn.
    assert (await act(async_client, head, created["id"], "approve")).status_code == 409
    assert (await act(async_client, gm, created["id"], "approve")).status_code == 409
    # Somebody who holds no step at all is refused outright.
    assert (
        await act(async_client, nobody, created["id"], "approve")
    ).status_code == 403
    detail = (await read(async_client, user, created["id"])).json()
    assert detail["status"] == "waiting_manager"
    assert await _rows(db_async, created["id"]) == 0


async def test_a_manager_of_another_department_cannot_reach_the_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    created = await asked(
        async_client, await requester(db_async, "dept_a"), submit=True
    )
    stranger = await manager(db_async, "dept_b")
    assert (
        await act(async_client, stranger, created["id"], "approve")
    ).status_code == 404


async def test_a_director_can_hold_several_departments(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    head = await person(db_async, "dept_a", READ, DIRECTOR)
    await person(db_async, "dept_b")
    from tests.stores.budget_support import grant

    await grant(db_async, head, READ, DIRECTOR, department="dept_b")
    for dept in ("dept_a", "dept_b"):
        created = await asked(
            async_client, await requester(db_async, dept), submit=True
        )
        await act(async_client, await manager(db_async, dept), created["id"], "approve")
        response = await act(async_client, head, created["id"], "approve")
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "waiting_general"


# --- Nobody decides about their own, or twice -----------------------------------


async def test_nobody_decides_about_their_own_request_at_any_step(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    everything = await person(
        db_async,
        "dept_hq",
        READ,
        WRITE,
        MANAGER,
        DIRECTOR,
        GENERAL,
        scope=ALL,
    )
    created = await asked(async_client, everything, submit=True)
    assert created["status"] == "waiting_general"
    response = await act(async_client, everything, created["id"], "approve")
    assert response.status_code == 403
    for verb in ("reject", "return"):
        assert (
            await act(async_client, everything, created["id"], verb, note="No")
        ).status_code == 403
    assert await _rows(db_async, created["id"]) == 3 - 1  # two not needed, no yes


async def test_nobody_decides_twice_about_the_same_round(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    both = await person(db_async, "dept_a", READ, MANAGER, DIRECTOR)
    created = await asked(async_client, user, submit=True)

    assert (await act(async_client, both, created["id"], "approve")).status_code == 200
    again = await act(async_client, both, created["id"], "approve")
    assert again.status_code == 409
    assert "already decided" in again.json()["detail"]
    detail = (await read(async_client, user, created["id"])).json()
    assert detail["status"] == "waiting_director"
    assert await _rows(db_async, created["id"]) == 1


async def test_the_same_person_may_decide_again_in_a_new_round(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    await act(async_client, boss, created["id"], "approve")
    head = await director(db_async)
    sent_back = await act(
        async_client, head, created["id"], "return", note="Add a quote"
    )
    assert sent_back.json()["status"] == "draft"

    await act(async_client, user, created["id"], "submit")
    again = await act(async_client, boss, created["id"], "approve")
    assert again.status_code == 200, again.text
    assert again.json()["round"] == 2


async def test_two_people_deciding_at_the_same_moment_write_one_decision(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await manager(db_async)
    second = await manager(db_async)
    created = await asked(async_client, user, submit=True)

    results = await asyncio.gather(
        act(async_client, first, created["id"], "approve"),
        act(async_client, second, created["id"], "approve"),
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    assert await _rows(db_async, created["id"]) == 1
    detail = (await read(async_client, user, created["id"])).json()
    assert detail["status"] == "waiting_director"


# --- Reject and return ---------------------------------------------------------


async def test_a_rejection_needs_a_reason_and_is_final(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)

    assert (await act(async_client, boss, created["id"], "reject")).status_code == 422
    blank = await act(async_client, boss, created["id"], "reject", note="  ")
    assert blank.status_code == 422
    rejected = await act(
        async_client, boss, created["id"], "reject", note="Not this year"
    )
    assert rejected.status_code == 200, rejected.text
    detail = rejected.json()
    assert detail["status"] == "rejected"
    assert step_states(detail)["manager"] == "rejected"
    assert detail["decisions"][-1]["note"] == "Not this year"

    for verb in ("approve", "submit", "cancel"):
        assert (await act(async_client, boss, created["id"], verb)).status_code in (
            403,
            409,
        )
        assert (await act(async_client, user, created["id"], verb)).status_code == 409
    changed = await async_client.patch(
        f"{API}/budget-requests/{created['id']}", headers=auth(user), json=BODY
    )
    assert changed.status_code == 409


async def test_a_return_needs_a_reason_and_starts_the_steps_again(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    head = await director(db_async)
    created = await asked(async_client, user, submit=True)
    await act(async_client, boss, created["id"], "approve")

    assert (await act(async_client, head, created["id"], "return")).status_code == 422
    sent_back = await act(
        async_client, head, created["id"], "return", note="Add a second quotation"
    )
    assert sent_back.status_code == 200, sent_back.text
    draft = sent_back.json()
    assert draft["status"] == "draft"
    assert draft["round"] == 2
    assert step_states(draft) == {
        "manager": "pending",
        "director": "pending",
        "general": "pending",
    }
    before = {d["id"]: d for d in draft["decisions"]}
    assert [(d["round"], d["step"], d["decision"]) for d in draft["decisions"]] == [
        (1, "manager", "approved"),
        (1, "director", "returned"),
    ]

    # The person who asks changes it and sends it again: the steps begin at the first.
    changed = await async_client.patch(
        f"{API}/budget-requests/{created['id']}",
        headers=auth(user),
        json={**BODY, "details": "Two quotations attached"},
    )
    assert changed.status_code == 200
    resent = await act(async_client, user, created["id"], "submit")
    detail = resent.json()
    assert detail["status"] == "waiting_manager"
    assert step_states(detail) == {
        "manager": "waiting",
        "director": "pending",
        "general": "pending",
    }
    # Earlier rows are shown, with names, and were not touched.
    after = {d["id"]: d for d in detail["decisions"]}
    assert set(before) <= set(after)
    for key, row in before.items():
        assert after[key] == row
    assert after[next(iter(before))]["decided_by_name"] == boss.full_name


async def test_cancel_is_refused_after_the_first_yes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    await act(async_client, boss, created["id"], "approve")
    refused = await act(async_client, user, created["id"], "cancel")
    assert refused.status_code == 409
    assert (await read(async_client, user, created["id"])).json()["can_cancel"] is False


async def test_a_request_that_skipped_the_first_step_can_be_cancelled_before_any_yes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(db_async, "dept_a", READ, WRITE, MANAGER)
    created = await asked(async_client, boss, submit=True)
    assert created["status"] == "waiting_director"
    cancelled = await act(async_client, boss, created["id"], "cancel")
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"


# --- The deputy at the last step -----------------------------------------------


async def test_the_deputy_signs_the_last_step_of_the_general_managers_own_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    other_gm = await general_manager(db_async, "dept_fin")
    await name_deputy(db_async, async_client, deputy)
    gm = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    created = await asked(async_client, gm, submit=True)
    await act(
        async_client, await manager(db_async, "dept_hq"), created["id"], "approve"
    )
    await act(
        async_client, await director(db_async, "dept_hq"), created["id"], "approve"
    )

    # A second general manager does not sign in the deputy's place.
    assert (
        await act(async_client, other_gm, created["id"], "approve")
    ).status_code == 403
    response = await act(async_client, deputy, created["id"], "approve")
    assert response.status_code == 200, response.text
    detail = response.json()
    assert detail["status"] == "approved"
    last = next(s for s in detail["steps"] if s["step"] == "general")
    assert (last["state"], last["by_deputy"], last["decided_by_name"]) == (
        "approved",
        True,
        deputy.full_name,
    )


async def test_a_deputy_who_signed_an_earlier_step_cannot_sign_the_last_one(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # One person holds the director step and is also the deputy.
    deputy = await person(db_async, "dept_hq", READ, DIRECTOR)
    await name_deputy(db_async, async_client, deputy)
    gm = await person(db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, scope=ALL)
    created = await asked(async_client, gm, submit=True)
    assert created["status"] == "waiting_director"

    assert (
        await act(async_client, deputy, created["id"], "approve")
    ).status_code == 200
    # The deputy already signed this round, so the request reaches the last step
    # with nobody who could sign it: it says so, and waits for the next one named.
    detail = (await read(async_client, gm, created["id"])).json()
    assert detail["status"] == "waiting_general"
    assert detail["waiting_for_deputy"] is True
    assert detail["can_decide"] is False
    stuck = await act(async_client, deputy, created["id"], "approve")
    assert stuck.status_code == 409
    assert "waits for a deputy" in stuck.json()["detail"]

    # The organisation names another deputy; that person gets the request.
    replacement = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, replacement)
    done = await act(async_client, replacement, created["id"], "approve")
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "approved"
