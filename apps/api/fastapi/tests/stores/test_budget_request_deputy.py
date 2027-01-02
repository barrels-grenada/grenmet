"""Budget requests: who the deputy is, what a request keeps, and what a decision stores."""

import asyncio

import httpx
import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User, UserRoleAssignment
from src.notifications import events
from src.notifications.models import NotificationSetting
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.stores import notifications as n
from src.stores import router
from src.stores.access import BUDGET_READ_AS_DEPUTY as READ_AS_DEPUTY
from src.stores.access import Context
from src.stores.models import BudgetDeputy, BudgetRequest
from src.stores.schemas import BudgetRequestPublic
from tests.stores.budget_support import (
    ALL,
    API,
    BODY,
    DEPUTY_ADMIN,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    WRITE,
    act,
    asked,
    auth,
    change,
    director,
    manager,
    name_deputy,
    new_try,
    person,
    put_deputy,
    read,
    requester,
    told,
    with_role,
)
from tests.utils.lock_waits import wait_until_blocked


async def _put(client: httpx.AsyncClient, admin: User, deputy: User) -> httpx.Response:
    return await put_deputy(client, admin, deputy.id)


async def _boss(db: AsyncSession) -> User:
    """Holds only the last step, so a request of theirs waits at the first two."""
    return await person(db, "dept_hq", READ, WRITE, GENERAL, scope=ALL)


async def _through_first_two(
    client: httpx.AsyncClient, db: AsyncSession, request_id: str
) -> None:
    for signer in (await manager(db, "dept_hq"), await director(db, "dept_hq")):
        done = await act(client, signer, request_id, "approve")
        assert done.status_code == 200, done.text


# --- Who may name the deputy --------------------------------------------------------


async def test_nobody_names_themselves_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    refused = await _put(async_client, admin, admin)
    assert refused.status_code == 422
    assert "names themselves" in refused.json()["detail"]
    got = await async_client.get(f"{API}/budget-deputy", headers=auth(admin))
    assert got.json()["user_id"] is None


async def test_a_deputy_the_asker_named_does_not_count_for_the_askers_requests(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    candidate = await person(db_async, "dept_a", READ)
    admin = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, DEPUTY_ADMIN, scope=ALL
    )
    assert (await _put(async_client, admin, candidate)).status_code == 200
    draft = await asked(async_client, admin)
    refused = await act(async_client, admin, draft["id"], "submit")
    assert refused.status_code == 409
    assert "named this deputy yourself" in refused.json()["detail"]

    # Another administrator naming the same person again is the way out.
    other = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    assert (await _put(async_client, other, candidate)).status_code == 200
    assert len(await told(db_async, candidate, n.BUDGET_DEPUTY_NAMED)) == 2
    sent = await act(async_client, admin, draft["id"], "submit")
    assert sent.status_code == 200, sent.text


async def test_a_request_reaching_the_last_step_skips_a_deputy_its_asker_named(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    candidate = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, candidate)
    admin = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, DEPUTY_ADMIN, scope=ALL
    )
    created = await asked(async_client, admin, submit=True)
    # The asker names the same person again while the request is on its way.
    assert (await _put(async_client, admin, candidate)).status_code == 200
    await _through_first_two(async_client, db_async, created["id"])
    detail = (await read(async_client, admin, created["id"])).json()
    assert detail["waiting_for_deputy"] is True
    assert (await read(async_client, candidate, created["id"])).status_code == 404

    other = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    assert (await _put(async_client, other, candidate)).status_code == 200
    done = await act(async_client, candidate, created["id"], "approve")
    assert done.status_code == 200, done.text


