"""The report is due at the safety office within 48 hours (#1878): worked out, not stored."""

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.incidents.models import Incident
from src.incidents.reporting import REPORT_DUE_WITHIN
from src.utils.datetime import utc_now
from tests.incidents.support import API, people
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


def _ago(hours: float) -> str:
    moment = utc_now() - timedelta(hours=hours)
    return moment.replace(tzinfo=UTC).isoformat()


async def test_the_window_is_forty_eight_hours() -> None:
    assert timedelta(hours=48) == REPORT_DUE_WITHIN


async def test_due_time_overdue_and_late_follow_the_occurrence(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)

    fresh = (
        await async_client.post(
            f"{API}/incidents",
            headers=r,
            json={"title": "Fresh", "occurred_at": _ago(2)},
        )
    ).json()
    assert fresh["report_overdue"] is False
    assert fresh["reported_late"] is False
    due = fresh["report_due_at"]
    assert due is not None

    stale = await async_client.post(
        f"{API}/incidents", headers=r, json={"title": "Stale", "occurred_at": _ago(50)}
    )
    assert stale.status_code == 201, "an old incident is entered, not refused"
    assert stale.json()["report_overdue"] is True
    assert stale.json()["reported_late"] is False

    opened = await async_client.post(
        f"{API}/incidents/{stale.json()['id']}/open", headers=r
    )
    assert opened.status_code == 200, opened.text
    assert opened.json()["report_overdue"] is False
    assert opened.json()["reported_late"] is True

    on_time = await async_client.post(f"{API}/incidents/{fresh['id']}/open", headers=r)
    assert on_time.json()["reported_late"] is False
    assert on_time.json()["report_due_at"] == due


async def test_an_exercise_has_no_due_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    drill = (
        await async_client.post(
            f"{API}/incidents",
            headers=r,
            json={"title": "Drill", "exercise": True, "occurred_at": _ago(100)},
        )
    ).json()
    assert drill["report_due_at"] is None
    assert drill["report_overdue"] is False
    opened = (
        await async_client.post(f"{API}/incidents/{drill['id']}/open", headers=r)
    ).json()
    assert opened["reported_late"] is False


async def test_the_overdue_filter_runs_in_sql_inside_the_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    other = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    ids = {}
    for title, hours, exercise in (
        ("old draft", 60, False),
        ("new draft", 1, False),
        ("old drill", 60, True),
        ("old opened", 60, False),
    ):
        ids[title] = (
            await async_client.post(
                f"{API}/incidents",
                headers=r,
                json={"title": title, "occurred_at": _ago(hours), "exercise": exercise},
            )
        ).json()["id"]
    await async_client.post(f"{API}/incidents/{ids['old opened']}/open", headers=r)
    await async_client.post(
        f"{API}/incidents",
        headers=headers_for(other.responder, other.org_id),
        json={"title": "elsewhere", "occurred_at": _ago(60)},
    )

    async def listed(query: str) -> set[str]:
        response = await async_client.get(f"{API}/incidents?{query}", headers=r)
        assert response.status_code == 200, response.text
        return {row["id"] for row in response.json()["data"]}

    assert await listed("report_overdue=true") == {ids["old draft"]}
    assert await listed("report_overdue=false") == {
        ids["new draft"],
        ids["old drill"],
        ids["old opened"],
    }
    assert len(await listed("")) == 4


async def test_nothing_is_stored_for_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    made = (
        await async_client.post(
            f"{API}/incidents",
            headers=r,
            json={"title": "Move me", "occurred_at": _ago(1)},
        )
    ).json()
    assert made["report_overdue"] is False
    columns = {c.name for c in Incident.__table__.columns}
    assert not {c for c in columns if "due" in c or "overdue" in c or "late" in c}
    # Moving the occurrence back moves the answer with it.
    await db_async.execute(
        update(Incident)
        .where(Incident.id == made["id"])
        .values(occurred_at=utc_now() - timedelta(hours=49))
    )
    await db_async.commit()
    again = (await async_client.get(f"{API}/incidents/{made['id']}", headers=r)).json()
    assert again["report_overdue"] is True
    assert await db_async.scalar(select(Incident.id).where(Incident.id == made["id"]))


async def test_a_time_with_no_due_time_is_refused_and_a_stored_one_can_be_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    made = await async_client.post(
        f"{API}/incidents", headers=r, json={"title": "Bird strike"}
    )
    one = f"{API}/incidents/{made.json()['id']}"
    for when in (
        "9999-12-31T00:00:00Z",
        "9999-12-31T23:59:59-04:00",
        "0001-01-01T00:00:00+04:00",
    ):
        body = {"title": "Far", "occurred_at": when}
        created = await async_client.post(f"{API}/incidents", headers=r, json=body)
        assert created.status_code == 422, created.text
        changed = await async_client.patch(one, headers=r, json={"occurred_at": when})
        assert changed.status_code == 422, changed.text
    # A row from before such times were refused.
    await db_async.execute(
        update(Incident)
        .where(Incident.id == made.json()["id"])
        .values(occurred_at=datetime(9999, 12, 31, tzinfo=UTC).replace(tzinfo=None))
    )
    await db_async.commit()
    detail = await async_client.get(one, headers=r)
    assert detail.status_code == 200, detail.text
    assert detail.json()["report_due_at"] is None
    listed = await async_client.get(f"{API}/incidents", headers=r)
    assert listed.status_code == 200, listed.text
    assert [i["id"] for i in listed.json()["data"]] == [made.json()["id"]]
