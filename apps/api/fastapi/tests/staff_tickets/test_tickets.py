"""Tickets: who sees what, the steps, and what a repeated or late form does."""

import uuid
from collections.abc import AsyncIterator
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment
from src.feature_flags import service as flags
from src.staff.models import EmploymentRecord, EmploymentStatus, Organisation
from src.staff_tickets import access, service
from src.staff_tickets.models import Ticket, TicketEvent
from src.utils.datetime import utc_now
from tests.factories import make_role_with_permission, make_user
from tests.staff_tickets.support import (
    API,
    DUTY,
    IT,
    auth,
    form,
    message,
    reported,
    staff,
    step,
)


async def test_a_ticket_goes_from_received_to_done(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    assert ticket["state"] == "received"
    assert ticket["is_mine"] is True
    assert ticket["reference"].startswith("T-")
    assert ticket["can"] == {
        "assign": False,
        "pass_on": False,
        "finish": False,
        "withdraw": True,
        "reopen": False,
        "write": True,
    }

    taken = await step(
        async_client, technician, ticket, "assign", person_id=str(technician.id)
    )
    assert taken.status_code == 200, taken.text
    assert taken.json()["state"] == "in_progress"
    assert taken.json()["assignee"]["id"] == str(technician.id)

    done = await step(
        async_client, technician, taken.json(), "finish", text="New toner."
    )
    assert done.json()["state"] == "done"
    seen = (
        await async_client.get(f"{API}/{ticket['id']}", headers=auth(reporter))
    ).json()
    assert [event["action"] for event in seen["events"]] == [
        "reported",
        "assigned",
        "finished",
    ]
    assert seen["events"][-1]["text"] == "New toner."
    assert seen["can"]["reopen"] is True
    assert seen["can"]["write"] is False


async def test_people_see_only_their_own_and_a_team_only_its_kind(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, duty = await staff(db_async, IT), await staff(db_async, DUTY)
    reporter, colleague = await staff(db_async), await staff(db_async)
    ticket = await reported(async_client, reporter)

    for stranger in (colleague, duty):
        assert (
            await async_client.get(f"{API}/{ticket['id']}", headers=auth(stranger))
        ).status_code == 404
        for name, body in (
            ("assign", {"person_id": str(stranger.id)}),
            ("pass-on", {"kind": "other"}),
            ("finish", {"text": "done"}),
            ("reopen", {"text": "still"}),
            ("withdraw", {}),
        ):
            refused = await step(async_client, stranger, ticket, name, **body)
            assert refused.status_code == 404, name
        said = await async_client.post(
            f"{API}/{ticket['id']}/messages",
            headers=auth(stranger),
            json=message("hello"),
        )
        assert said.status_code == 404
        mine = await async_client.get(f"{API}/me", headers=auth(stranger))
        assert mine.json()["count"] == 0
        for path in ("team/computers", "team/computers/people"):
            assert (
                await async_client.get(f"{API}/{path}", headers=auth(stranger))
            ).status_code == 403

    listed = await async_client.get(f"{API}/team/computers", headers=auth(technician))
    assert ticket["id"] in {row["id"] for row in listed.json()["data"]}
    mine = await async_client.get(f"{API}/me", headers=auth(reporter))
    assert [row["id"] for row in mine.json()["data"]] == [ticket["id"]]


async def test_the_reporter_cannot_take_the_steps_of_the_team(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    for name, body in (
        ("assign", {"person_id": str(reporter.id)}),
        ("pass-on", {"kind": "other"}),
        ("finish", {"text": "done"}),
    ):
        refused = await step(async_client, reporter, ticket, name, **body)
        assert refused.status_code == 403, name
    assert (await step(async_client, technician, ticket, "withdraw")).status_code == 403


@pytest.mark.parametrize(
    "scope", [RoleAssignmentScope.DEPARTMENT, RoleAssignmentScope.SELF]
)
async def test_a_role_for_a_department_or_oneself_opens_no_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession, scope: RoleAssignmentScope
) -> None:
    person = await staff(db_async, IT, scope=scope)
    options = await async_client.get(f"{API}/options", headers=auth(person))
    assert options.json()["teams"] == []
    assert (
        await async_client.get(f"{API}/team/computers", headers=auth(person))
    ).status_code == 403


async def test_another_organisation_sees_and_receives_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    if await db_async.get(Organisation, "elsewhere") is None:
        db_async.add(Organisation(id="elsewhere", code="ELSEWHERE", name="Elsewhere"))
        await db_async.commit()
    await staff(db_async, IT)
    ticket = await reported(async_client, await staff(db_async))
    other = await staff(
        db_async, IT, department="elsewhere_it", organisation="elsewhere"
    )
    assert (
        await async_client.get(f"{API}/{ticket['id']}", headers=auth(other))
    ).status_code == 404
    listed = await async_client.get(f"{API}/team/computers", headers=auth(other))
    assert listed.json()["data"] == []
    given = await step(
        async_client,
        await staff(db_async, IT),
        ticket,
        "assign",
        person_id=str(other.id),
    )
    assert given.status_code == 409


async def test_needs_a_sign_in_a_job_and_the_switch(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert (await async_client.get(f"{API}/options")).status_code == 401
    unemployed = await make_user(db_async)
    refused = await async_client.get(f"{API}/options", headers=auth(unemployed))
    assert refused.status_code == 403

    left = await staff(db_async, IT)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == left.id)
        .values(status=EmploymentStatus.TERMINATED)
    )
    await db_async.commit()
    assert (
        await async_client.get(f"{API}/options", headers=auth(left))
    ).status_code == 403

    async def off(*_args: object, **_kwargs: object) -> bool:
        return False

    monkeypatch.setattr(flags, "is_enabled", off)
    person = await staff(db_async)
    assert (
        await async_client.get(f"{API}/options", headers=auth(person))
    ).status_code == 404
    assert (
        await async_client.post(API, headers=auth(person), json=form())
    ).status_code == 404
    assert (await async_client.get(f"{API}/options")).status_code == 401


async def test_the_same_form_again_is_the_same_ticket(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await staff(db_async, IT)
    reporter = await staff(db_async)
    body = form()
    first = await async_client.post(API, headers=auth(reporter), json=body)
    again = await async_client.post(API, headers=auth(reporter), json=body)
    assert again.status_code == 201
    assert again.json()["id"] == first.json()["id"]
    changed = await async_client.post(
        API, headers=auth(reporter), json={**body, "what": "Something new"}
    )
    assert changed.status_code == 409
    count = await db_async.scalar(
        select(func.count())
        .select_from(Ticket)
        .where(Ticket.reporter_user_id == reporter.id)
    )
    assert count == 1


async def test_a_message_sent_twice_is_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await staff(db_async, IT)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    url, body = (
        f"{API}/{ticket['id']}/messages",
        message("It is urgent"),
    )
    for _ in range(2):
        said = await async_client.post(url, headers=auth(reporter), json=body)
        assert said.status_code == 201
    assert [e["action"] for e in said.json()["events"]] == ["reported", "message"]
    # A message is no step: a colleague's open page stays good.
    assert said.json()["version"] == ticket["version"]


async def test_a_message_from_an_old_page_reaches_no_other_team(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, _ = await staff(db_async, IT), await staff(db_async, DUTY)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    url = f"{API}/{ticket['id']}/messages"
    before = message("For IT")
    assert (
        await async_client.post(url, headers=auth(reporter), json=before)
    ).status_code == 201
    await step(async_client, technician, ticket, "pass-on", kind="other")
    # Sent again after a lost answer: it went in, so that is what it says.
    again = await async_client.post(url, headers=auth(reporter), json=before)
    assert again.status_code == 201
    late = await async_client.post(url, headers=auth(reporter), json=message("Late"))
    assert late.status_code == 409
    new = message("For the duty manager", kind="other")
    said = await async_client.post(url, headers=auth(reporter), json=new)
    assert [e["text"] for e in said.json()["events"] if e["action"] == "message"] == [
        "For IT",
        "For the duty manager",
    ]


@pytest.mark.parametrize(
    ("name", "body"),
    [
        ("finish", {"text": "Done\x00"}),
        ("reopen", {"text": "Still\x00 dead"}),
        ("pass-on", {"kind": "other", "text": "A\x00 socket"}),
        ("messages", message("Hel\x00lo")),
    ],
)
async def test_text_that_cannot_be_stored_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    body: dict[str, str],
) -> None:
    technician = await staff(db_async, IT)
    ticket = await reported(async_client, await staff(db_async))
    refused = await step(async_client, technician, ticket, name, **body)
    assert refused.status_code == 422, refused.text


async def test_a_ticket_is_read_under_a_lock(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """A step waits for the reader, so the history belongs to the checked team."""
    await staff(db_async, IT)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    sent: list[str] = []

    def note(_c: object, _k: object, statement: str, *_rest: object) -> None:
        sent.append(statement)

    engine = db_async.get_bind()
    event.listen(engine, "before_cursor_execute", note)
    try:
        url = f"{API}/{ticket['id']}"
        assert (await async_client.get(url, headers=auth(reporter))).is_success
    finally:
        event.remove(engine, "before_cursor_execute", note)
    assert [s for s in sent if "FOR SHARE" in s and "staff_tickets.ticket" in s]


async def test_an_old_page_cannot_undo_a_newer_step(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    one, two = await staff(db_async, IT), await staff(db_async, IT)
    ticket = await reported(async_client, await staff(db_async))
    assert (
        await step(async_client, one, ticket, "assign", person_id=str(one.id))
    ).status_code == 200
    late = await step(async_client, two, ticket, "assign", person_id=str(two.id))
    assert late.status_code == 409
    stored = await db_async.scalar(
        select(Ticket.assignee_user_id).where(Ticket.id == uuid.UUID(ticket["id"]))
    )
    assert stored == one.id


async def test_passing_on_moves_it_out_of_sight(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, duty = await staff(db_async, IT), await staff(db_async, DUTY)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    same = await step(async_client, technician, ticket, "pass-on", kind="computers")
    assert same.status_code == 409
    passed = await step(
        async_client, technician, ticket, "pass-on", kind="other", text="A socket"
    )
    assert passed.status_code == 200
    assert passed.json() is None
    assert (
        await async_client.get(f"{API}/{ticket['id']}", headers=auth(technician))
    ).status_code == 404
    seen = (await async_client.get(f"{API}/{ticket['id']}", headers=auth(duty))).json()
    assert (seen["kind"], seen["state"], seen["assignee"]) == (
        "other",
        "received",
        None,
    )
    assert seen["events"][-1]["text"] == "A socket"


async def test_still_broken_opens_it_again_for_a_month(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    done = (
        await step(async_client, technician, ticket, "finish", text="Restarted it")
    ).json()
    again = await step(async_client, reporter, done, "reopen", text="Dead again")
    assert again.status_code == 200
    assert (again.json()["state"], again.json()["assignee"]) == ("received", None)

    done = (
        await step(async_client, technician, again.json(), "finish", text="Replaced")
    ).json()
    await db_async.execute(
        update(Ticket)
        .where(Ticket.id == uuid.UUID(ticket["id"]))
        .values(closed_at=utc_now() - timedelta(days=31))
    )
    await db_async.commit()
    late = await step(async_client, reporter, done, "reopen", text="Dead again")
    assert late.status_code == 409
    seen = await async_client.get(f"{API}/{ticket['id']}", headers=auth(reporter))
    assert seen.json()["can"]["reopen"] is False


async def test_a_withdrawn_ticket_is_closed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await staff(db_async, IT)
    reporter = await staff(db_async)
    ticket = await reported(async_client, reporter)
    gone = (await step(async_client, reporter, ticket, "withdraw")).json()
    assert gone["state"] == "withdrawn"
    assert not any(gone["can"].values())
    assert (
        await step(async_client, reporter, gone, "reopen", text="again")
    ).status_code == 409
    closed = await async_client.get(
        f"{API}/me", headers=auth(reporter), params={"closed": True}
    )
    assert [row["id"] for row in closed.json()["data"]] == [ticket["id"]]


async def test_nobody_in_the_team_refuses_instead_of_losing_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def nobody(*_args: object) -> set[uuid.UUID]:
        return set()

    monkeypatch.setattr(access, "team_of", nobody)
    reporter = await staff(db_async)
    options = await async_client.get(f"{API}/options", headers=auth(reporter))
    assert options.json()["kinds"] == [
        {"kind": "computers", "open": False},
        {"kind": "other", "open": False},
    ]
    refused = await async_client.post(API, headers=auth(reporter), json=form())
    assert refused.status_code == 409


async def test_a_ticket_opens_again_only_when_somebody_reads_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    done = (
        await step(async_client, technician, ticket, "finish", text="Restarted it")
    ).json()
    assert done["can"]["reopen"] is True

    async def nobody(*_args: object) -> set[uuid.UUID]:
        return set()

    monkeypatch.setattr(access, "team_of", nobody)
    url = f"{API}/{ticket['id']}"
    seen = (await async_client.get(url, headers=auth(reporter))).json()
    assert seen["can"]["reopen"] is False
    refused = await step(async_client, reporter, done, "reopen", text="Dead again")
    assert refused.status_code == 409
    seen = (await async_client.get(url, headers=auth(reporter))).json()
    assert seen["state"] == done["state"]


async def test_the_counts_of_a_team(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician = await staff(db_async, IT)

    async def waiting() -> dict[str, int]:
        answer = await async_client.get(f"{API}/options", headers=auth(technician))
        (team,) = answer.json()["teams"]
        return {"received": team["received"], "in_progress": team["in_progress"]}

    before = await waiting()
    ticket = await reported(async_client, await staff(db_async))
    await reported(async_client, await staff(db_async))
    await step(async_client, technician, ticket, "assign", person_id=str(technician.id))
    assert await waiting() == {
        "received": before["received"] + 1,
        "in_progress": before["in_progress"] + 1,
    }


@pytest.mark.parametrize(
    "change",
    [
        {"what": "  "},
        {"what": "x" * 2001},
        {"place": ""},
        {"place": "x" * 201},
        {"kind": "cleaning"},
        {"once": "no"},
        {"what": "The printer\x00 is dead"},
        {"place": "Counter\x00 4"},
    ],
)
async def test_a_wrong_form_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, change: dict[str, str]
) -> None:
    await staff(db_async, IT)
    answer = await async_client.post(
        API, headers=auth(await staff(db_async)), json=form(**change)
    )
    assert answer.status_code == 422


async def test_old_closed_tickets_go_with_their_history(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    old, fresh, still_open = [await reported(async_client, reporter) for _ in range(3)]
    for ticket in (old, fresh):
        await step(async_client, technician, ticket, "finish", text="Done")
    old_id = uuid.UUID(old["id"])
    await db_async.execute(
        update(Ticket)
        .where(Ticket.id == old_id)
        .values(closed_at=utc_now() - timedelta(days=731))
    )
    await db_async.commit()

    from contextlib import asynccontextmanager

    from src.staff_tickets.jobs import remove_old_staff_tickets

    @asynccontextmanager
    async def this_session() -> AsyncIterator[AsyncSession]:
        yield db_async

    monkeypatch.setattr("src.database.async_session_factory", this_session)
    assert await remove_old_staff_tickets({}) == 1
    left = await db_async.scalars(
        select(Ticket.id).where(Ticket.reporter_user_id == reporter.id)
    )
    assert set(left.all()) == {uuid.UUID(fresh["id"]), uuid.UUID(still_open["id"])}
    events = await db_async.scalar(
        select(func.count())
        .select_from(TicketEvent)
        .where(TicketEvent.ticket_id == old_id)
    )
    assert events == 0


async def test_too_many_in_an_hour(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    sent = form()
    first = await async_client.post(API, headers=auth(reporter), json=sent)
    ticket = first.json()

    async def no_more(*_args: object) -> bool:
        return False

    monkeypatch.setattr(service, "hit_within", no_more)
    new = await async_client.post(API, headers=auth(reporter), json=form())
    assert new.status_code == 429
    # The same form again is no new ticket, so it still answers the first one.
    again = await async_client.post(API, headers=auth(reporter), json=sent)
    assert (again.status_code, again.json()["id"]) == (201, ticket["id"])
    for name, body in (
        ("assign", {"person_id": str(technician.id)}),
        ("pass-on", {"kind": "other"}),
        ("finish", {"text": "Done"}),
    ):
        # Somebody has to be there for the other kind.
        await staff(db_async, DUTY)
        refused = await step(async_client, technician, ticket, name, **body)
        assert refused.status_code == 429, name


@pytest.mark.parametrize("ends", ["role", "job"])
async def test_what_ends_during_the_wait_for_the_lock_counts(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    ends: str,
) -> None:
    technician = await staff(db_async, IT)
    ticket = await reported(async_client, await staff(db_async))
    known = access.context_for

    async def then_it_ends(session: AsyncSession, user: User) -> access.Context:
        ctx = await known(session, user)
        if ends == "role":
            await session.execute(
                update(UserRoleAssignment)
                .where(UserRoleAssignment.user_id == user.id)
                .values(effective_to=utc_now() - timedelta(minutes=1))
            )
        else:
            await session.execute(
                update(EmploymentRecord)
                .where(EmploymentRecord.user_id == user.id)
                .values(status=EmploymentStatus.INACTIVE)
            )
        return ctx

    monkeypatch.setattr(access, "context_for", then_it_ends)
    refused = await step(async_client, technician, ticket, "finish", text="Done")
    assert refused.status_code == 403
    stored = await db_async.scalar(
        select(Ticket.state).where(Ticket.id == uuid.UUID(ticket["id"]))
    )
    assert stored == "received"


async def test_a_role_given_in_the_organisation_only_does_every_step(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    technician = await staff(db_async)
    role, _ = await make_role_with_permission(db_async, IT)
    # As the console's organisation screen gives it: no link in the older table.
    db_async.add(
        UserRoleAssignment(
            organisation_id="gaa",
            user_id=technician.id,
            role_id=role.id,
            scope=RoleAssignmentScope.ALL,
        )
    )
    await db_async.commit()
    ticket = await reported(async_client, await staff(db_async))
    for name, body in (
        ("assign", {"person_id": str(technician.id)}),
        ("finish", {"text": "New cable"}),
    ):
        done = await step(async_client, technician, ticket, name, **body)
        assert done.status_code == 200, done.text
        ticket = done.json()


async def test_a_refused_step_does_not_count(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    counted: list[str] = []

    async def count(_limit: str, scope: str, _key: str) -> bool:
        counted.append(scope)
        return True

    monkeypatch.setattr(service, "hit_within", count)
    mine = {"person_id": str(technician.id)}
    for person, name, body, status in (
        (reporter, "finish", {"text": "Done"}, 403),
        (technician, "reopen", {"text": "Again"}, 409),
        (technician, "assign", {"person_id": str(reporter.id)}, 409),
    ):
        refused = await step(async_client, person, ticket, name, **body)
        assert refused.status_code == status
    assert counted == []
    taken = (await step(async_client, technician, ticket, "assign", **mine)).json()
    # Already theirs: nothing changes.
    await step(async_client, technician, taken, "assign", **mine)
    assert counted == ["staff-ticket-steps"]


async def test_a_write_does_not_wait_long_for_another_one(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    technician, reporter = await staff(db_async, IT), await staff(db_async)
    ticket = await reported(async_client, reporter)
    monkeypatch.setattr(service, "PATIENCE", "100ms")
    key = func.hashtextextended(f"staff-ticket-report:{reporter.id}", 0)
    await db_async.execute(select(func.pg_advisory_xact_lock(key)))
    await db_async.execute(
        select(Ticket.id).where(Ticket.id == uuid.UUID(ticket["id"])).with_for_update()
    )
    again = await async_client.post(API, headers=auth(reporter), json=form())
    assert again.status_code == 409
    assert again.json()["detail"].startswith("This form is still being saved")
    late = await step(async_client, technician, ticket, "finish", text="Done")
    assert late.status_code == 409
    assert late.json()["detail"].startswith("The ticket is being changed")
    await db_async.commit()
    done = await step(async_client, technician, ticket, "finish", text="Done")
    assert done.status_code == 200
