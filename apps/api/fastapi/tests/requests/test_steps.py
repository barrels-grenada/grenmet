"""``steps`` and the routes agree: what is offered works, what is not is refused."""

from typing import Any

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.requests.models import SenderRequest
from src.requests.steps import FoundItemStep, RequestStep
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.requests.support import API, Desk, open_desk

ANSWER = {"answer": "Because of the example rule."}
BODIES: dict[RequestStep, dict[str, Any] | None] = {
    RequestStep.START: None,
    RequestStep.WAIT: ANSWER,
    RequestStep.ASSIGN: {"team": "Terminal desk"},
    RequestStep.NOTE: {"text": "Ask the night team"},
    RequestStep.COMPLETE: ANSWER,
    RequestStep.DECLINE: ANSWER,
    RequestStep.APPROVE: ANSWER,
    RequestStep.REJECT: ANSWER,
    RequestStep.REOPEN: {"reason": "The sender wrote again"},
    RequestStep.MATCH: None,
}
#: How each state is reached, and with which kind.
WAYS: dict[str, tuple[str, tuple[RequestStep, ...]]] = {
    "new": ("feedback", ()),
    "in progress": ("feedback", (RequestStep.START,)),
    "waiting": ("feedback", (RequestStep.WAIT,)),
    "done": ("feedback", (RequestStep.COMPLETE,)),
    "new, to approve": ("filming", ()),
    "footage, to approve": ("footage", ()),
    "refused": ("filming", (RequestStep.REJECT,)),
    "lost, new": ("lost_property", ()),
    "lost, closed": ("lost_property", (RequestStep.DECLINE,)),
}


async def _take(
    desk: Desk, headers: dict[str, str], request_id: str, step: RequestStep
) -> int:
    base = f"{API}/org/requests/{request_id}"
    body = BODIES[step]
    if step is RequestStep.MATCH:
        item_id = await desk.item_id()
        matched = await desk.post(
            f"/found-items/{item_id}/match", headers, {"request_id": request_id}
        )
        return matched.status_code
    if step is RequestStep.ASSIGN:
        return (
            await desk.client.put(f"{base}/assignment", headers=headers, json=body)
        ).status_code
    path = "notes" if step is RequestStep.NOTE else step.value
    return (
        await desk.client.post(f"{base}/{path}", headers=headers, json=body)
    ).status_code


async def _offered(
    desk: Desk, headers: dict[str, str], request_id: str
) -> set[RequestStep]:
    read = await desk.client.get(f"{API}/org/requests/{request_id}", headers=headers)
    assert read.status_code == 200, read.text
    return {RequestStep(step) for step in read.json()["steps"]}


async def _check_every_step(
    desk: Desk,
    headers: dict[str, str],
    kind: str,
    way: tuple[RequestStep, ...] = (),
    *,
    removed: bool = False,
    **sent: Any,
) -> set[RequestStep]:
    offered: set[RequestStep] = set()
    for step in RequestStep:
        request_id = await desk.request_id(kind, reader=headers, **sent)
        for earlier in way:
            assert await _take(desk, desk.owner_headers, request_id, earlier) == 200
        if removed:
            await desk.db.execute(
                update(SenderRequest)
                .where(SenderRequest.id == request_id)
                .values(
                    name=None,
                    email=None,
                    phone=None,
                    details=None,
                    contact_removed_at=utc_now(),
                )
            )
            await desk.db.commit()
        offered = await _offered(desk, headers, request_id)
        status = await _take(desk, headers, request_id, step)
        wanted = {200, 201} if step in offered else {403, 409}
        assert status in wanted, (step, status, offered)
        if kind == "footage" and step is RequestStep.WAIT:
            assert step not in offered
            assert status == 409  # The reader holds the ordinary progress key.
    return offered


