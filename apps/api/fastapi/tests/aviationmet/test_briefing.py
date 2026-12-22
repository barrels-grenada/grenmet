"""Briefing record and SIGMET coordination log (#4103): keys, validation, retention."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet.models import Briefing
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import API, _world
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.asyncio

BRIEFINGS = f"{API}/briefings"
LOG = f"{API}/sigmet-coordination"


def _briefing(**changes: object) -> dict[str, object]:
    return {
        "recipient_type": "pilot",
        "recipient_name": "Captain Example",
        "aerodrome": "tgpy",
        "channel": "phone",
        "briefed_at": (utc_now() - timedelta(minutes=10)).isoformat() + "Z",
        "summary": "Thunderstorms likely after 1800Z, wind 090 at 15 kt.",
        **changes,
    }


def _entry(**changes: object) -> dict[str, object]:
    return {
        "fir": "ttzp",
        "sigmet_ref": "SIGMET 3",
        "counterpart": "Piarco ACC",
        "direction": "outbound",
        "channel": "phone",
        "coordinated_at": (utc_now() - timedelta(minutes=2)).isoformat() + "Z",
        "note": "Coordinated area and validity with the ACC supervisor.",
        **changes,
    }


async def test_a_forecaster_records_and_reads_a_briefing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await async_client.post(
        BRIEFINGS, headers=world.h(world.forecaster), json=_briefing()
    )
    assert made.status_code == 201, made.text
    body = made.json()
    assert body["aerodrome"] == "TGPY"
    assert body["briefed_by"] == str(world.forecaster.id)
    assert body["retain_until"] > body["briefed_at"]
    one = await async_client.get(
        f"{BRIEFINGS}/{body['id']}", headers=world.h(world.checker)
    )
    assert one.status_code == 200, one.text
    listed = await async_client.get(
        BRIEFINGS, headers=world.h(world.checker), params={"aerodrome": "TGPY"}
    )
    assert listed.status_code == 200
    assert [r["id"] for r in listed.json()["data"]] == [body["id"]]
    other = await async_client.get(
        BRIEFINGS, headers=world.h(world.checker), params={"aerodrome": "TGPZ"}
    )
    assert other.json()["count"] == 0


async def test_retention_is_at_least_two_years(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await async_client.post(
        BRIEFINGS, headers=world.h(world.forecaster), json=_briefing()
    )
    row = await db_async.get(Briefing, made.json()["id"])
    assert row is not None
    assert row.retain_until - row.briefed_at >= timedelta(days=730)


async def test_a_checker_reads_but_cannot_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    assert (
        await async_client.post(
            BRIEFINGS, headers=world.h(world.checker), json=_briefing()
        )
    ).status_code == 403
    assert (
        await async_client.post(LOG, headers=world.h(world.checker), json=_entry())
    ).status_code == 403
    assert (
        await async_client.get(LOG, headers=world.h(world.checker))
    ).status_code == 200


async def test_a_member_without_the_keys_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for method, url in (("GET", BRIEFINGS), ("GET", LOG)):
        refused = await async_client.request(method, url, headers=world.h(world.plain))
        assert refused.status_code == 403, refused.text
    assert (await async_client.get(BRIEFINGS)).status_code in {401, 403}


@pytest.mark.parametrize(
    "changes",
    [
        {"briefed_at": (utc_now() + timedelta(hours=2)).isoformat() + "Z"},
        {"briefed_at": (utc_now() - timedelta(days=8)).isoformat() + "Z"},
        {"aerodrome": "TG1Y"},
        {"summary": ""},
        {"recipient_name": " " * 0},
        {"channel": "pigeon"},
    ],
)
async def test_a_bad_briefing_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, changes: dict[str, object]
) -> None:
    world = await _world(db_async)
    refused = await async_client.post(
        BRIEFINGS, headers=world.h(world.forecaster), json=_briefing(**changes)
    )
    assert refused.status_code in {400, 422}, refused.text


async def test_the_log_records_and_filters(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for ref in ("SIGMET 3", "SIGMET 4"):
        made = await async_client.post(
            LOG, headers=world.h(world.forecaster), json=_entry(sigmet_ref=ref)
        )
        assert made.status_code == 201, made.text
        assert made.json()["fir"] == "TTZP"
    listed = await async_client.get(
        LOG, headers=world.h(world.forecaster), params={"sigmet_ref": "SIGMET 4"}
    )
    assert listed.json()["count"] == 1
    refused = await async_client.post(
        LOG,
        headers=world.h(world.forecaster),
        json=_entry(coordinated_at=(utc_now() + timedelta(days=1)).isoformat() + "Z"),
    )
    assert refused.status_code in {400, 422}
    stale = await async_client.post(
        LOG,
        headers=world.h(world.forecaster),
        json=_entry(coordinated_at=(utc_now() - timedelta(days=8)).isoformat() + "Z"),
    )
    assert stale.status_code in {400, 422}
    assert "7 days" in stale.text


async def test_another_organisation_cannot_read_them(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await async_client.post(
        BRIEFINGS, headers=world.h(world.forecaster), json=_briefing()
    )
    entry = await async_client.post(
        LOG, headers=world.h(world.forecaster), json=_entry()
    )
    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        f"Other {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER),),
        apps=("aviationmet",),
    )
    h = headers_for(owner, org.id)
    for url in (
        f"{BRIEFINGS}/{made.json()['id']}",
        f"{LOG}/{entry.json()['id']}",
    ):
        assert (await async_client.get(url, headers=h)).status_code == 404
    assert (await async_client.get(BRIEFINGS, headers=h)).json()["count"] == 0


async def test_the_database_refuses_edit_and_early_delete(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await async_client.post(
        BRIEFINGS, headers=world.h(world.forecaster), json=_briefing()
    )
    key = made.json()["id"]
    with pytest.raises(DBAPIError):
        await db_async.execute(
            text("UPDATE aviationmet.briefing SET summary = 'x' WHERE id = :i"),
            {"i": key},
        )
    await db_async.rollback()
    with pytest.raises(DBAPIError):
        await db_async.execute(
            text("DELETE FROM aviationmet.briefing WHERE id = :i"), {"i": key}
        )
    await db_async.rollback()
    await db_async.execute(
        text("ALTER TABLE aviationmet.briefing DISABLE TRIGGER briefing_retained")
    )
    await db_async.execute(
        text("UPDATE aviationmet.briefing SET retain_until = created_at WHERE id = :i"),
        {"i": key},
    )
    await db_async.execute(
        text("ALTER TABLE aviationmet.briefing ENABLE TRIGGER briefing_retained")
    )
    await db_async.execute(
        text("DELETE FROM aviationmet.briefing WHERE id = :i"), {"i": key}
    )
    await db_async.commit()


async def test_the_database_refuses_edit_and_early_delete_of_a_coordination(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """``aviationmet.sigmet_coordination_is_retained`` still fires after pinning (#2196)."""
    world = await _world(db_async)
    made = await async_client.post(
        LOG, headers=world.h(world.forecaster), json=_entry()
    )
    assert made.status_code == 201, made.text
    key = made.json()["id"]
    for statement, message in (
        (
            "UPDATE aviationmet.sigmet_coordination SET note = 'x' WHERE id = :i",
            "cannot be changed",
        ),
        (
            "DELETE FROM aviationmet.sigmet_coordination WHERE id = :i",
            "kept until retain_until",
        ),
    ):
        with pytest.raises(DBAPIError, match=message):
            await db_async.execute(text(statement), {"i": key})
        await db_async.rollback()
    # Once the retention date has passed, the same row may be deleted.
    await db_async.execute(
        text(
            "ALTER TABLE aviationmet.sigmet_coordination "
            "DISABLE TRIGGER sigmet_coordination_retained"
        )
    )
    await db_async.execute(
        text(
            "UPDATE aviationmet.sigmet_coordination "
            "SET retain_until = coordinated_at + interval '1 second'"
        )
    )
    await db_async.execute(
        text(
            "ALTER TABLE aviationmet.sigmet_coordination "
            "ENABLE TRIGGER sigmet_coordination_retained"
        )
    )
    await db_async.execute(
        text("DELETE FROM aviationmet.sigmet_coordination WHERE id = :i"), {"i": key}
    )
    await db_async.commit()
