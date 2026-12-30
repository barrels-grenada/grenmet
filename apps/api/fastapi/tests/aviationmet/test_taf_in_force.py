"""One rule for the TAF in force, for every place that shows one (#4102)."""

import asyncio
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.aviationmet import service_taf, summary_store, taf_in_force
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.models import Taf
from src.aviationmet.schemas_taf import TafForecast
from src.database import async_engine, async_session_factory
from src.utils.datetime import utc_now
from tests.auth.test_session_reuse import wait_until_blocked_by
from tests.aviationmet.test_gmspro_tafs import _get
from tests.aviationmet.test_taf import (
    TAFS,
    _body,
    _check,
    _draft,
    _issue,
    _issued,
    _routine_start,
)
from tests.aviationmet.test_warning_routes import World, _world

pytestmark = pytest.mark.asyncio

TABLE = Path(__file__).parents[1] / "fixtures" / "taf_in_force.json"
CASES: list[dict[str, Any]] = json.loads(TABLE.read_text())["cases"]
PUBLIC = "/api/v1/aviationmet/public/aerodrome-weather"

by_name = pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])


def _utc(text: str) -> datetime:
    return datetime.fromisoformat(text).astimezone(UTC).replace(tzinfo=None)


async def _store(
    db: AsyncSession, world: World, case: dict[str, Any], *, shift: timedelta
) -> None:
    """The messages of a case, moved in time by ``shift``."""
    for name, kind, status, begins, ends, issued, replaces in case["tafs"]:
        db.add(
            Taf(
                id=name,
                organisation_id=world.org_id,
                message_type=kind,
                aerodrome="TGPY",
                valid_from=_utc(begins) + shift,
                valid_to=_utc(ends) + shift,
                forecast={} if issued else _body()["forecast"],
                status=status,
                supersedes_id=replaces,
                drafted_by=world.forecaster.id,
                checked_by=None if status == "draft" else world.checker.id,
                issued_by=world.forecaster.id if issued else None,
                issued_at=_utc(issued) + shift if issued else None,
                issued_text=f"TAF TGPY {name}=" if issued else None,
            )
        )
        await db.flush()
    await db.commit()


@by_name
async def test_one_taf_is_in_force(
    db_async: AsyncSession, case: dict[str, Any]
) -> None:
    world = await _world(db_async)
    await _store(db_async, world, case, shift=timedelta())
    now = _utc(case["now"])
    found = await taf_in_force.in_force(db_async, organisation_id=world.org_id, now=now)
    assert [taf.id for taf in found] == ([case["in_force"]] if case["in_force"] else [])
    assert not await taf_in_force.in_force(
        db_async, organisation_id=world.org_id, aerodrome="TGPZ", now=now
    )
    assert not await taf_in_force.in_force(
        db_async, organisation_id=f"{world.org_id}-other", now=now
    )


async def _listed(
    client: httpx.AsyncClient, world: World, **query: object
) -> dict[str, Any]:
    found = await client.get(
        TAFS, headers=world.h(world.forecaster), params={"size": 50, **query}
    )
    assert found.status_code == 200, found.text
    page: dict[str, Any] = found.json()
    return page


def _places(page: dict[str, Any]) -> dict[str, str]:
    return {row["id"]: row["place"] for row in page["data"] if row["place"]}


@by_name
async def test_every_answer_says_where_a_taf_stands(
    async_client: httpx.AsyncClient, db_async: AsyncSession, case: dict[str, Any]
) -> None:
    """The desk has no rule of its own: it shows this, and offers to amend or cancel."""
    world = await _world(db_async)
    await _store(db_async, world, case, shift=utc_now() - _utc(case["now"]))
    page = await _listed(async_client, world)
    assert page["count"] == len(case["tafs"])
    assert _places(page) == case["places"]
    current = await _listed(async_client, world, current=True)
    assert _places(current) == {
        name: place for name, place in case["places"].items() if place != "replaced"
    }
    assert len(current["data"]) == current["count"] == len(_places(current))
    for row in page["data"]:
        one = await async_client.get(
            f"{TAFS}/{row['id']}", headers=world.h(world.checker)
        )
        assert one.json()["place"] == row["place"]


