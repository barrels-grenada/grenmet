"""Budget requests: the repairs after the outside review.

Each case here failed before its repair. They are kept together so the reason for
each rule is easy to find.
"""

import httpx
import pytest
from sqlalchemy import delete, event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment
from src.exceptions import AppException
from src.main import app
from src.staff.models import EmploymentRecord, EmploymentStatus, Organisation
from src.stores import audit as stores_audit  # noqa: F401  (registers the models)
from src.stores import budget
from src.stores.models import BudgetRequestDecision
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
)
from tests.stores.budget_support import (
    ALL,
    API,
    BODY,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    RECEIVE,
    SELF,
    SUBMIT,
    WRITE,
    act,
    ask,
    asked,
    auth,
    change,
    director,
    general_manager,
    manager,
    name_deputy,
    new_try,
    person,
    read,
    requester,
    seen_draft,
    with_role,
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


# --- 1. A decision is taken on what the caller saw --------------------------------


async def test_a_decision_on_a_step_that_has_moved_on_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    first = await manager(db_async)
    both = await person(db_async, "dept_a", READ, MANAGER, DIRECTOR)
    created = await asked(async_client, user, submit=True)
    assert (await act(async_client, first, created["id"], "approve")).status_code == 200
    assert (await read(async_client, user, created["id"])).json()["status"] == (
        "waiting_director"
    )

    # The second person still looks at the manager step and holds the director step
    # too: the yes must not be signed at a step they did not see.
    for verb, extra in (
        ("approve", {}),
        ("reject", {"note": "No"}),
        ("return", {"note": "No"}),
    ):
        stale = await act(
            async_client, both, created["id"], verb, step="manager", round=1, **extra
        )
        assert stale.status_code == 409, (verb, stale.text)
        assert "moved on" in stale.json()["detail"]
    wrong_round = await act(
        async_client, both, created["id"], "approve", step="director", round=2
    )
    assert wrong_round.status_code == 409
    assert await _rows(db_async, created["id"]) == 1
    assert (await read(async_client, user, created["id"])).json()["status"] == (
        "waiting_director"
    )

    current = await act(
        async_client, both, created["id"], "approve", step="director", round=1
    )
    assert current.status_code == 200, current.text


async def test_a_decision_must_name_the_step_and_the_round(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    bare = await async_client.post(
        f"{API}/budget-requests/{created['id']}/approve",
        headers=auth(boss),
        json={},
    )
    assert bare.status_code == 422


# --- 2. The deputy sees only what waits for them, or what they decided --------------


async def test_the_deputy_sees_only_requests_waiting_for_them_or_decided_by_them(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    gm = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    withdrawn = await asked(async_client, gm, submit=True)
    assert (await act(async_client, gm, withdrawn["id"], "cancel")).status_code == 200
    waiting = await asked(async_client, gm, submit=True)
    signed = await asked(async_client, gm, submit=True)
    assert (await act(async_client, deputy, signed["id"], "approve")).status_code == 200

    # A cancelled request never reached a decision by this person: not theirs to see.
    assert (await read(async_client, deputy, withdrawn["id"])).status_code == 404
    assert (await read(async_client, deputy, waiting["id"])).status_code == 200
    assert (await read(async_client, deputy, signed["id"])).status_code == 200
    listed = await async_client.get(f"{API}/budget-requests", headers=auth(deputy))
    assert {row["id"] for row in listed.json()["data"]} == {
        waiting["id"],
        signed["id"],
    }
    assert listed.json()["count"] == 2


# --- 3. A draft from the old department ---------------------------------------------


async def test_a_draft_from_the_old_department_cannot_be_changed_or_sent(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    draft = await asked(async_client, user)
    await make_department(db_async, "dept_b")
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user.id)
        .values(department_id="dept_b")
    )
    await db_async.commit()

    changed = await change(
        async_client,
        user,
        draft["id"],
        {
            "budget_year": 2027,
            "item": "Chairs",
            "basis": "budgeted",
            "currency": "XCD",
            "budgeted_amount_minor": 100,
            "requested_amount_minor": 100,
        },
    )
    assert changed.status_code == 409
    assert "moved" in changed.json()["detail"]
    assert "cancel this draft" in changed.json()["detail"].lower()
    sent = await act(async_client, user, draft["id"], "submit")
    assert sent.status_code == 409
    assert "moved" in sent.json()["detail"]

    detail = (await read(async_client, user, draft["id"])).json()
    assert detail["status"] == "draft"
    assert detail["department_id"] == "dept_a"
    # 8. The screen is not offered what the service refuses.
    assert detail["can_edit"] is False
    assert detail["can_submit"] is False
    cancelled = await act(async_client, user, draft["id"], "cancel")
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"


# --- 4. The deputy is checked again at submit ---------------------------------------


async def _boss_and_deputy(
    db: AsyncSession, client: httpx.AsyncClient
) -> tuple[User, User]:
    deputy = await person(db, "dept_a", READ)
    await name_deputy(db, client, deputy)
    boss = await person(db, "dept_hq", READ, WRITE, GENERAL, scope=ALL)
    return boss, deputy


async def test_submit_checks_that_the_deputy_is_still_employed(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss, deputy = await _boss_and_deputy(db_async, async_client)
    draft = await asked(async_client, boss)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == deputy.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()

    refused = await act(async_client, boss, draft["id"], "submit")
    assert refused.status_code == 409
    assert "administrator" in refused.json()["detail"]
    assert (await read(async_client, boss, draft["id"])).json()["status"] == "draft"


async def test_submit_checks_that_the_deputy_still_holds_the_role(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    boss, deputy = await _boss_and_deputy(db_async, async_client)
    draft = await asked(async_client, boss)
    await db_async.execute(
        delete(UserRoleAssignment).where(UserRoleAssignment.user_id == deputy.id)
    )
    await db_async.commit()

    refused = await act(async_client, boss, draft["id"], "submit")
    assert refused.status_code == 409
    assert "stores-budget-deputy" in refused.json()["detail"]


# --- 5. The history follows the reading rule ----------------------------------------


async def test_the_history_is_not_read_without_the_read_key(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # Someone who may ask but has lost the read key cannot open the request, so they
    # cannot open its history either.
    user = await person(db_async, "dept_a", WRITE, SUBMIT, scope=SELF)
    draft = await async_client.post(
        f"{API}/budget-requests",
        headers=new_try(user),
        json={
            "budget_year": 2027,
            "item": "Chairs",
            "basis": "budgeted",
            "currency": "XCD",
            "budgeted_amount_minor": 100,
            "requested_amount_minor": 100,
        },
    )
    assert draft.status_code == 201, draft.text
    history = await async_client.get(
        f"/api/v1/audit/stores_budget_request/{draft.json()['id']}",
        headers=auth(user),
    )
    assert history.status_code == 403


async def test_the_deputy_reads_the_history_only_while_the_request_is_theirs(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    deputy = await person(db_async, "dept_a", READ)
    await name_deputy(db_async, async_client, deputy)
    gm = await person(
        db_async, "dept_hq", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    created = await asked(async_client, gm, submit=True)
    url = f"/api/v1/audit/stores_budget_request/{created['id']}"
    assert (await async_client.get(url, headers=auth(deputy))).status_code == 200
    assert (await act(async_client, gm, created["id"], "cancel")).status_code == 200
    assert (await async_client.get(url, headers=auth(deputy))).status_code == 403


# --- 6. Amounts, details, reasons and notes are masked for platform auditors --------


def test_amounts_details_reasons_and_notes_are_marked_sensitive() -> None:
    assert {
        "item",
        "details",
        "budget_line",
        "replaces_item",
        "substitute_reason",
        "budgeted_amount_minor",
        "requested_amount_minor",
        "receipt_note",
    } <= registry.sensitive_fields("stores_budget_request")
    assert {"note", "requested_amount_minor"} <= registry.sensitive_fields(
        "stores_budget_request_decision"
    )


# --- 7. The organisation is in the query that takes the lock ------------------------


async def test_the_query_that_takes_the_lock_names_the_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    from src.database import async_engine

    user = await requester(db_async)
    boss = await manager(db_async)
    created = await asked(async_client, user, submit=True)
    locking: list[str] = []

    def capture(*args: object) -> None:
        # before_cursor_execute(conn, cursor, statement, parameters, context, many)
        statement = str(args[2])
        if "FOR UPDATE" in statement and "stores.budget_request" in statement:
            locking.append(statement)

    event.listen(async_engine.sync_engine, "before_cursor_execute", capture)
    try:
        assert (
            await act(async_client, boss, created["id"], "approve")
        ).status_code == 200
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", capture)
    assert locking
    # The column is always selected, so only the text after WHERE proves the filter.
    for statement in locking:
        condition = statement.split("WHERE", 1)[1]
        assert "budget_request.organisation_id =" in condition, statement


# --- 11. Nobody left to sign: the way out is in the words ---------------------------


async def test_when_nobody_is_left_to_sign_the_text_says_what_to_do(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async)
    both = await person(db_async, "dept_a", READ, MANAGER, DIRECTOR)
    created = await asked(async_client, user, submit=True)
    assert (await act(async_client, both, created["id"], "approve")).status_code == 200
    stuck = await act(async_client, both, created["id"], "approve")
    assert stuck.status_code == 409
    assert "one more person" in stuck.json()["detail"]
    assert "role" in stuck.json()["detail"]


async def test_an_accounts_office_of_one_who_asks_is_told_the_way_out(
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
    refused = await act(async_client, office, created["id"], "receive")
    assert refused.status_code == 403
    assert "one more person" in refused.json()["detail"]


def test_the_routes_describe_the_way_out() -> None:
    paths = app.openapi()["paths"]
    for suffix in ("approve", "return", "receive"):
        operation = paths[f"/api/v1/stores/budget-requests/{{request_id}}/{suffix}"][
            "post"
        ]
        assert "one more person" in operation["description"], suffix


# --- 10. The 422 of the deputy route is what the contract says ----------------------


def test_the_deputy_route_declares_the_error_shape_it_answers() -> None:
    operation = app.openapi()["paths"]["/api/v1/stores/budget-deputy"]["put"]
    declared = operation["responses"]["422"]["content"]["application/json"]["schema"]
    text = str(declared)
    assert "ApiError" in text
    assert "HTTPValidationError" in text or "ValidationErrorResponse" in text


@pytest.mark.parametrize("name", ["approve", "reject", "return"])
def test_a_decision_body_requires_the_step_and_the_round(name: str) -> None:
    operation = app.openapi()["paths"][
        f"/api/v1/stores/budget-requests/{{request_id}}/{name}"
    ]["post"]
    ref = operation["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    schema = app.openapi()["components"]["schemas"][ref.rsplit("/", 1)[-1]]
    assert {"step", "round"} <= set(schema["required"])


# --- The deputy role opens no department ---------------------------------------------


async def test_the_deputy_role_does_not_open_the_own_department(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The seeded role with a department scope, in the department that asks."""
    deputy = await with_role(
        db_async,
        await person(db_async, "dept_a"),
        "stores-budget-deputy",
        department="dept_a",
    )
    await name_deputy(db_async, async_client, deputy)
    colleague = await requester(db_async, "dept_a")
    theirs = await asked(async_client, colleague, submit=True)
    boss = await person(
        db_async, "dept_a", READ, WRITE, GENERAL, MANAGER, DIRECTOR, scope=ALL
    )
    waiting = await asked(async_client, boss, submit=True)
    assert (await read(async_client, deputy, theirs["id"])).status_code == 404
    listed = await async_client.get(f"{API}/budget-requests", headers=auth(deputy))
    assert [row["id"] for row in listed.json()["data"]] == [waiting["id"]]
    assert (
        await act(async_client, deputy, waiting["id"], "approve")
    ).status_code == 200
    assert (await read(async_client, deputy, waiting["id"])).status_code == 200


async def test_text_the_database_cannot_keep_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await requester(db_async, "dept_a")
    refused = await ask(async_client, user, details="Bad\x00text")
    assert refused.status_code == 422


# --- After the airport review ---------------------------------------------------------


@pytest.mark.parametrize("scope", [ALL, SELF])
async def test_a_grant_of_another_organisation_opens_nothing_where_they_work(
    db_async: AsyncSession, async_client: httpx.AsyncClient, scope: RoleAssignmentScope
) -> None:
    """The keys come from one organisation, the employment from another."""
    db_async.add(Organisation(id="org_b", code="ORGB", name="Other employer"))
    await db_async.commit()
    await make_department(db_async, "dept_b", organisation_id="org_b")
    user = await person(db_async, "dept_b")
    role, _ = await make_role_with_permission(db_async, READ, WRITE, SUBMIT)
    await assign_role(db_async, user=user, role=role, scope=scope)
    assert (await ask(async_client, user)).status_code == 403
    listed = await async_client.get(f"{API}/budget-requests", headers=auth(user))
    assert listed.status_code == 403
    flags = (await async_client.get(f"{API}/access", headers=auth(user))).json()
    assert flags["can_write_budget_requests"] is False
    assert flags["can_read_budget_requests"] is False
    # The same keys given where they work open the same routes, but not for sending:
    # each action asks for its own key there.
    here, _ = await make_role_with_permission(db_async, READ, WRITE)
    await assign_role(
        db_async, user=user, role=here, scope=SELF, organisation_id="org_b"
    )
    draft = await asked(async_client, user)
    assert (draft["can_edit"], draft["can_submit"]) == (True, False)
    sent = await act(async_client, user, draft["id"], "submit", **seen_draft(draft))
    assert sent.status_code == 403


async def test_a_grant_for_another_department_does_not_ask_for_the_own_one(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    user = await person(db_async, "dept_a", READ, WRITE, held_for="dept_other")
    assert (await ask(async_client, user)).status_code == 403


async def test_an_old_submit_does_not_start_the_next_round(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The phone sends the submit again after the request came back for changes."""
    asker, boss = await requester(db_async), await manager(db_async)
    draft = await asked(async_client, asker)
    first = seen_draft(draft)
    sent = await act(async_client, asker, draft["id"], "submit", **first)
    assert sent.status_code == 200, sent.text
    back = await act(async_client, boss, draft["id"], "return", note="Which room?")
    assert back.status_code == 200, back.text
    repeated = await act(async_client, asker, draft["id"], "submit", **first)
    assert repeated.status_code == 409
    now = (await read(async_client, asker, draft["id"])).json()
    assert (now["status"], now["round"]) == ("draft", 2)
    # A change after the page was read: what is sent is not what was seen.
    before_change = seen_draft(now)
    changed = await change(
        async_client, asker, draft["id"], {**BODY, "requested_amount_minor": 1_00}
    )
    assert changed.json()["revision"] > now["revision"]
    stale = await act(async_client, asker, draft["id"], "submit", **before_change)
    assert stale.status_code == 409
    right = await act(
        async_client, asker, draft["id"], "submit", **seen_draft(changed.json())
    )
    assert right.status_code == 200, right.text
    assert right.json()["revision"] == changed.json()["revision"] + 1
    assert right.json()["round"] == 2


async def test_a_draft_cancel_cannot_cancel_after_submit(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    asker = await requester(db_async)
    await manager(db_async)
    draft = await asked(async_client, asker)
    old = seen_draft(draft)

    sent = await act(async_client, asker, draft["id"], "submit", **old)
    assert sent.status_code == 200, sent.text
    waiting = sent.json()
    assert waiting["status"] == "waiting_manager"

    stale = await act(async_client, asker, draft["id"], "cancel", **old)
    assert stale.status_code == 409, stale.text
    assert waiting["revision"] == draft["revision"] + 1
    assert waiting["round"] == draft["round"]

    current = await act(
        async_client, asker, draft["id"], "cancel", **seen_draft(waiting)
    )
    assert current.status_code == 200, current.text
    assert current.json()["status"] == "cancelled"


async def test_an_old_change_or_cancel_does_not_touch_the_newer_draft(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    asker, boss = await requester(db_async), await manager(db_async)
    draft = await asked(async_client, asker)
    old = seen_draft(draft)
    first = {**BODY, **old, "item": "Chairs"}
    newer = await change(async_client, asker, draft["id"], first)
    assert newer.status_code == 200, newer.text

    # The same change sent again, and a cancel of what is no longer there.
    assert (await change(async_client, asker, draft["id"], first)).status_code == 409
    stale = await act(async_client, asker, draft["id"], "cancel", **old)
    assert stale.status_code == 409

    # A cancel from before the request came back does not end the next round.
    sent = await act(async_client, asker, draft["id"], "submit")
    waiting = seen_draft(sent.json())
    back = await act(async_client, boss, draft["id"], "return", note="Which room?")
    assert back.status_code == 200, back.text
    stale = await act(async_client, asker, draft["id"], "cancel", **waiting)
    assert stale.status_code == 409
    now = (await read(async_client, asker, draft["id"])).json()
    assert (now["status"], now["round"], now["item"]) == ("draft", 2, "Chairs")
    right = await act(async_client, asker, draft["id"], "cancel", **seen_draft(now))
    assert right.json()["status"] == "cancelled"


async def test_a_request_changed_after_a_signature_is_signed_again(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """A signature counts for the content it was given for, and for no other."""
    asker = await requester(db_async)
    boss, head = await manager(db_async), await director(db_async)
    sent = await asked(async_client, asker, submit=True, currency="USD")
    request_id = sent["id"]
    signed = await act(async_client, boss, request_id, "approve")
    assert signed.json()["status"] == "waiting_director"
    back = await act(async_client, head, request_id, "return", note="Ask for less")
    draft = back.json()

    # The body names no currency: the draft keeps its own and still counts as changed.
    body = {key: value for key, value in BODY.items() if key != "currency"}
    changed = await change(
        async_client, asker, request_id, {**body, "requested_amount_minor": 1_00}
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["currency"] == "USD"
    assert changed.json()["revision"] == draft["revision"] + 1

    again = await act(async_client, asker, request_id, "submit")
    assert (again.json()["status"], again.json()["round"]) == ("waiting_manager", 2)
    # The director cannot sign on the strength of the manager's earlier signature,
    # and a decision on the earlier round is refused.
    for signer, seen in (
        (head, {"step": "director", "round": 2}),
        (boss, {"step": "manager", "round": 1}),
    ):
        refused = await act(async_client, signer, request_id, "approve", **seen)
        assert refused.status_code == 409, refused.text
    now = await act(async_client, boss, request_id, "approve")
    assert (now.status_code, now.json()["status"]) == (200, "waiting_director")


async def test_a_submit_must_name_the_revision_and_the_round(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    asker = await requester(db_async)
    draft = await asked(async_client, asker)
    silent = await async_client.post(
        f"{API}/budget-requests/{draft['id']}/submit", headers=auth(asker), json={}
    )
    assert silent.status_code == 422


@pytest.mark.parametrize("verb", ["return", "approve"])
async def test_a_failing_answer_leaves_nothing_saved(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    verb: str,
) -> None:
    """The caller is told it failed, so it has to have failed."""
    asker, boss = await requester(db_async), await manager(db_async)
    sent = await asked(async_client, asker, submit=True)
    request_id, before = sent["id"], await _rows(db_async, sent["id"])

    async def broken(*_args: object, **_kwargs: object) -> None:
        raise AppException("The answer could not be made", 503)

    with monkeypatch.context() as patched:
        patched.setattr(budget, "to_public", broken)
        failed = await act(
            async_client, boss, request_id, verb, step="manager", round=1, note="Why?"
        )
    assert failed.status_code == 503
    await db_async.rollback()
    await db_async.refresh(asker)
    assert await _rows(db_async, request_id) == before
    now = (await read(async_client, asker, request_id)).json()
    assert (now["status"], now["round"]) == ("waiting_manager", 1)
