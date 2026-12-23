"""Hazard controls and their checks (ADR-0069 decision 7)."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.cases.hazard_support import (
    HAZARDS,
    Crew,
    in_days,
    make_crew,
    new_hazard,
)
from tests.factories import make_user

pytestmark = pytest.mark.asyncio


async def _control(
    client: httpx.AsyncClient, crew: Crew, hazard_id: object, **fields: object
) -> httpx.Response:
    body: dict[str, object] = {
        "description": "Weekly bird patrol",
        "owner_user_id": str(crew.officer.id),
        "next_check_date": in_days(7),
    }
    body.update(fields)
    return await client.post(
        f"{HAZARDS}/{hazard_id}/controls", headers=crew.h(crew.officer), json=body
    )


async def test_a_control_is_added_to_a_hazard_and_shown_on_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    made = await _control(async_client, crew, hazard["id"])
    assert made.status_code == 201, made.text
    control = made.json()
    assert control["status"] == "in_use"
    assert control["last_check_effective"] is None
    assert control["check_overdue"] is False

    shown = (
        await async_client.get(f"{HAZARDS}/{hazard['id']}", headers=crew.h(crew.reader))
    ).json()
    assert [c["id"] for c in shown["controls"]] == [control["id"]]

    # The reader may look, not touch.
    denied = await async_client.post(
        f"{HAZARDS}/{hazard['id']}/controls",
        headers=crew.h(crew.reader),
        json={
            "description": "x",
            "owner_user_id": str(crew.reader.id),
            "next_check_date": in_days(3),
        },
    )
    assert denied.status_code == 403


async def test_the_person_responsible_must_be_an_active_member_and_the_date_not_past(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    stranger = await make_user(db_async)
    assert (
        await _control(async_client, crew, hazard["id"], owner_user_id=str(stranger.id))
    ).status_code == 422
    assert (
        await _control(async_client, crew, hazard["id"], next_check_date=in_days(-1))
    ).status_code == 422
    assert (
        await _control(async_client, crew, hazard["id"], description="  ")
    ).status_code == 422


async def test_a_control_found_not_effective_stays_marked_until_the_next_check(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    control = (await _control(async_client, crew, hazard["id"])).json()
    url = f"{HAZARDS}/{hazard['id']}/controls/{control['id']}"
    officer = crew.h(crew.officer)

    failed = await async_client.post(
        f"{url}/checks",
        headers=officer,
        json={
            "effective": False,
            "remark": "Patrol skipped",
            "next_check_date": in_days(14),
        },
    )
    assert failed.status_code == 201, failed.text
    assert failed.json()["last_check_effective"] is False
    assert failed.json()["next_check_date"] == in_days(14)
    assert failed.json()["check"]["remark"] == "Patrol skipped"

    shown = (
        await async_client.get(f"{HAZARDS}/{hazard['id']}", headers=crew.h(crew.reader))
    ).json()
    assert shown["controls"][0]["last_check_effective"] is False

    fixed = await async_client.post(
        f"{url}/checks",
        headers=officer,
        json={"effective": True, "next_check_date": in_days(30)},
    )
    assert fixed.json()["last_check_effective"] is True
    past = await async_client.post(
        f"{url}/checks",
        headers=officer,
        json={"effective": True, "next_check_date": in_days(-2)},
    )
    assert past.status_code == 422


async def test_ending_a_control_needs_a_reason_the_retire_key_and_locks_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    control = (await _control(async_client, crew, hazard["id"])).json()
    url = f"{HAZARDS}/{hazard['id']}/controls/{control['id']}"

    assert (
        await async_client.post(
            f"{url}/end", headers=crew.h(crew.officer), json={"reason": "Done"}
        )
    ).status_code == 403
    manager = crew.h(crew.manager)
    assert (
        await async_client.post(f"{url}/end", headers=manager, json={"reason": " "})
    ).status_code == 422
    ended = await async_client.post(
        f"{url}/end", headers=manager, json={"reason": "Fence built instead"}
    )
    assert ended.status_code == 200, ended.text
    assert ended.json()["status"] == "ended"
    assert ended.json()["end_reason"] == "Fence built instead"

    officer = crew.h(crew.officer)
    assert (
        await async_client.post(f"{url}/end", headers=manager, json={"reason": "Again"})
    ).status_code == 409
    assert (
        await async_client.patch(url, headers=officer, json={"description": "New"})
    ).status_code == 409
    assert (
        await async_client.post(
            f"{url}/checks",
            headers=officer,
            json={"effective": True, "next_check_date": in_days(3)},
        )
    ).status_code == 409


async def test_a_retired_hazard_locks_its_controls(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    control = (await _control(async_client, crew, hazard["id"])).json()
    await async_client.post(
        f"{HAZARDS}/{hazard['id']}/retire",
        headers=crew.h(crew.manager),
        json={"reason": "Gone"},
    )
    assert (await _control(async_client, crew, hazard["id"])).status_code == 409
    changed = await async_client.patch(
        f"{HAZARDS}/{hazard['id']}/controls/{control['id']}",
        headers=crew.h(crew.officer),
        json={"description": "New"},
    )
    assert changed.status_code == 409


async def test_a_control_is_reached_only_through_its_own_hazard_and_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    other = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    second = await new_hazard(async_client, crew, title="Second")
    control = (await _control(async_client, crew, hazard["id"])).json()
    body = {"effective": True, "next_check_date": in_days(3)}

    # Through another hazard of the same organisation.
    through = await async_client.post(
        f"{HAZARDS}/{second['id']}/controls/{control['id']}/checks",
        headers=crew.h(crew.officer),
        json=body,
    )
    assert through.status_code == 404
    # From another organisation, with the right ids, or with ids that do not exist.
    answers = []
    for hazard_id, control_id in (
        (hazard["id"], control["id"]),
        ("haz_" + "0" * 16, "hzk_" + "0" * 16),
    ):
        sent = await async_client.post(
            f"{HAZARDS}/{hazard_id}/controls/{control_id}/checks",
            headers=other.h(other.owner),
            json=body,
        )
        answers.append((sent.status_code, sent.json()))
    assert answers[0] == answers[1]
    assert answers[0][0] == 404
    added = await _control(async_client, other, hazard["id"])
    assert added.status_code == 404


async def test_an_action_taken_names_the_day_and_the_person_together(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    hazard = await new_hazard(async_client, crew)
    made = await _control(
        async_client, crew, hazard["id"], taken_on=in_days(-2), taken_by="  A. Cleaner "
    )
    assert made.status_code == 201, made.text
    control = made.json()
    assert control["taken_on"] == in_days(-2)
    assert control["taken_by"] == "A. Cleaner"
    plain = (await _control(async_client, crew, hazard["id"])).json()
    assert (plain["taken_on"], plain["taken_by"]) == (None, None)

    # Both or neither; never a day in the future; the name is bounded.
    for fields in (
        {"taken_on": in_days(-1)},
        {"taken_by": "A. Cleaner"},
        {"taken_on": in_days(1), "taken_by": "A. Cleaner"},
        {"taken_on": in_days(-1), "taken_by": "x" * 121},
        {"taken_on": in_days(-1), "taken_by": "  "},
    ):
        assert (
            await _control(async_client, crew, hazard["id"], **fields)
        ).status_code == 422, fields

    url = f"{HAZARDS}/{hazard['id']}/controls/{plain['id']}"
    officer = crew.h(crew.officer)
    assert (
        await async_client.patch(url, headers=officer, json={"taken_by": "Pat"})
    ).status_code == 422
    set_both = await async_client.patch(
        url, headers=officer, json={"taken_on": in_days(0), "taken_by": "Pat"}
    )
    assert set_both.status_code == 200
    assert set_both.json()["taken_by"] == "Pat"
    cleared = await async_client.patch(
        url, headers=officer, json={"taken_on": None, "taken_by": None}
    )
    assert cleared.status_code == 200
    assert (cleared.json()["taken_on"], cleared.json()["taken_by"]) == (None, None)


async def test_the_name_of_who_took_an_action_is_audited_as_sensitive() -> None:
    from src.audit import registry
    from src.cases import audit
    from src.cases.hazard_models import HazardControl

    audit.register()
    tracked = registry.tracked(HazardControl)
    assert tracked is not None
    assert "taken_by" in tracked.sensitive