async def test_a_taf_from_an_old_draft_is_current_behind_fifty_newer_ones(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The lists give the newest by the time of drafting. A draft of last week whose
    period was moved to today is issued today, and is the one in force."""
    world = await _world(db_async)
    old = await _running(db_async, world)
    old.created_at = utc_now() - timedelta(days=7)
    for number in range(51):
        db_async.add(
            Taf(
                id=f"newer_{number}",
                organisation_id=world.org_id,
                message_type="TAF",
                aerodrome="TGPY",
                valid_from=old.valid_from - timedelta(hours=6),
                valid_to=old.valid_to - timedelta(hours=6),
                forecast=old.forecast,
                status="issued",
                drafted_by=world.forecaster.id,
                checked_by=world.checker.id,
                issued_by=world.forecaster.id,
                issued_at=utc_now() - timedelta(minutes=number),
                issued_text="TAF TGPY=",
            )
        )
    await db_async.commit()
    for query in ({}, {"status": "issued"}):
        newest = await _listed(async_client, world, **query)
        assert old.id not in [row["id"] for row in newest["data"]]
        assert set(_places(newest).values()) == {"replaced"}
    current = await _listed(async_client, world, current=True)
    assert _places(current) == {old.id: "in_force"}
    # Cancelled it is still there, or nobody could amend it.
    cnl = await async_client.post(
        f"{TAFS}/{old.id}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Runway closed"},
    )
    assert (cnl.status_code, cnl.json()["place"]) == (201, None), cnl.text
    current = await _listed(async_client, world, current=True)
    assert _places(current) == {old.id: "cancelled"}


async def test_the_places_of_a_list_cost_the_same_for_one_row_and_for_many(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _store(db_async, world, CASES[-1], shift=utc_now() - _utc(CASES[-1]["now"]))
    asked: list[str] = []

    def count(*args: Any) -> None:
        asked.append(args[2])

    costs = []
    event.listen(async_engine.sync_engine, "before_cursor_execute", count)
    try:
        for size in (1, 4):
            asked.clear()
            assert len((await _listed(async_client, world, size=size))["data"]) == size
            costs.append(len([text for text in asked if re.search(r"\.taf\b", text)]))
    finally:
        event.remove(async_engine.sync_engine, "before_cursor_execute", count)
    assert costs == [3, 3]


async def test_another_organisation_and_aerodrome_have_places_of_their_own(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    here = await _running(db_async, world)
    there = await _running(db_async, world)
    there.aerodrome = "TGPZ"
    there.valid_to += timedelta(minutes=1)
    other = await _world(db_async)
    foreign = await _running(db_async, other)
    foreign.valid_to += timedelta(hours=1)
    await db_async.commit()
    assert _places(await _listed(async_client, world, current=True)) == {
        here.id: "in_force",
        there.id: "in_force",
    }
    one = await _listed(async_client, world, current=True, aerodrome="TGPZ")
    assert _places(one) == {there.id: "in_force"}


@by_name
async def test_gms_pro_and_the_public_page_show_the_taf_in_force(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    case: dict[str, Any],
) -> None:
    async def no_report(_station: str, _at: datetime) -> None:
        return None

    world = await _world(db_async)
    settings = aviationmet_settings
    monkeypatch.setattr(settings, "AVIATIONMET_ISSUER_ORGANISATION_ID", world.org_id)
    monkeypatch.setattr(settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr(""))
    monkeypatch.setattr(aerodrome_reports, "nearest", no_report)
    monkeypatch.setattr(summary_store, "_get_client", lambda: None)
    await _store(db_async, world, case, shift=utc_now() - _utc(case["now"]))
    text = f"TAF TGPY {case['in_force']}=" if case["in_force"] else None

    pro = (await _get(async_client, db_async)).json()["data"]
    assert [row["text"] for row in pro] == ([text] if text else [])
    public = (await async_client.get(PUBLIC)).json()["taf"]
    assert (public and public["text"]) == text


async def _running(db: AsyncSession, world: World) -> Taf:
    """An issued TAF whose validity began two hours ago. Of its two TEMPO groups one is
    over and one is still to come."""
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    body = _body()["forecast"]
    tempo = body["changes"][0]
    body["changes"] = [
        {
            **tempo,
            "from_time": f"{now + timedelta(hours=begins):%Y-%m-%dT%H}:00:00Z",
            "to_time": f"{now + timedelta(hours=begins + 2):%Y-%m-%dT%H}:00:00Z",
        }
        for begins in (-2, 6)
    ]
    forecast = TafForecast.model_validate(body)
    taf = Taf(
        organisation_id=world.org_id,
        message_type="TAF",
        aerodrome="TGPY",
        valid_from=now - timedelta(hours=2),
        valid_to=now + timedelta(hours=22),
        forecast=forecast.model_dump(mode="json"),
        status="issued",
        drafted_by=world.forecaster.id,
        checked_by=world.checker.id,
        issued_by=world.forecaster.id,
        issued_at=now - timedelta(hours=4),
        issued_text="TAF TGPY=",
    )
    db.add(taf)
    await db.commit()
    return taf


async def test_a_cancelled_taf_can_be_amended_and_is_in_force_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Without this an aerodrome has no TAF until the next routine one."""
    world = await _world(db_async)
    taf = await _running(db_async, world)
    forecaster = world.h(world.forecaster)
    reason = {"reason": "Runway closed", "amends_cancelled": True}
    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel", headers=forecaster, json=reason
    )
    assert cnl.status_code == 201, cnl.text

    async def in_force() -> list[str]:
        found = await taf_in_force.in_force(db_async, organisation_id=world.org_id)
        return [row.id for row in found]

    assert await in_force() == []
    made = await async_client.post(
        f"{TAFS}/{taf.id}/amend",
        headers=forecaster,
        json={"reason": "Runway open", "amends_cancelled": True},
    )
    assert made.status_code == 201, made.text
    draft = made.json()
    assert (draft["message_type"], draft["status"]) == ("AMD", "draft")
    assert draft["supersedes_id"] == cnl.json()["id"]
    assert draft["forecast"]["base"]["wind_speed_kt"] == 12
    # The TEMPO that is over is not taken along, the one still to come is.
    assert draft["forecast"]["changes"] == taf.forecast["changes"][1:]
    # One at a time, as for every TAF, and nothing changes before it is issued.
    again = await async_client.post(
        f"{TAFS}/{taf.id}/amend", headers=forecaster, json=reason
    )
    assert again.status_code == 409, again.text
    assert await in_force() == []

    # The author cannot check it alone: the same two people as for every amendment.
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    issued = await _issue(async_client, world, draft["id"])
    assert issued.status_code == 200, issued.text
    assert issued.json()["delta"] is None
    assert issued.json()["text"].startswith("TAF AMD TGPY ")
    assert await in_force() == [draft["id"]]
    document = await async_client.get(
        f"{TAFS}/{draft['id']}/iwxxm", headers=world.h(world.forecaster)
    )
    assert document.json()["xml"], document.json()["errors"]
    # The cancellation is history now, and so is the TAF it cancelled.
    late = await async_client.post(
        f"{TAFS}/{taf.id}/amend", headers=forecaster, json=reason
    )
    assert late.status_code == 409, late.text


