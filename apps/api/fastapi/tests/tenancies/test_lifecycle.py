import asyncio
import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import service as org_service
from src.organisations.models import MembershipRole
from src.tenancies import schemas, transitions
from src.tenancies.exceptions import TenancyConflict
from src.tenancies.models import Tenancy, TenancyStatus
from src.utils import timezones
from tests.factories import make_user
from tests.organisations.support import headers_for

from .support import API, ROLES, TENANT, UNIT, draft, grant, post, put, world


@pytest.mark.parametrize("source", list(TenancyStatus))
@pytest.mark.parametrize("target", list(TenancyStatus))
def test_every_move(source: TenancyStatus, target: TenancyStatus) -> None:
    lease = Tenancy(status=source.value)
    if (source.value, target.value) in {
        ("draft", "active"),
        ("active", "ending"),
        ("ending", "ended"),
    }:
        transitions.move_tenancy(lease, target)
        assert lease.status == target.value
    else:
        with pytest.raises(TenancyConflict):
            transitions.move_tenancy(lease, target)
        assert lease.status == source.value


@pytest.mark.asyncio
async def test_two_managers_one_unit_and_adjacent_dates(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 12, 24, 12, tzinfo=UTC)
    )
    a = await world(db_async)
    org_id = a["X-Barrels-Organisation"]
    other = await make_user(db_async)
    await org_service.add_member(
        db_async, organisation_id=org_id, user_id=other.id, role=MembershipRole.MEMBER
    )
    await grant(db_async, org_id, other, *ROLES)
    b = headers_for(other, org_id)
    body = await draft(async_client, a)
    leases = [await post(async_client, h, "/leases", body) for h in (a, b)]
    attempts = await asyncio.gather(
        *(
            async_client.post(API + f"/leases/{lease['id']}/activate", headers=h)
            for h, lease in zip((a, b), leases, strict=True)
        )
    )
    assert sorted(r.status_code for r in attempts) == [200, 409]
    winner = next(r.json()["id"] for r in attempts if r.status_code == 200)
    await post(async_client, a, f"/leases/{winner}/notice")
    loser = next(lease["id"] for lease in leases if lease["id"] != winner)
    retry = await async_client.post(API + f"/leases/{loser}/activate", headers=b)
    assert retry.status_code == 409
    after = date.fromisoformat(body["end_date"]) + timedelta(days=1)
    adjacent = await post(
        async_client,
        b,
        "/leases",
        {**body, "start_date": body["end_date"], "end_date": str(after)},
    )
    await post(async_client, b, f"/leases/{adjacent['id']}/activate")
    await post(async_client, a, "/units", {**UNIT, "code": "K2"})
    page = (await async_client.get(API + "/units?size=1", headers=a)).json()
    assert page["count"] == 2
    assert page["data"][0]["present_tenant"] == "Test company"
    page = (await async_client.get(API + "/units?q=company", headers=a)).json()
    assert page["count"] == 1
    assert page["data"][0]["id"] == body["unit_id"]
    upcoming = await async_client.get(API + "/leases?ending_in_days=65", headers=a)
    assert [row["id"] for row in upcoming.json()["data"]] == [winner]
    row = upcoming.json()["data"][0]
    assert (row["unit_code"], row["company_name"]) == ("K1", "Test company")
    drafts = await async_client.get(API + "/leases?state=draft", headers=a)
    assert [row["id"] for row in drafts.json()["data"]] == [loser]


