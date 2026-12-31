"""Validity times against the clock, naive times, free-text edges, expiry job."""

from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import jobs, service
from src.aviationmet.models import AviationWarning
from src.utils.datetime import utc_now
from tests.aviationmet import test_briefing, test_taf
from tests.aviationmet.test_warning_routes import API, World, _body, _draft, _world

pytestmark = pytest.mark.asyncio


def _stamp(moment: datetime) -> str:
    return moment.isoformat() + "Z"


def _window(start_offset: timedelta, length: timedelta) -> dict[str, object]:
    start = utc_now() + start_offset
    return {"valid_from": _stamp(start), "valid_to": _stamp(start + length)}


async def _post(
    client: httpx.AsyncClient, world: World, **changes: object
) -> httpx.Response:
    return await client.post(
        f"{API}/warnings", headers=world.h(world.forecaster), json=_body(**changes)
    )


async def test_a_warning_that_has_already_ended_cannot_be_drafted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    ended = _window(-timedelta(hours=3), timedelta(hours=1))
    assert (await _post(async_client, world, **ended)).status_code == 422


async def test_validity_may_not_start_more_than_a_day_ahead(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    far = _window(timedelta(hours=25), timedelta(hours=2))
    assert (await _post(async_client, world, **far)).status_code == 422
    near = _window(timedelta(hours=23), timedelta(hours=2))
    assert (await _post(async_client, world, **near)).status_code == 201


async def test_naive_times_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    start = utc_now()
    naive = {
        "valid_from": start.isoformat(),
        "valid_to": (start + timedelta(hours=2)).isoformat(),
    }
    assert (await _post(async_client, world, **naive)).status_code == 422


async def _stored(db: AsyncSession, warning_id: object) -> AviationWarning:
    found = await db.scalar(
        select(AviationWarning).where(AviationWarning.id == warning_id)
    )
    assert found is not None
    await db.refresh(found)
    return found


async def test_a_draft_that_ended_cannot_be_checked_or_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    stored = await _stored(db_async, draft["id"])
    stored.valid_from = utc_now() - timedelta(hours=5)
    stored.valid_to = utc_now() - timedelta(hours=1)
    await db_async.commit()
    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 409, checked.text
    assert (await _stored(db_async, draft["id"])).status == "draft"

    stored = await _stored(db_async, draft["id"])
    stored.valid_to = utc_now() + timedelta(hours=1)
    await db_async.commit()
    ok = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert ok.status_code == 200, ok.text
    stored = await _stored(db_async, draft["id"])
    stored.valid_to = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    late = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert late.status_code == 409, late.text
    assert (await _stored(db_async, draft["id"])).status == "checked"


async def test_an_ended_issued_warning_is_not_cancelled_but_expires(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    stored = await _stored(db_async, draft["id"])
    stored.valid_from = utc_now() - timedelta(hours=5)
    stored.valid_to = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    refused = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster)
    )
    assert refused.status_code == 409, refused.text
    assert await service.expire_overdue(db_async) >= 1
    await db_async.commit()
    assert (await _stored(db_async, draft["id"])).status == "expired"


async def test_the_expiry_job_expires_overdue_warnings(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    stored = await _stored(db_async, draft["id"])
    stored.valid_from = utc_now() - timedelta(hours=5)
    stored.valid_to = utc_now() - timedelta(minutes=1)
    await db_async.commit()
    assert await jobs.expire_warnings({}) >= 1
    assert (await _stored(db_async, draft["id"])).status == "expired"


@pytest.mark.parametrize(
    "changes",
    [
        {"runway": "28L\n"},
        {"runway": "10\n"},
        {"remarks": "ends with newline\n"},
        {"remarks": "WMO end of report ="},
        {"wind_direction_deg": 90, "wind_speed_kt": None, "gust_kt": None},
    ],
)
async def test_trailing_newline_equals_and_direction_without_speed_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, changes: dict[str, object]
) -> None:
    world = await _world(db_async)
    assert (await _post(async_client, world, **changes)).status_code == 422