@pytest.mark.parametrize("state", WAYS)
@pytest.mark.parametrize("removed", [False, True])
async def test_a_reader_is_offered_exactly_what_works(
    async_client: httpx.AsyncClient, db_async: AsyncSession, state: str, removed: bool
) -> None:
    desk = await open_desk(db_async, async_client)
    kind, way = WAYS[state]
    headers = desk.owner_headers
    if kind == "footage":
        headers = await desk.member(
            "requests-footage",
            "requests-officer",
            "requests-approver",
            "requests-manager",
        )
    await _check_every_step(desk, headers, kind, way, removed=removed)


async def test_a_role_is_offered_its_own_steps_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    approver = await desk.member("requests-approver")
    offered = await _check_every_step(desk, approver, "filming")
    assert offered == {RequestStep.NOTE, RequestStep.APPROVE, RequestStep.REJECT}


async def test_nobody_is_offered_the_decision_on_their_own_request(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    offered = await _check_every_step(
        desk, desk.owner_headers, "filming", email=desk.owner.email
    )
    assert not offered & {RequestStep.APPROVE, RequestStep.REJECT}


async def test_staff_are_named_and_never_by_their_address(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    named, unnamed = await make_user(db_async), await make_user(db_async)
    named.first_name, named.last_name = "Ada", "Example"
    unnamed.first_name, unnamed.last_name = unnamed.email.split("@")[0], ""
    for person in (named, unnamed):
        await desk.join(person, "requests-officer")
    request_id = await desk.request_id()
    url = f"{API}/org/requests"
    for person, name in ((named, "Ada Example"), (unnamed, None)):
        headers = headers_for(person, desk.org_id)
        given = await async_client.put(
            f"{url}/{request_id}/assignment",
            headers=headers,
            json={"assignee_user_id": str(person.id)},
        )
        assert given.json()["assignee_name"] == name
        assert given.json()["history"][-1]["actor_name"] == name
        listed = await async_client.get(url, headers=headers)
        assert [row["assignee_name"] for row in listed.json()["data"]] == [name]
    assert given.json()["history"][0]["actor_name"] is None


async def _take_on_item(
    desk: Desk, headers: dict[str, str], item_id: str, step: FoundItemStep
) -> int:
    path = f"/found-items/{item_id}"
    if step is FoundItemStep.EDIT:
        edited = await desk.client.patch(
            f"{API}/org{path}", headers=headers, json={"storage_place": "Safe"}
        )
        return edited.status_code
    bodies: dict[FoundItemStep, dict[str, Any] | None] = {
        FoundItemStep.MATCH: {"request_id": await desk.request_id()},
        FoundItemStep.HAND_OVER: {
            "handed_over_to": "Jane Reader",
            "identity_checked": True,
        },
        FoundItemStep.DISPOSE: {"note": "Given to charity"},
    }
    name = step.value.replace("_", "-")
    return (await desk.post(f"{path}/{name}", headers, bodies.get(step))).status_code


@pytest.mark.parametrize(
    "way", [None, FoundItemStep.MATCH, FoundItemStep.HAND_OVER, FoundItemStep.DISPOSE]
)
@pytest.mark.parametrize("role", ["requests-officer", "requests-manager", "owner"])
async def test_a_found_item_offers_exactly_what_works(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    way: FoundItemStep | None,
    role: str,
) -> None:
    desk = await open_desk(db_async, async_client)
    owner = desk.owner_headers
    headers = owner if role == "owner" else await desk.member(role)
    for step in FoundItemStep:
        item_id = await desk.item_id()
        if way:
            assert await _take_on_item(desk, owner, item_id, way) == 200
        listed = await async_client.get(f"{API}/org/found-items", headers=headers)
        assert listed.json()["can_add"] is (role != "requests-manager")
        offered = next(
            row["steps"] for row in listed.json()["data"] if row["id"] == item_id
        )
        status = await _take_on_item(desk, headers, item_id, step)
        wanted = {200} if step.value in offered else {403, 409}
        assert status in wanted, (step, status, offered)