@pytest.mark.asyncio
async def test_database_itself_rejects_an_overlap(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    body = await draft(async_client, h)
    lease = await post(async_client, h, "/leases", body)
    await post(async_client, h, f"/leases/{lease['id']}/activate")
    fields = schemas.TenancyCreate.model_validate(body).model_dump()
    db_async.add(
        Tenancy(organisation_id=h["X-Barrels-Organisation"], status="active", **fields)
    )
    with pytest.raises(IntegrityError) as caught:
        await db_async.flush()
    assert getattr(caught.value.orig, "sqlstate", None) == "23P01"
    await db_async.rollback()


@pytest.mark.asyncio
async def test_unit_with_ended_history_cannot_be_deleted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    body = await draft(async_client, h)
    lease = await post(async_client, h, "/leases", body)
    for step in ("activate", "notice", "end"):
        await post(async_client, h, f"/leases/{lease['id']}/{step}", {})
    refused = await async_client.delete(API + "/units/" + body["unit_id"], headers=h)
    assert refused.status_code == 409
    unused = await post(async_client, h, "/units", {**UNIT, "code": uuid.uuid4().hex})
    deleted = await async_client.delete(API + "/units/" + unused["id"], headers=h)
    assert deleted.status_code == 204


@pytest.mark.asyncio
async def test_dates_follow_the_day_in_grenada(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    h = await world(db_async)
    body = {
        **await draft(async_client, h),
        "start_date": "2026-03-10",
        "end_date": "2026-03-20",
    }
    lease = await post(async_client, h, "/leases", body)
    path = f"/leases/{lease['id']}"
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 3, 1, 12, 0, tzinfo=UTC)
    )
    await post(async_client, h, path + "/activate")

    async def seen(moment: datetime) -> tuple[str | None, int]:
        monkeypatch.setattr(timezones, "utc_now", lambda: moment)
        units = await async_client.get(API + "/units", headers=h)
        soon = await async_client.get(API + "/leases?ending_in_days=0", headers=h)
        return units.json()["data"][0]["present_tenant"], soon.json()["count"]

    # Midnight in Grenada is 04:00 UTC.
    assert await seen(datetime(2026, 3, 10, 3, 59, tzinfo=UTC)) == (None, 0)
    assert await seen(datetime(2026, 3, 10, 4, 0, tzinfo=UTC)) == ("Test company", 0)
    assert await seen(datetime(2026, 3, 20, 3, 59, tzinfo=UTC)) == ("Test company", 0)
    # Nobody closed it on its last day: it stays on the list of what needs attention.
    assert await seen(datetime(2026, 3, 20, 4, 0, tzinfo=UTC)) == (None, 1)
    assert await seen(datetime(2026, 4, 20, 4, 0, tzinfo=UTC)) == (None, 1)
    monkeypatch.setattr(
        timezones, "utc_now", lambda: datetime(2026, 3, 21, 3, 0, tzinfo=UTC)
    )
    await post(async_client, h, path + "/notice")
    ended = await post(async_client, h, path + "/end", {})
    assert ended["ended_on"] == "2026-03-20"


@pytest.mark.asyncio
async def test_a_refused_start_says_what_to_do(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    body = await draft(async_client, h)
    today = timezones.local_today()

    async def start(**changes: object) -> httpx.Response:
        lease = await post(async_client, h, "/leases", {**body, **changes})
        return await async_client.post(
            API + f"/leases/{lease['id']}/activate", headers=h
        )

    # The end date is the first free day: a period that ends today is over.
    over = await start(end_date=str(today))
    assert over.status_code == 409
    assert "Draft a new tenancy" in over.text
    unit, tenant = f"/units/{body['unit_id']}", f"/tenants/{body['tenant_id']}"
    await put(async_client, h, unit, {**UNIT, "in_use": False, "seen": UNIT})
    refused = await start()
    assert refused.status_code == 409
    assert "unit register" in refused.text
    await put(async_client, h, unit, {**UNIT, "seen": {**UNIT, "in_use": False}})
    await put(async_client, h, tenant, {**TENANT, "active": False, "seen": TENANT})
    refused = await start()
    assert refused.status_code == 409
    assert "company register" in refused.text
    await put(async_client, h, tenant, {**TENANT, "seen": {**TENANT, "active": False}})
    last_day = await start(end_date=str(today + timedelta(days=1)))
    assert last_day.status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/units", {**UNIT, "name": "nul\x00"}),
        ("/units", {**UNIT, "kind": "castle"}),
        ("/units", {**UNIT, "size_m2": -1}),
        ("/tenants", {"company_name": "  ", "activity": "Retail"}),
        ("/leases", {"start_date": "2026-03-10", "end_date": "2026-03-10"}),
        ("/leases", {"start_date": "2026-03-10", "end_date": "2026-03-11", "rent": 1}),
    ],
)
async def test_invalid_input_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    path: str,
    body: dict[str, object],
) -> None:
    h = await world(db_async)
    if path == "/leases":
        known = await draft(async_client, h)
        body = {"unit_id": known["unit_id"], "tenant_id": known["tenant_id"], **body}
    refused = await async_client.post(API + path, headers=h, json=body)
    assert refused.status_code == 422, refused.text
    search = await async_client.get(API + "/units?q=%00", headers=h)
    assert search.status_code == 422
