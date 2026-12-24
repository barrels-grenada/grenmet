"""GMS Pro reads issued TAFs only (slice 2, owner decision 16 Dec)."""

from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.models import Taf
from src.organisations import service as org_service
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.aviationmet.test_taf import TAFS, _check, _draft, _issue, _issued
from tests.aviationmet.test_warning_routes import World, _world
from tests.events.roles import user_with_role
from tests.models_guidance.test_access import app_headers
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio

LATEST = "/api/v1/aviationmet/gmspro/tafs/latest"


@pytest.fixture(autouse=True)
def issuer(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each test sets its own issuing organisation (``_world``) or none."""
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_ISSUER_ORGANISATION_ID", "")


def _issuer_is(monkeypatch: pytest.MonkeyPatch, world: World) -> None:
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ISSUER_ORGANISATION_ID", world.org_id
    )


async def _reader(db: AsyncSession) -> tuple[User, str]:
    user = await user_with_role(db, "gmsdash-member")
    org = await make_org(
        db, "Airline", members=((user, MembershipRole.ADMIN),), apps=("gmsdash",)
    )
    return user, org.id


async def _begin(db: AsyncSession, *only: str) -> None:
    """Seven hours on: the routine TAF issued for the next start has begun. That start is
    up to six hours and a minute ahead (``_routine_start``), so six would not do."""
    earlier = timedelta(hours=7)
    moved = update(Taf).where(Taf.id.in_(only)) if only else update(Taf)
    await db.execute(
        moved.values(
            valid_from=Taf.valid_from - earlier, valid_to=Taf.valid_to - earlier
        )
    )
    await db.commit()


async def _get(client: httpx.AsyncClient, db: AsyncSession) -> httpx.Response:
    user, org_id = await _reader(db)
    return await client.get(LATEST, headers=app_headers(user, org_id))


@pytest.mark.no_db_reset
async def test_signed_out_is_401(async_client: httpx.AsyncClient) -> None:
    assert (await async_client.get(LATEST)).status_code == 401


async def test_member_of_an_unentitled_organisation_is_403(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "gmsdash-member")
    org = await make_org(db_async, "Nope", members=((user, MembershipRole.ADMIN),))
    response = await async_client.get(LATEST, headers=app_headers(user, org.id))
    assert response.status_code == 403
    assert "GMS Pro access" in response.json()["detail"]


async def test_disabled_entitlement_is_403(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user, org_id = await _reader(db_async)
    await org_service.set_app_enabled(
        db_async, organisation_id=org_id, app_key="gmsdash", enabled=False
    )
    await db_async.commit()
    response = await async_client.get(LATEST, headers=app_headers(user, org_id))
    assert response.status_code == 403


async def test_no_headers_without_staff_permission_is_403(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "gmsdash-member")
    response = await async_client.get(LATEST, headers=app_headers(user))
    assert response.status_code == 403


async def test_empty_when_nothing_is_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    response = await _get(async_client, db_async)
    assert response.status_code == 200, response.text
    assert response.json() == {"data": []}


async def test_drafts_and_checked_are_never_returned(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _draft(async_client, world, aerodrome="tgpy")
    checked = await _draft(async_client, world, aerodrome="tgpz")
    assert (await _check(async_client, world, checked["id"])).status_code == 200
    response = await _get(async_client, db_async)
    assert response.status_code == 200, response.text
    assert response.json()["data"] == []


async def test_issued_taf_is_returned_with_a_narrow_body(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    taf_id = await _issued(async_client, world)
    # Issued ahead: it waits for its start.
    assert (await _get(async_client, db_async)).json()["data"] == []
    await _begin(db_async)
    issued = (
        await async_client.get(f"{TAFS}/{taf_id}", headers=world.h(world.forecaster))
    ).json()
    response = await _get(async_client, db_async)
    assert response.status_code == 200, response.text
    [row] = response.json()["data"]
    assert set(row) == {
        "aerodrome",
        "message_type",
        "issued_at",
        "valid_from",
        "valid_to",
        "text",
    }
    assert row["aerodrome"] == "TGPY"
    assert row["message_type"] == "TAF"
    assert row["text"] == issued["text"]
    assert str(world.forecaster.id) not in response.text
    assert str(world.checker.id) not in response.text


async def test_open_amendment_is_hidden_then_replaces_the_taf_once_issued(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    original = await _issued(async_client, world)
    await _begin(db_async)
    made = await async_client.post(
        f"{TAFS}/{original}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "Thunderstorm now forecast"},
    )
    assert made.status_code == 201, made.text
    amd = made.json()

    before = (await _get(async_client, db_async)).json()["data"]
    assert [r["message_type"] for r in before] == ["TAF"]
    assert "AMD" not in before[0]["text"]

    assert (await _check(async_client, world, amd["id"])).status_code == 200
    # Checked but not issued: still the original.
    mid = (await _get(async_client, db_async)).json()["data"]
    assert [r["message_type"] for r in mid] == ["TAF"]

    assert (await _issue(async_client, world, amd["id"])).status_code == 200
    after = (await _get(async_client, db_async)).json()["data"]
    assert [r["message_type"] for r in after] == ["AMD"]


async def test_cancelled_taf_is_not_returned(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    original = await _issued(async_client, world)
    await _begin(db_async)
    cancelled = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Aerodrome closed"},
    )
    assert cancelled.status_code == 201, cancelled.text
    response = await _get(async_client, db_async)
    assert response.json()["data"] == []


async def test_another_entitled_organisations_taf_is_not_returned(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gms = await _world(db_async)
    other = await _world(db_async)
    await _issued(async_client, other, aerodrome="tgpy")
    await _begin(db_async)
    _issuer_is(monkeypatch, gms)
    assert (await _get(async_client, db_async)).json()["data"] == []
    own = await _issued(async_client, gms, aerodrome="tglb")
    await _begin(db_async, own)
    rows = (await _get(async_client, db_async)).json()["data"]
    assert [r["aerodrome"] for r in rows] == ["TGLB"]


async def test_nothing_is_returned_when_no_issuer_is_configured(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _issued(async_client, world)
    await _begin(db_async)
    # The autouse fixture leaves the setting empty: fail closed.
    assert (await _get(async_client, db_async)).json()["data"] == []


async def test_latest_per_aerodrome_across_stations(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _issued(async_client, world, aerodrome="tgpy")
    await _issued(async_client, world, aerodrome="tglb")
    await _begin(db_async)
    rows = (await _get(async_client, db_async)).json()["data"]
    assert sorted(r["aerodrome"] for r in rows) == ["TGLB", "TGPY"]


async def test_an_expired_taf_is_not_returned(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    taf_id = await _issued(async_client, world)
    await _begin(db_async)
    assert len((await _get(async_client, db_async)).json()["data"]) == 1
    now = utc_now()
    await db_async.execute(
        update(Taf)
        .where(Taf.id == taf_id)
        .values(valid_from=now - timedelta(hours=30), valid_to=now - timedelta(hours=1))
    )
    await db_async.commit()
    assert (await _get(async_client, db_async)).json()["data"] == []


async def test_a_newer_cnl_hides_an_older_still_valid_taf(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    original = await _issued(async_client, world)
    await _begin(db_async)
    cancelled = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Aerodrome closed"},
    )
    assert cancelled.status_code == 201, cancelled.text
    # Even with the original's status left as issued, the newer CNL wins.
    await db_async.execute(
        update(Taf).where(Taf.id == original).values(status="issued")
    )
    await db_async.commit()
    assert (await _get(async_client, db_async)).json()["data"] == []
