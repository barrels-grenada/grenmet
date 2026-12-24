"""Budget requests: asking, changing, submitting, cancelling, reading and the deputy."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.factories import make_department, make_user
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
    SELF,
    WRITE,
    accounts,
    act,
    ask,
    asked,
    auth,
    general_manager,
    grant,
    manager,
    name_deputy,
    person,
    read,
    requester,
    step_states,
    with_role,
)

# --- Asking --------------------------------------------------------------------


async def test_a_request_is_filed_under_the_askers_own_department(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    created = await asked(async_client, user)

    assert created["status"] == "draft"
    assert created["department_id"] == "dept_a"
    assert created["organisation_id"] == "gaa"
    assert created["requester_user_id"] == str(user.id)
    assert created["reference"].startswith("BUD-")
    assert created["round"] == 1
    assert [s["state"] for s in created["steps"]] == ["pending"] * 3


async def test_the_balance_is_worked_out_and_over_budget_is_marked(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    inside = await asked(async_client, user)
    over = await asked(
        async_client, user, budgeted_amount_minor=100_00, requested_amount_minor=250_00
    )
    free = await asked(async_client, user, budgeted_amount_minor=0)

    assert (inside["balance_minor"], inside["over_budget"]) == (50_00, False)
    assert (over["balance_minor"], over["over_budget"]) == (-150_00, True)
    assert free["over_budget"] is True


@pytest.mark.parametrize(
    "changes",
    [
        {"basis": "substitute"},
        {"basis": "substitute", "replaces_item": "Chairs"},
        {"basis": "substitute", "substitute_reason": "The tables come first"},
        {"basis": "substitute", "replaces_item": "  ", "substitute_reason": "x"},
        {"requested_amount_minor": -1},
        {"requested_amount_minor": 0},
        {"budgeted_amount_minor": -1},
        {"currency": "xcd"},
        {"currency": "EC"},
        {"currency": "JPY"},
        {"budget_year": 1999},
        {"item": "   "},
        {"basis": "other"},
    ],
)
async def test_a_bad_request_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient, changes: dict
) -> None:
    user = await requester(db_async)
    response = await ask(async_client, user, **changes)
    assert response.status_code == 422, response.text


async def test_a_substitute_keeps_what_it_replaces_and_why(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    created = await asked(
        async_client,
        user,
        basis="substitute",
        replaces_item="Chairs",
        substitute_reason="The tables are needed first",
    )
    assert created["replaces_item"] == "Chairs"
    assert created["substitute_reason"] == "The tables are needed first"


async def test_a_budgeted_request_does_not_keep_substitute_text(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    created = await asked(
        async_client, user, replaces_item="Chairs", substitute_reason="Because"
    )
    assert created["replaces_item"] is None
    assert created["substitute_reason"] is None


async def test_sending_needs_its_own_key(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # Built by hand: the helper adds the submit key whenever write is held.
    only_writes = await person(db_async, "dept_a")
    await grant(db_async, only_writes, READ, WRITE, scope=SELF)
    draft = await asked(async_client, only_writes)

    refused = await act(async_client, only_writes, draft["id"], "submit")
    assert refused.status_code == 403
    assert (await read(async_client, only_writes, draft["id"])).json()["status"] == (
        "draft"
    )


async def test_asking_needs_the_write_key(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    reader = await person(db_async, "dept_a", READ, scope=SELF)
    nobody = await person(db_async, "dept_a")
    assert (await ask(async_client, reader)).status_code == 403
    assert (await ask(async_client, nobody)).status_code == 403
    listing = await async_client.get(f"{API}/budget-requests", headers=auth(nobody))
    assert listing.status_code == 403


# --- Who sees what -------------------------------------------------------------


async def test_a_draft_is_seen_only_by_the_person_who_asks(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    draft = await asked(async_client, user)

    assert (await read(async_client, user, draft["id"])).status_code == 200
    assert (await read(async_client, boss, draft["id"])).status_code == 404
    listing = await async_client.get(f"{API}/budget-requests", headers=auth(boss))
    assert listing.json()["count"] == 0


async def test_a_submitted_request_is_seen_by_its_departments_manager_only(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    own_boss = await manager(db_async, "dept_a")
    other_boss = await manager(db_async, "dept_b")
    created = await asked(async_client, user, submit=True)

    assert (await read(async_client, own_boss, created["id"])).status_code == 200
    # Outside the caller's reach: 404, never 403.
    assert (await read(async_client, other_boss, created["id"])).status_code == 404
    mine = await async_client.get(f"{API}/budget-requests", headers=auth(own_boss))
    other = await async_client.get(f"{API}/budget-requests", headers=auth(other_boss))
    assert [r["id"] for r in mine.json()["data"]] == [created["id"]]
    assert other.json()["count"] == 0


async def test_the_list_filters_in_sql_and_pages(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    boss = await manager(db_async, "dept_a")
    for _ in range(3):
        await asked(async_client, user, submit=True)
    await asked(async_client, user)

    response = await async_client.get(
        f"{API}/budget-requests?size=2&status=waiting_manager", headers=auth(boss)
    )
    body = response.json()
    assert (body["count"], len(body["data"])) == (3, 2)
    assert {r["status"] for r in body["data"]} == {"waiting_manager"}
    mine = await async_client.get(
        f"{API}/budget-requests?mine=true", headers=auth(user)
    )
    assert mine.json()["count"] == 4


async def test_a_whole_organisation_holder_reads_every_department(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await general_manager(db_async)
    first = await asked(async_client, await requester(db_async, "dept_a"), submit=True)
    second = await asked(async_client, await requester(db_async, "dept_b"), submit=True)
    listing = await async_client.get(f"{API}/budget-requests", headers=auth(boss))
    assert {r["id"] for r in listing.json()["data"]} == {first["id"], second["id"]}


async def test_a_department_scoped_general_key_gives_no_reach(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # The last step is the organisation's: a department grant of its key counts for nothing.
    narrow = await person(db_async, "dept_a", READ, scope=SELF)
    await grant(db_async, narrow, GENERAL, department="dept_a")
    created = await asked(
        async_client, await requester(db_async, "dept_a"), submit=True
    )
    assert (await read(async_client, narrow, created["id"])).status_code == 404


@pytest.mark.parametrize("returned", [False, True])
async def test_a_cancelled_draft_stays_private(
    db_async: AsyncSession, async_client: httpx.AsyncClient, returned: bool
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    readers = (boss, await general_manager(db_async), await accounts(db_async))
    draft = await asked(async_client, user, submit=returned)
    if returned:
        sent_back = await act(
            async_client, boss, draft["id"], "return", note="Add a quotation"
        )
        assert sent_back.status_code == 200, sent_back.text
        changed = await async_client.patch(
            f"{API}/budget-requests/{draft['id']}",
            headers=auth(user),
            json={**BODY, "details": "Never sent"},
        )
        assert changed.status_code == 200, changed.text
    cancelled = await act(async_client, user, draft["id"], "cancel")
    assert cancelled.json()["status"] == "cancelled"

    history = f"/api/v1/audit/stores_budget_request/{draft['id']}"
    for reader in readers:
        assert (await read(async_client, reader, draft["id"])).status_code == 404
        listing = await async_client.get(f"{API}/budget-requests", headers=auth(reader))
        assert listing.json()["count"] == 0
        assert (
            await async_client.get(history, headers=auth(reader))
        ).status_code == 403
    assert (await read(async_client, user, draft["id"])).status_code == 200


async def test_a_request_cancelled_after_it_was_sent_stays_readable(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    assert (await act(async_client, user, created["id"], "cancel")).status_code == 200
    assert (await read(async_client, boss, created["id"])).status_code == 200
    listing = await async_client.get(f"{API}/budget-requests", headers=auth(boss))
    assert listing.json()["count"] == 1


@pytest.mark.parametrize(("sent", "kept"), [(None, "USD"), ("EUR", "EUR")])
async def test_a_change_without_a_currency_keeps_the_one_of_the_draft(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    sent: str | None,
    kept: str,
) -> None:
    user = await requester(db_async)
    draft = await asked(async_client, user, currency="USD")
    body = {key: value for key, value in BODY.items() if key != "currency"}
    if sent:
        body["currency"] = sent
    changed = await async_client.patch(
        f"{API}/budget-requests/{draft['id']}", headers=auth(user), json=body
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["currency"] == kept
    assert (await read(async_client, user, draft["id"])).json()["currency"] == kept


# --- Change, submit, cancel ----------------------------------------------------


async def test_a_draft_can_be_changed_and_a_submitted_request_cannot(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    draft = await asked(async_client, user)
    changed = await async_client.patch(
        f"{API}/budget-requests/{draft['id']}",
        headers=auth(user),
        json={**BODY, "item": "Stacking chairs", "requested_amount_minor": 90_00},
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["item"] == "Stacking chairs"
    assert changed.json()["balance_minor"] == 410_00

    assert (await act(async_client, user, draft["id"], "submit")).status_code == 200
    again = await async_client.patch(
        f"{API}/budget-requests/{draft['id']}", headers=auth(user), json=BODY
    )
    assert again.status_code == 409


async def test_only_the_person_who_asks_can_change_submit_or_cancel(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    colleague = await person(db_async, "dept_a", READ, WRITE, MANAGER)
    created = await asked(async_client, user, submit=True)
    draft = await asked(async_client, user)

    patch = await async_client.patch(
        f"{API}/budget-requests/{draft['id']}", headers=auth(colleague), json=BODY
    )
    # A colleague cannot even see another person's draft.
    assert patch.status_code == 404
    assert (
        await act(async_client, colleague, created["id"], "cancel")
    ).status_code == 403
    assert (
        await act(async_client, colleague, draft["id"], "submit")
    ).status_code == 404


async def test_submit_sends_the_request_to_the_first_step(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    draft = await asked(async_client, user)
    response = await act(async_client, user, draft["id"], "submit")
    assert response.status_code == 200, response.text
    detail = response.json()
    assert detail["status"] == "waiting_manager"
    assert step_states(detail) == {
        "manager": "waiting",
        "director": "pending",
        "general": "pending",
    }
    assert detail["submitted_at"] is not None
    # A second submit is refused: the draft is gone.
    assert (await act(async_client, user, draft["id"], "submit")).status_code == 409


async def test_cancel_works_from_a_draft_and_before_any_yes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    draft = await asked(async_client, user)
    waiting = await asked(async_client, user, submit=True)

    for created in (draft, waiting):
        response = await act(async_client, user, created["id"], "cancel")
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "cancelled"
        assert (
            await act(async_client, user, created["id"], "cancel")
        ).status_code == 409


# --- Steps the person who asks holds, and the deputy ----------------------------


async def test_a_managers_own_request_goes_to_the_director(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(db_async, "dept_a", READ, WRITE, MANAGER)
    created = await asked(async_client, boss, submit=True)
    assert created["status"] == "waiting_director"
    assert step_states(created) == {
        "manager": "not_needed",
        "director": "waiting",
        "general": "pending",
    }
    assert [d["decision"] for d in created["decisions"]] == ["not_needed"]
    assert created["decisions"][0]["decided_by_user_id"] is None


async def test_a_directors_own_request_goes_to_the_manager_first(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    head = await person(db_async, "dept_a", READ, WRITE, DIRECTOR)
    created = await asked(async_client, head, submit=True)
    assert created["status"] == "waiting_manager"
    assert step_states(created) == {
        "manager": "waiting",
        "director": "not_needed",
        "general": "pending",
    }


async def test_someone_who_holds_two_steps_skips_both(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    both = await person(db_async, "dept_a", READ, WRITE, MANAGER, DIRECTOR)
    created = await asked(async_client, both, submit=True)
    assert created["status"] == "waiting_general"
    assert step_states(created) == {
        "manager": "not_needed",
        "director": "not_needed",
        "general": "waiting",
    }


async def test_a_step_held_for_another_department_is_not_skipped(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    elsewhere = await requester(db_async)
    await make_department(db_async, "dept_b")
    await grant(db_async, elsewhere, MANAGER, scope=DEPARTMENT, department="dept_b")
    created = await asked(async_client, elsewhere, submit=True)
    assert created["status"] == "waiting_manager"


async def test_the_general_managers_own_request_needs_a_named_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)

    draft = await asked(async_client, boss)
    refused = await act(async_client, boss, draft["id"], "submit")
    assert refused.status_code == 409
    assert "deputy" in refused.json()["detail"].lower()
    # The refusal changed nothing: still a draft, no row written.
    detail = (await read(async_client, boss, draft["id"])).json()
    assert detail["status"] == "draft"
    assert detail["decisions"] == []

    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    submitted = await act(async_client, boss, draft["id"], "submit")
    assert submitted.status_code == 200, submitted.text
    detail = submitted.json()
    assert detail["status"] == "waiting_manager"
    assert detail["general_by_deputy"] is True


async def test_the_general_managers_own_request_waits_at_the_last_step_for_the_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)

    created = await asked(async_client, boss, submit=True)
    assert created["status"] == "waiting_general"
    assert created["general_by_deputy"] is True
    general = next(s for s in created["steps"] if s["step"] == "general")
    assert (general["state"], general["by_deputy"]) == ("waiting", True)
    # The deputy sees it without any approval key.
    assert (await read(async_client, deputy, created["id"])).status_code == 200


async def test_a_deputy_who_is_the_one_asking_cannot_sign_their_own(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(db_async, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    await name_deputy(db_async, async_client, boss)
    refused = await ask(async_client, boss, submit=True)
    assert refused.status_code == 409


# --- The deputy itself ---------------------------------------------------------


async def test_the_deputy_is_read_and_set_with_a_key_of_its_own(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    first = await person(db_async, "dept_a", READ)
    second = await person(db_async, "dept_b", READ)

    empty = await async_client.get(f"{API}/budget-deputy", headers=auth(admin))
    assert empty.status_code == 200
    assert empty.json()["user_id"] is None

    for user in (first, second):
        response = await async_client.put(
            f"{API}/budget-deputy", headers=auth(admin), json={"user_id": str(user.id)}
        )
        assert response.status_code == 200, response.text
        assert response.json()["user_id"] == str(user.id)
        assert response.json()["named_by_name"]
    assert (await async_client.get(f"{API}/budget-deputy", headers=auth(admin))).json()[
        "user_id"
    ] == str(second.id)


async def test_the_deputy_must_be_an_active_employee(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    without_job = await make_user(db_async)
    response = await async_client.put(
        f"{API}/budget-deputy",
        headers=auth(admin),
        json={"user_id": str(without_job.id)},
    )
    assert response.status_code == 422


async def test_a_deputy_without_the_deputy_role_is_refused_and_with_it_signs(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    candidate = await person(db_async, "dept_a")  # employed, no role at all

    refused = await async_client.put(
        f"{API}/budget-deputy",
        headers=auth(admin),
        json={"user_id": str(candidate.id)},
    )
    assert refused.status_code == 422
    assert "stores-budget-deputy" in refused.json()["detail"]
    assert (await async_client.get(f"{API}/budget-deputy", headers=auth(admin))).json()[
        "user_id"
    ] is None

    await with_role(db_async, candidate, "stores-budget-deputy", department="dept_a")
    named = await async_client.put(
        f"{API}/budget-deputy",
        headers=auth(admin),
        json={"user_id": str(candidate.id)},
    )
    assert named.status_code == 200, named.text

    # The whole way of a general manager's own request, signed by that deputy.
    boss = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    created = await asked(async_client, boss, submit=True)
    assert created["status"] == "waiting_general"
    assert (await read(async_client, candidate, created["id"])).status_code == 200
    done = await act(async_client, candidate, created["id"], "approve")
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "approved"


async def test_the_deputy_needs_the_key_for_the_whole_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    ordinary = await requester(db_async)
    scoped = await person(db_async, "dept_a", DEPUTY_ADMIN)
    candidate = await person(db_async, "dept_b", READ)
    for user in (ordinary, scoped):
        assert (
            await async_client.get(f"{API}/budget-deputy", headers=auth(user))
        ).status_code == 403
        put = await async_client.put(
            f"{API}/budget-deputy",
            headers=auth(user),
            json={"user_id": str(candidate.id)},
        )
        assert put.status_code == 403


async def test_the_access_answer_tells_what_the_caller_may_do(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss = await person(db_async, "dept_a", READ, WRITE, MANAGER, DIRECTOR)
    answer = (await async_client.get(f"{API}/access", headers=auth(boss))).json()
    assert answer["can_read_budget_requests"] is True
    assert answer["can_write_budget_requests"] is True
    assert answer["budget_steps_held"] == ["manager", "director"]
    assert answer["is_budget_deputy"] is False
    assert answer["can_receive_budget_requests"] is False
    assert answer["can_manage_budget_deputy"] is False

    await grant(db_async, boss, DEPUTY_ADMIN, scope=ALL)
    deputy_view = (await async_client.get(f"{API}/access", headers=auth(boss))).json()
    assert deputy_view["can_manage_budget_deputy"] is True