async def test_the_deputy_is_read_fresh_when_the_request_reaches_the_last_step(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    import asyncio

    from sqlalchemy import select

    first = await person(db_async, "dept_a", READ)
    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await _boss(db_async)
    created = await asked(async_client, boss, submit=True)
    await act(
        async_client, await manager(db_async, "dept_hq"), created["id"], "approve"
    )

    head = await director(db_async, "dept_hq")
    # A second session is naming another deputy, not yet committed, while the
    # director approves: the approval waits for the row, then reads the new deputy.
    row = await db_async.scalar(
        select(BudgetDeputy)
        .where(BudgetDeputy.organisation_id == "gaa")
        .with_for_update()
    )
    assert row is not None
    row.user_id = second.id
    await db_async.flush()
    approval = asyncio.create_task(act(async_client, head, created["id"], "approve"))
    await wait_until_blocked()
    assert not approval.done()
    await db_async.commit()
    assert (await approval).status_code == 200
    assert (await read(async_client, second, created["id"])).status_code == 200
    assert (await read(async_client, first, created["id"])).status_code == 404


async def test_naming_a_deputy_waits_for_an_approval_without_an_appointment(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await _boss(db_async)
    request_id = (await asked(async_client, boss, submit=True))["id"]
    await act(async_client, await manager(db_async, "dept_hq"), request_id, "approve")
    head = await director(db_async, "dept_hq")
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    next_deputy = await person(db_async, "dept_a", READ)
    await db_async.execute(delete(BudgetDeputy).where(BudgetDeputy.user_id == first.id))
    await db_async.commit()

    saving, finish = asyncio.Event(), asyncio.Event()
    save = router._budget_saved

    async def hold_approval(
        session: AsyncSession, ctx: Context, req: BudgetRequest
    ) -> BudgetRequestPublic:
        assert req.deputy_user_id is None
        saving.set()
        await finish.wait()
        return await save(session, ctx, req)

    monkeypatch.setattr(router, "_budget_saved", hold_approval)
    async with asyncio.TaskGroup() as tasks:
        approval = tasks.create_task(act(async_client, head, request_id, "approve"))
        try:
            await asyncio.wait_for(saving.wait(), timeout=10)
            appointment = tasks.create_task(_put(async_client, admin, next_deputy))
            await wait_until_blocked()
        finally:
            finish.set()
    assert approval.result().status_code == appointment.result().status_code == 200
    visible = await read(async_client, next_deputy, request_id)
    assert visible.status_code == 200, visible.text
    assert visible.json()["can_decide"] is True


async def test_an_account_that_is_not_active_cannot_be_named_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    candidate = await person(db_async, "dept_a", READ)
    candidate.is_active = False
    await db_async.commit()
    admin = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    refused = await _put(async_client, admin, candidate)
    assert refused.status_code == 422


# --- A request keeps the deputy it reached the last step with -----------------------


async def test_a_request_stays_with_the_deputy_it_reached_the_last_step_with(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await _boss(db_async)
    created = await asked(async_client, boss, submit=True)
    await _through_first_two(async_client, db_async, created["id"])

    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, second)

    # The new deputy has nothing to sign for this request, and does not see it.
    assert (await read(async_client, second, created["id"])).status_code == 404
    waiting = await async_client.get(
        f"{API}/budget-requests?waiting_for_me=true", headers=auth(second)
    )
    assert waiting.json()["count"] == 0
    assert (
        await act(async_client, second, created["id"], "approve")
    ).status_code == 404

    mine = await async_client.get(
        f"{API}/budget-requests?waiting_for_me=true", headers=auth(first)
    )
    assert [row["id"] for row in mine.json()["data"]] == [created["id"]]
    done = await act(async_client, first, created["id"], "approve")
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "approved"
    assert any(d["by_deputy"] for d in done.json()["decisions"])


async def test_a_request_with_no_deputy_who_can_sign_goes_to_the_next_one_named(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await _boss(db_async)
    created = await asked(async_client, boss, submit=True)
    # The deputy leaves before the request gets to the last step.
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == first.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()
    await _through_first_two(async_client, db_async, created["id"])

    detail = (await read(async_client, boss, created["id"])).json()
    assert detail["status"] == "waiting_general"
    assert detail["waiting_for_deputy"] is True
    assert await told(db_async, first, n.BUDGET_WAITING_GENERAL) == []
    # Nobody can sign it, and the person who asks cannot choose the signer.
    stuck = await act(async_client, boss, created["id"], "approve")
    assert stuck.status_code in (403, 409)

    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, second)
    # The new deputy is told they were named and how many wait: a number only.
    notices = await told(db_async, second, n.BUDGET_DEPUTY_NAMED)
    assert len(notices) == 1
    assert "1 budget request" in notices[0].body
    assert "Folding" not in notices[0].body
    again = (await read(async_client, boss, created["id"])).json()
    assert again["waiting_for_deputy"] is False
    done = await act(async_client, second, created["id"], "approve")
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "approved"


async def test_a_deputy_who_lost_the_role_hands_the_request_to_the_next_one_named(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await _boss(db_async)
    created = await asked(async_client, boss, submit=True)
    await _through_first_two(async_client, db_async, created["id"])
    assert (await read(async_client, first, created["id"])).status_code == 200

    await db_async.execute(
        delete(UserRoleAssignment).where(UserRoleAssignment.user_id == first.id)
    )
    await db_async.commit()
    assert (await read(async_client, boss, created["id"])).json()[
        "waiting_for_deputy"
    ] is True
    second = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, second)
    assert (
        await act(async_client, second, created["id"], "approve")
    ).status_code == 200


async def test_the_person_named_is_not_given_a_request_they_asked_themselves(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    boss = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    created = await asked(async_client, boss, submit=True)
    assert created["status"] == "waiting_general"
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == first.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()
    # The only one who could be named is the asker: they cannot sign their own.
    admin = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    assert (await _put(async_client, admin, boss)).status_code == 200
    detail = (await read(async_client, boss, created["id"])).json()
    assert detail["can_decide"] is False
    assert (await act(async_client, boss, created["id"], "approve")).status_code == 403


# --- A decision stores what it was made on ------------------------------------------


async def test_a_decision_keeps_the_amount_and_currency_it_was_made_on(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    sent_back = await act(
        async_client, boss, created["id"], "return", note="Too dear, ask for less"
    )
    assert sent_back.status_code == 200
    changed = await change(
        async_client,
        user,
        created["id"],
        {**BODY, "requested_amount_minor": 90_00, "currency": "USD"},
    )
    assert changed.status_code == 200, changed.text
    assert (await act(async_client, user, created["id"], "submit")).status_code == 200
    done = await act(async_client, boss, created["id"], "approve")
    rows = done.json()["decisions"]
    assert [(r["round"], r["requested_amount_minor"], r["currency"]) for r in rows] == [
        (1, 450_00, "XCD"),
        (2, 90_00, "USD"),
    ]


async def test_a_step_that_is_not_needed_keeps_the_amount_and_no_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    boss = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    created = await asked(async_client, boss, submit=True)
    rows = created["decisions"]
    assert {(r["step"], r["decision"]) for r in rows} == {
        ("manager", "not_needed"),
        ("director", "not_needed"),
    }
    assert all(r["requested_amount_minor"] == 450_00 for r in rows)
    assert not any(r["by_deputy"] for r in rows)
    done = await act(async_client, deputy, created["id"], "approve")
    last = done.json()["decisions"][-1]
    assert (last["step"], last["by_deputy"], last["requested_amount_minor"]) == (
        "general",
        True,
        450_00,
    )


# --- Amounts and currency -----------------------------------------------------------


async def test_a_request_is_for_more_than_nothing_in_a_listed_currency(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    for changes in (
        {"requested_amount_minor": 0},
        {"currency": "JPY"},
    ):
        refused = await async_client.post(
            f"{API}/budget-requests", headers=new_try(user), json={**BODY, **changes}
        )
        assert refused.status_code == 422, changes
    for currency in ("XCD", "USD", "EUR", "GBP"):
        made = await asked(async_client, user, currency=currency)
        assert made["currency"] == currency


async def test_two_administrators_naming_the_first_deputy_at_once_and_one_stays(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    second = await person(db_async, "dept_a", READ)
    one = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    two = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    url = f"{API}/budget-deputy"
    shown = await async_client.get(url, headers=auth(one))
    assert shown.status_code == 200, shown.text
    empty = shown.json()
    assert empty["user_id"] is None
    assert empty["state_key"] is None
    seen = {"replaces": empty["user_id"], "state_key": empty["state_key"]}
    results = await asyncio.gather(
        async_client.put(
            url, headers=auth(one), json={**seen, "user_id": str(first.id)}
        ),
        async_client.put(
            url, headers=auth(two), json={**seen, "user_id": str(second.id)}
        ),
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    [saved] = [r.json() for r in results if r.status_code == 200]
    named = await async_client.get(f"{API}/budget-deputy", headers=auth(one))
    assert named.json()["user_id"] == saved["user_id"]


@pytest.mark.parametrize("eligibility", ["employment", "read_grant"])
async def test_an_appointment_checks_eligibility_after_waiting_for_the_deputy_lock(
    db_async: AsyncSession, async_client: httpx.AsyncClient, eligibility: str
) -> None:
    current = await person(db_async, "dept_a", READ)
    candidate = await person(db_async, "dept_a", READ)
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    saved = await _put(async_client, admin, current)
    assert saved.status_code == 200, saved.text
    url = f"{API}/budget-deputy"
    body = {
        "user_id": str(candidate.id),
        "replaces": saved.json()["user_id"],
        "state_key": saved.json()["state_key"],
    }

    await db_async.commit()
    async with asyncio.TaskGroup() as tasks, db_async.begin():
        await db_async.execute(
            select(BudgetDeputy)
            .where(BudgetDeputy.organisation_id == "gaa")
            .with_for_update()
        )
        appointment = tasks.create_task(
            async_client.put(url, headers=auth(admin), json=body)
        )
        await wait_until_blocked()
        if eligibility == "employment":
            await db_async.execute(
                update(EmploymentRecord)
                .where(EmploymentRecord.user_id == candidate.id)
                .values(status=EmploymentStatus.TERMINATED)
            )
        else:
            await db_async.execute(
                delete(UserRoleAssignment).where(
                    UserRoleAssignment.user_id == candidate.id
                )
            )

    refused = appointment.result()
    assert refused.status_code == 422, refused.text
    latest = await async_client.get(url, headers=auth(admin))
    assert latest.json() == saved.json()
    assert await told(db_async, candidate, n.BUDGET_DEPUTY_NAMED) == []


async def test_a_request_with_no_deputy_who_can_sign_tells_the_people_who_name_one(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    keeper = await with_role(
        db_async,
        await person(db_async, "dept_hq"),
        "stores-budget-deputy-admin",
        scope=ALL,
    )
    scoped = await with_role(
        db_async,
        await person(db_async, "dept_hq"),
        "stores-budget-deputy-admin",
        department="dept_hq",
    )
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=n.BUDGET_NEEDS_DEPUTY,
            recipient_roles=["stores-budget-deputy-admin"],
            body_template="{{ reference }} waits. {{ requester_name }} {{ department }}",
        )
    )
    await db_async.commit()
    boss = await _boss(db_async)
    created = await asked(
        async_client, boss, submit=True, requested_amount_minor=777_66
    )
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == first.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()
    await _through_first_two(async_client, db_async, created["id"])

    notices = await told(db_async, keeper, n.BUDGET_NEEDS_DEPUTY)
    assert await told(db_async, scoped, n.BUDGET_NEEDS_DEPUTY) == []
    assert len(notices) == 1
    assert (notices[0].link_path or "").endswith("/budget/deputy")
    assert notices[0].body == f"{created['reference']} waits."
    assert events.get(n.BUDGET_NEEDS_DEPUTY).variables == ("reference",)
    text = f"{notices[0].title} {notices[0].body}"
    assert "BUD-" in text
    for secret in ("77766", "777", "Folding", boss.full_name):
        assert secret not in text


async def test_the_asker_naming_a_deputy_while_their_request_is_stuck_moves_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, first)
    admin = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, DEPUTY_ADMIN, scope=ALL
    )
    created = await asked(async_client, admin, submit=True)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == first.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()
    await _through_first_two(async_client, db_async, created["id"])
    assert (await read(async_client, admin, created["id"])).json()[
        "waiting_for_deputy"
    ] is True

    candidate = await person(db_async, "dept_a", READ)
    assert (await _put(async_client, admin, candidate)).status_code == 200
    # Nothing moved: the asker's choice does not count for the asker's request.
    assert (await read(async_client, candidate, created["id"])).status_code == 404
    assert (await read(async_client, admin, created["id"])).json()[
        "waiting_for_deputy"
    ] is True
    # Somebody else naming the same person takes it forward.
    other = await person(db_async, "dept_hq", READ, DEPUTY_ADMIN, scope=ALL)
    assert (await _put(async_client, other, candidate)).status_code == 200
    done = await act(async_client, candidate, created["id"], "approve")
    assert done.status_code == 200, done.text


# --- Who can be chosen ---------------------------------------------------------------


async def test_the_list_offers_only_people_who_can_be_named(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, READ, scope=ALL)
    deputy = await person(db_async, "dept_a", READ_AS_DEPUTY)
    left = await person(db_async, "dept_a", READ_AS_DEPUTY)
    lost = await person(db_async, "dept_a", READ_AS_DEPUTY)
    without = await person(db_async, "dept_a")
    elsewhere = await person(
        db_async, "dept_else", READ_AS_DEPUTY, organisation="other-airport"
    )
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == left.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.execute(
        delete(UserRoleAssignment).where(UserRoleAssignment.user_id == lost.id)
    )
    await db_async.commit()

    answer = await async_client.get(f"{API}/budget-deputy/people", headers=auth(admin))
    assert answer.status_code == 200, answer.text
    offered = {one["user_id"]: one for one in answer.json()}
    for nobody in (admin, left, lost, without, elsewhere):
        assert str(nobody.id) not in offered
    assert set(offered[str(deputy.id)]) == {"user_id", "name", "department_name"}
    assert offered[str(deputy.id)]["department_name"]
    # Whoever is offered can really be named.
    for user_id in offered:
        named = await put_deputy(async_client, admin, user_id)
        assert named.status_code == 200, named.text

    refused = await async_client.get(
        f"{API}/budget-deputy/people", headers=auth(deputy)
    )
    assert refused.status_code == 403


async def test_a_second_press_says_the_decision_is_recorded(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    sent = await asked(async_client, await requester(db_async), submit=True)
    signer = await manager(db_async)
    seen = {"step": "manager", "round": sent["round"]}
    url = f"{API}/budget-requests/{sent['id']}/approve"
    first = await async_client.post(url, headers=auth(signer), json=seen)
    assert first.status_code == 200, first.text
    again = await async_client.post(url, headers=auth(signer), json=seen)
    assert again.status_code == 409
    assert again.json()["detail"].startswith("This was saved already")
    late = await async_client.post(
        url, headers=auth(await manager(db_async)), json=seen
    )
    assert late.status_code == 409
    assert "moved on" in late.json()["detail"]


async def test_two_administrators_do_not_replace_each_others_deputy(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    one = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    two = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    first = await person(db_async, "dept_a", READ_AS_DEPUTY)
    second = await person(db_async, "dept_a", READ_AS_DEPUTY)
    url = f"{API}/budget-deputy"
    nobody = {"user_id": str(first.id), "replaces": None}
    saved = await async_client.put(url, headers=auth(one), json=nobody)
    assert saved.status_code == 200, saved.text
    again = await async_client.put(url, headers=auth(one), json=nobody)
    assert again.status_code == 409
    assert again.json()["detail"].startswith("This was saved already")
    late = await async_client.put(
        url, headers=auth(two), json={"user_id": str(second.id), "replaces": None}
    )
    assert late.status_code == 409
    assert "Somebody else named a deputy" in late.json()["detail"]
    now = (await async_client.get(url, headers=auth(two))).json()
    assert now["user_id"] == str(first.id)


async def test_only_one_administrator_can_reappoint_the_same_deputy_as_seen(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    one = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    two = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    deputy = await person(db_async, "dept_a", READ_AS_DEPUTY)
    initial = await put_deputy(async_client, one, deputy.id)
    assert initial.status_code == 200, initial.text
    shown = initial.json()
    url = f"{API}/budget-deputy"
    body = {
        "user_id": shown["user_id"],
        "replaces": shown["user_id"],
        "state_key": shown.get("state_key", "before"),
    }
    answers = await asyncio.gather(
        async_client.put(url, headers=auth(one), json=body),
        async_client.put(url, headers=auth(two), json=body),
    )
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    winner = next(answer.json() for answer in answers if answer.status_code == 200)
    latest = await async_client.get(url, headers=auth(one))
    assert latest.json() == winner
    assert len(await told(db_async, deputy, n.BUDGET_DEPUTY_NAMED)) == 2