async def test_a_cancellation_is_not_undone_by_someone_who_does_not_know_of_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Both have the TAF open: one cancels it, the other sends an amendment of it."""
    world = await _world(db_async)
    taf = await _running(db_async, world)
    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel",
        headers=world.h(world.other_forecaster),
        json={"reason": "Runway closed"},
    )
    assert cnl.status_code == 201, cnl.text

    async def amend(**known: bool) -> httpx.Response:
        return await async_client.post(
            f"{TAFS}/{taf.id}/amend",
            headers=world.h(world.forecaster),
            json={"reason": "Wind stronger", **known},
        )

    for known in ({}, {"amends_cancelled": False}):
        refused = await amend(**known)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"] == "This TAF was cancelled."
    amendments = select(func.count()).where(Taf.message_type == "AMD")
    assert await db_async.scalar(amendments) == 0
    assert (await amend(amends_cancelled=True)).status_code == 201


async def test_a_cancellation_of_another_organisation_is_never_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """No route can make such a row. Were there one, it would not be amended."""
    world, other = await _world(db_async), await _world(db_async)
    taf = await _running(db_async, world)
    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Runway closed"},
    )
    assert cnl.status_code == 201, cnl.text
    await db_async.execute(
        update(Taf)
        .where(Taf.id == cnl.json()["id"])
        .values(organisation_id=other.org_id)
    )
    await db_async.commit()
    refused = await async_client.post(
        f"{TAFS}/{taf.id}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "Runway open", "amends_cancelled": True},
    )
    assert refused.status_code == 404, refused.text


async def test_a_checked_amendment_is_set_aside_only_when_it_cannot_be_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """It would wait on the desk, and nobody could do anything with it."""
    world = await _world(db_async)
    forecaster = world.h(world.forecaster)
    taf = await _running(db_async, world)
    draft = await async_client.post(
        f"{TAFS}/{taf.id}/amend", headers=forecaster, json={"reason": "Wind stronger"}
    )
    assert draft.status_code == 201, draft.text
    path = f"{TAFS}/{draft.json()['id']}"

    async def overtaken(at: str = path) -> bool:
        found = await async_client.get(at, headers=forecaster)
        assert found.status_code == 200, found.text
        told: bool = found.json()["overtaken"]
        return told

    async def discard(headers: dict[str, str]) -> httpx.Response:
        return await async_client.post(f"{path}/discard", headers=headers)

    assert not await overtaken()
    assert (await _check(async_client, world, draft.json()["id"])).status_code == 200
    assert not await overtaken()
    early = await discard(forecaster)
    assert early.status_code == 409, early.text
    assert "only be discarded when" in early.json()["detail"]

    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel", headers=forecaster, json={"reason": "Closed"}
    )
    assert cnl.status_code == 201, cnl.text
    assert await overtaken()
    assert not await overtaken(f"{TAFS}/{taf.id}")
    assert (await _issue(async_client, world, draft.json()["id"])).status_code == 409
    assert (await discard(world.h(world.checker))).status_code == 403
    aside = await discard(forecaster)
    assert aside.status_code == 200, aside.text
    assert aside.json()["status"] == "discarded"
    assert not await overtaken()


@pytest.mark.parametrize("cancelled", [True, False])
async def test_an_open_amendment_says_what_went_into_its_base_forecast(
    async_client: httpx.AsyncClient, db_async: AsyncSession, cancelled: bool
) -> None:
    """The forecaster and whoever checks must see that the first part is another one."""
    world = await _world(db_async)
    taf = await _running(db_async, world)
    forecaster = world.h(world.forecaster)

    async def told(taf_id: str) -> str | None:
        found = await async_client.get(f"{TAFS}/{taf_id}", headers=forecaster)
        assert found.status_code == 200, found.text
        time: str | None = found.json()["changes_taken_in_at"]
        return time

    async def amended() -> dict[str, Any]:
        made = await async_client.post(
            f"{TAFS}/{taf.id}/amend",
            headers=forecaster,
            json={"reason": "Wind", "amends_cancelled": cancelled},
        )
        assert made.status_code == 201, made.text
        draft: dict[str, Any] = made.json()
        return draft

    if cancelled:
        cnl = await async_client.post(
            f"{TAFS}/{taf.id}/cancel", headers=forecaster, json={"reason": "Closed"}
        )
        assert cnl.status_code == 201, cnl.text
    # Only a TEMPO is over: the base forecast is the same.
    draft = await amended()
    assert await told(draft["id"]) is None
    aside = await async_client.post(f"{TAFS}/{draft['id']}/discard", headers=forecaster)
    assert aside.status_code == 200, aside.text

    over, later = taf.forecast["changes"]
    turn = {"wind_direction_deg": 130, "wind_speed_kt": 18, "gust_kt": None}
    turned = {**over, **turn, "indicator": "BECMG"}
    whole = {**taf.forecast, "changes": [turned, later]}
    await db_async.execute(update(Taf).where(Taf.id == taf.id).values(forecast=whole))
    await db_async.commit()
    draft = await amended()
    assert draft["forecast"]["base"]["wind_direction_deg"] == 130
    assert await told(draft["id"]) == draft["valid_from"]
    assert await told(taf.id) is None
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    assert await told(draft["id"]) == draft["valid_from"]
    # A draft from before this rule holds the change as a group.
    rows = update(Taf).where(Taf.id == draft["id"])
    await db_async.execute(rows.values(forecast=whole))
    await db_async.commit()
    assert await told(draft["id"]) is None
    await db_async.execute(rows.values(forecast=draft["forecast"]))
    await db_async.commit()
    assert (await _issue(async_client, world, draft["id"])).status_code == 200
    assert await told(draft["id"]) is None


async def test_two_forecasters_amend_a_cancelled_taf_at_once_and_one_wins(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    taf = await _running(db_async, world)
    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Runway closed"},
    )
    assert cnl.status_code == 201, cnl.text
    async with async_session_factory() as first:
        made = await service_taf.amend_taf(
            first,
            organisation_id=world.org_id,
            taf_id=taf.id,
            actor=world.forecaster,
            reason="Runway open",
            amends_cancelled=True,
        )
        pid = await first.scalar(select(func.pg_backend_pid()))
        assert pid is not None
        second = asyncio.create_task(
            async_client.post(
                f"{TAFS}/{taf.id}/amend",
                headers=world.h(world.other_forecaster),
                json={"reason": "Runway open", "amends_cancelled": True},
            )
        )
        await asyncio.wait_for(wait_until_blocked_by(db_async, pid), timeout=15)
        await first.commit()
    refused = await asyncio.wait_for(second, timeout=15)
    assert refused.status_code == 409, refused.text
    # The words of the check behind the lock, not those of the unique index.
    assert "already has an amendment in progress" in refused.text
    drafts = await db_async.execute(
        select(Taf.id, Taf.supersedes_id).where(Taf.message_type == "AMD")
    )
    assert drafts.all() == [(made.id, cnl.json()["id"])]


NEWER = "A newer TAF was issued for this period"


@pytest.mark.parametrize("cancelled", [True, False])
async def test_a_taf_issued_since_is_not_replaced_by_an_older_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession, cancelled: bool
) -> None:
    """The first TAF is cancelled or not and its amendment is drafted; then another person
    issues a new TAF for the same period."""
    world = await _world(db_async)
    forecaster = world.h(world.forecaster)
    reason = {"reason": "Runway open", "amends_cancelled": cancelled}
    old = await _issued(async_client, world)
    if cancelled:
        cnl = await async_client.post(
            f"{TAFS}/{old}/cancel", headers=forecaster, json=reason
        )
        assert cnl.status_code == 201, cnl.text
    draft = await async_client.post(
        f"{TAFS}/{old}/amend", headers=forecaster, json=reason
    )
    assert draft.status_code == 201, draft.text
    assert (await _check(async_client, world, draft.json()["id"])).status_code == 200
    new = await _issued(async_client, world)

    async def refused(action: str, taf_id: str) -> None:
        answer = await async_client.post(
            f"{TAFS}/{taf_id}/{action}", headers=forecaster, json=reason
        )
        assert answer.status_code == 409, answer.text
        assert NEWER in answer.json()["detail"]

    await refused("issue", draft.json()["id"])
    if not cancelled:
        # A cancellation would be the newest message, and no TAF in force.
        await refused("cancel", old)
    begun = _routine_start() + timedelta(hours=1)

    async def in_force() -> list[str]:
        found = await taf_in_force.in_force(
            db_async, organisation_id=world.org_id, now=begun
        )
        return [taf.id for taf in found]

    assert await in_force() == [new]
    # The new one can be amended, and then no amendment of the old one can be begun.
    amended = await async_client.post(
        f"{TAFS}/{new}/amend", headers=forecaster, json=reason
    )
    assert amended.status_code == 201, amended.text
    aside = await async_client.post(
        f"{TAFS}/{draft.json()['id']}/discard", headers=forecaster
    )
    assert aside.status_code == 200, aside.text
    await refused("amend", old)
    assert await in_force() == [new]


@pytest.mark.parametrize("action", ["issue", "amend", "cancel"])
@pytest.mark.parametrize(
    ("following", "passes"),
    [("not begun", True), ("begun", False), ("begun and cancelled", False)],
)
async def test_an_older_taf_ends_when_the_next_one_begins(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    action: str,
    following: str,
    passes: bool,
) -> None:
    """An amendment of the 00Z TAF is checked at 0555Z and issued at 0605Z, when the 06Z
    TAF is in force: sent then, it would be the newest message of the aerodrome. The
    older TAF is the one issued last, as after an amendment."""
    world = await _world(db_async)
    forecaster, reason = world.h(world.forecaster), {"reason": "Wind stronger"}
    old = await _running(db_async, world)
    old.issued_at = utc_now() - timedelta(minutes=10)
    await db_async.commit()
    begins = utc_now() + timedelta(minutes=5)

    def row(name: str, kind: str, status: str, replaces: str | None = None) -> Taf:
        return Taf(
            id=name,
            organisation_id=world.org_id,
            message_type=kind,
            aerodrome="TGPY",
            valid_from=begins,
            valid_to=begins + timedelta(hours=24),
            forecast=old.forecast if kind == "TAF" else {},
            status=status,
            supersedes_id=replaces,
            drafted_by=world.forecaster.id,
            checked_by=world.checker.id,
            issued_by=world.forecaster.id,
            issued_at=begins - timedelta(hours=2),
            issued_text="TAF TGPY=",
        )

    gone = following == "begun and cancelled"
    db_async.add(row("next", "TAF", "cancelled" if gone else "issued"))
    await db_async.flush()
    if gone:
        db_async.add(row("next_cnl", "CNL", "issued", "next"))
    await db_async.commit()

    target = str(old.id)
    if action == "issue":
        draft = await async_client.post(
            f"{TAFS}/{old.id}/amend", headers=forecaster, json=reason
        )
        assert draft.status_code == 201, draft.text
        target = draft.json()["id"]
        assert (await _check(async_client, world, target)).status_code == 200
    if following != "not begun":
        ten = timedelta(minutes=10)
        await db_async.execute(
            update(Taf)
            .where(Taf.id.in_(("next", "next_cnl")))
            .values(valid_from=Taf.valid_from - ten, valid_to=Taf.valid_to - ten)
        )
        await db_async.commit()

    answer = await async_client.post(
        f"{TAFS}/{target}/{action}", headers=forecaster, json=reason
    )
    if passes:
        assert answer.status_code in (200, 201), answer.text
    else:
        assert answer.status_code == 409, answer.text
        assert NEWER in answer.json()["detail"]
        shown = await async_client.get(f"{TAFS}/{target}", headers=forecaster)
        assert shown.json()["overtaken"] == (action == "issue")
        # The older one does not come back, also when the next one was cancelled.
        found = await taf_in_force.in_force(db_async, organisation_id=world.org_id)
        assert [taf.id for taf in found] == ([] if gone else ["next"])


@pytest.mark.parametrize("action", ["issue", "amend", "cancel"])
async def test_a_taf_still_to_come_stands_beside_the_one_in_force(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    """Nor does a TAF that is to begin after it end it."""
    world = await _world(db_async)
    forecaster, reason = world.h(world.forecaster), {"reason": "Wind stronger"}
    await _running(db_async, world)
    ahead = target = await _issued(async_client, world)
    later = await _issued(async_client, world)
    six = timedelta(hours=6)
    await db_async.execute(
        update(Taf)
        .where(Taf.id == later)
        .values(valid_from=Taf.valid_from + six, valid_to=Taf.valid_to + six)
    )
    await db_async.commit()
    if action == "issue":
        draft = await async_client.post(
            f"{TAFS}/{ahead}/amend", headers=forecaster, json=reason
        )
        assert draft.status_code == 201, draft.text
        target = draft.json()["id"]
        assert (await _check(async_client, world, target)).status_code == 200
    answer = await async_client.post(
        f"{TAFS}/{target}/{action}", headers=forecaster, json=reason
    )
    assert answer.status_code in (200, 201), answer.text


@pytest.mark.parametrize("action", ["issue", "amend", "cancel"])
async def test_an_older_taf_waits_for_a_new_one_that_is_being_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    """Two people press a button at the same moment. The new TAF is a row that the older
    one does not know, so the row locks alone would let both pass."""
    world = await _world(db_async)
    forecaster, reason = world.h(world.forecaster), {"reason": "Wind stronger"}
    waiting = await _issued(async_client, world)
    new = str((await _draft(async_client, world))["id"])
    assert (await _check(async_client, world, new)).status_code == 200
    if action == "issue":
        draft = await async_client.post(
            f"{TAFS}/{waiting}/amend", headers=forecaster, json=reason
        )
        waiting = draft.json()["id"]
        assert (await _check(async_client, world, waiting)).status_code == 200
    async with async_session_factory() as first:
        await service_taf.issue_taf(
            first,
            organisation_id=world.org_id,
            taf_id=new,
            actor=world.other_forecaster,
        )
        pid = await first.scalar(select(func.pg_backend_pid()))
        assert pid is not None
        second = asyncio.create_task(
            async_client.post(
                f"{TAFS}/{waiting}/{action}", headers=forecaster, json=reason
            )
        )
        await asyncio.wait_for(wait_until_blocked_by(db_async, pid), timeout=15)
        await first.commit()
    refused = await asyncio.wait_for(second, timeout=15)
    assert refused.status_code == 409, refused.text
    assert NEWER in refused.json()["detail"]