def test_the_job_is_in_the_manifest() -> None:
    from src.aviationmet.register import DOMAIN

    assert [j.function for j in DOMAIN.jobs] == [
        "src.aviationmet.jobs:expire_warnings",
        "src.aviationmet.jobs:remove_handover_names",
        "src.aviationmet.jobs:look_for_reports",
        "src.aviationmet.jobs:generate_summaries",
    ]


async def test_validity_may_not_have_started_long_ago(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    past = timedelta(minutes=11)
    stale = _window(-past, timedelta(hours=3))
    assert (await _post(async_client, world, **stale)).status_code == 422
    recent = _window(-timedelta(minutes=5), timedelta(hours=3))
    made = await _post(async_client, world, **recent)
    assert made.status_code == 201, made.text
    edit = await async_client.put(
        f"{API}/warnings/{made.json()['id']}",
        headers=world.h(world.forecaster),
        json=_body(**stale),
    )
    assert edit.status_code == 422, edit.text


@pytest.mark.parametrize(
    "reason",
    ["line one\nNNNN", "ends\n", "WMO =", "carriage\rreturn", "nul\x00", "has zczc"],
)
async def test_cancel_reason_uses_the_aftn_rule(
    async_client: httpx.AsyncClient, db_async: AsyncSession, reason: str
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    refused = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster), json={"reason": reason}
    )
    assert refused.status_code == 422, refused.text
    ok = await async_client.post(
        f"{url}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Storm moved away (cleared)."},
    )
    assert ok.status_code == 200, ok.text


#: The first is before the year 1 in UTC, the second after the year 9999.
@pytest.mark.parametrize(
    "zone", ["0001-01-0{}T00:00:00+05:00", "9999-12-3{}T23:00:00-05:00"]
)
async def test_a_time_that_has_no_utc_is_refused_and_not_a_fault(
    async_client: httpx.AsyncClient, db_async: AsyncSession, zone: str
) -> None:
    world = await _world(db_async)
    h = world.h(world.forecaster)
    first, second = (
        zone.format(0 if "9999" in zone else 1),
        zone.format(1 if "9999" in zone else 2),
    )
    taf = test_taf._body(valid_from=first, valid_to=second)
    group = test_taf._body()
    group["forecast"]["changes"][0].update(from_time=first, to_time=second)
    both = test_taf._body(valid_from=first, valid_to=second)
    both["forecast"]["changes"][0].update(from_time=first, to_time=second)
    for path, body in [
        ("tafs", taf),
        ("tafs", group),
        ("tafs", both),
        ("warnings", _body(valid_from=first, valid_to=second)),
        ("briefings", test_briefing._briefing(briefed_at=first)),
        ("briefings", test_briefing._briefing(briefed_at=second)),
        ("sigmet-coordination", test_briefing._entry(coordinated_at=first)),
        ("sigmet-coordination", test_briefing._entry(coordinated_at=second)),
    ]:
        made = await async_client.post(f"{API}/{path}", headers=h, json=body)
        assert made.status_code == 422, (path, body, made.text)
    for name in ("since", "until"):
        for moment in (first, second):
            read = await async_client.get(
                f"{API}/briefings", headers=h, params={name: moment}
            )
            assert read.status_code in {200, 422}, (name, moment, read.text)


async def test_a_taf_time_without_a_zone_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    good = test_taf._body()
    change = good["forecast"]["changes"][0]
    for part, name in [
        (good, "valid_from"),
        (good, "valid_to"),
        (change, "from_time"),
        (change, "to_time"),
    ]:
        kept = part[name]
        part[name] = kept.removesuffix("Z")
        made = await async_client.post(
            f"{API}/tafs", headers=world.h(world.forecaster), json=good
        )
        assert made.status_code == 422, (name, made.text)
        part[name] = kept
