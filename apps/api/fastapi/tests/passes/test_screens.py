"""What the pages need beside the passes: rights, colleagues, conditions, cards to collect."""

import asyncio
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.passes.models import AccessPass, PassStatus
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for

from .test_passes import API, CONDITIONS, FORM, World, _issue, _world

pytestmark = pytest.mark.asyncio


async def _get(w: World, by: User, path: str, code: int = 200) -> object:
    answer = await w.client.get(API + path, headers=headers_for(by, w.org))
    assert answer.status_code == code, answer.text
    return answer.json()


async def test_rights_and_the_account_fill_the_form(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    w.applicant.first_name, w.applicant.last_name = "Ada", "Example"
    w.applicant.contact_phone = "+14735550100"
    await db_async.commit()
    assert await _get(w, w.applicant, "/me") == {
        "user_id": str(w.applicant.id),
        "can": [
            "passes.applications.export",
            "passes.applications.resubmit",
            "passes.applications.submit",
            "passes.levels.read",
        ],
        "name": "Ada Example",
        "phone": "+14735550100",
    }
    outsider = await make_user(db_async)
    await _get(w, outsider, "/me", 404)
    assert (await async_client.get(API + "/me")).status_code == 401


async def test_colleagues_only_for_the_desk(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    page = await _get(w, w.desk, "/colleagues")
    assert isinstance(page, dict)
    assert {row["user_id"] for row in page["data"]} == {
        str(user.id) for user in (w.applicant, w.desk, w.manager)
    }
    assert all(row.keys() == {"user_id", "name"} for row in page["data"])
    for by in (w.applicant, w.manager):
        await _get(w, by, "/colleagues", 403)


async def test_agreement_is_to_the_text_in_force(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    first = await _get(w, w.applicant, "/conditions")
    assert isinstance(first, dict)
    assert first["current"]["version"] == "1"
    assert first["current"]["text"] == CONDITIONS["text"]
    new = {"text": "New text", "replaces": "1"}
    await w.post(w.applicant, "/conditions", new, 403)
    await w.post(w.manager, "/conditions", {"text": "Not read"}, 409)
    assert (await w.post(w.manager, "/conditions", new, 201))["version"] == "2"
    await w.post(w.applicant, "/applications", FORM, 409)
    await w.submit(conditions_version="2")


async def test_two_new_texts_at_once_make_one_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    answers = await asyncio.gather(
        *(
            async_client.post(
                API + "/conditions",
                headers=headers_for(w.manager, w.org),
                json={"text": text, "replaces": "1"},
            )
            for text in ("One", "Two")
        )
    )
    assert sorted(a.status_code for a in answers) == [201, 409]


async def test_nobody_applies_before_the_conditions_are_published(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async, published=False)
    assert await _get(w, w.applicant, "/conditions") == {"current": None}
    await w.post(w.applicant, "/applications", FORM, 409)


@pytest.mark.parametrize("job_ran", [True, False])
async def test_an_ended_card_stays_on_the_list_until_it_is_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession, job_ran: bool
) -> None:
    w = await _world(async_client, db_async)
    ended = (await w.issue("P1")).split("/")[-1]
    status = PassStatus.EXPIRED if job_ran else PassStatus.ISSUED
    await db_async.execute(
        update(AccessPass)
        .where(AccessPass.id == ended)
        .values(
            status=status.value,
            valid_from=local_today() - timedelta(days=9),
            valid_to=local_today() - timedelta(days=1),
        )
    )
    await db_async.commit()
    collect = {"to_collect": True}
    listed = await w.post(w.desk, "/search", collect)
    assert [row["number"] for row in listed["data"]] == ["P1"]

    # The old card comes back before the new one is handed out.
    renewal = await w.submit(action="renewal", previous_id=ended)
    await w.approve(renewal)
    await w.post(w.desk, f"/cards/{ended}/return")
    assert (await w.post(w.desk, "/search", collect))["count"] == 0
    assert await w.check("P1") == (False, "returned")
    await w.post(w.desk, renewal + "/issue", _issue("P2"))
    assert await w.check("P2") == (True, None)


async def test_a_replaced_card_is_collected_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    old = (await w.issue("P1")).split("/")[-1]
    await w.issue("P2", action="change_details", previous_id=old)
    listed = await w.post(w.desk, "/search", {"to_collect": True})
    assert [row["number"] for row in listed["data"]] == ["P1"]


async def test_a_revocation_ends_approvals_and_the_card_is_collected(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    first = await w.issue("P1")
    approved = await w.submit()
    await w.approve(approved)
    waiting = await w.submit()
    await w.post(w.manager, first + "/revoke", {"reason": "Private reason"})
    await w.post(w.desk, approved + "/issue", _issue("P2"), 409)
    mine = await _get(w, w.applicant, "/personal-data")
    assert isinstance(mine, dict)
    assert sorted(row["status"] for row in mine["data"]) == [
        "refused",
        "revoked",
        "submitted",
    ]
    # Whoever decides is told; the desk and the applicant are not.
    for by, told in ((w.manager, True), (w.desk, None)):
        row = await _get(w, by, waiting)
        assert isinstance(row, dict)
        assert row["revoked_before"] is told
    assert all(row["revoked_before"] is None for row in mine["data"])

    collect = {"to_collect": True}
    [listed] = (await w.post(w.desk, "/search", collect))["data"]
    assert (listed["number"], listed["to_collect"]) == ("P1", True)
    card = "/cards/" + first.split("/")[-1] + "/return"
    back = await w.post(w.desk, card)
    assert (back["status"], back["reason"]) == ("revoked", "Private reason")
    assert (await w.post(w.desk, "/search", collect))["count"] == 0
    await w.post(w.desk, card, code=409)
    assert await w.check("P1") == (False, "revoked")


async def test_a_switched_off_account_has_no_valid_pass(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await _world(async_client, db_async)
    card = await w.issue("P1")
    waiting = await w.submit()
    w.applicant.is_active = False
    await db_async.commit()
    assert await w.check("P1") == (False, "left")
    row = await _get(w, w.desk, card)
    assert isinstance(row, dict)
    assert (row["left"], row["to_collect"]) == (True, True)
    await w.approve(waiting, code=409)
