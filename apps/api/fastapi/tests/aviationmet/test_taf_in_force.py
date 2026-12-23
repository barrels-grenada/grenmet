"""One rule for the TAF in force, for every place that shows one (#4102)."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.aviationmet import service_taf, summary_store, taf_in_force
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.models import Taf
from src.aviationmet.schemas_taf import TafForecast
from src.database import async_session_factory
from src.utils.datetime import utc_now
from tests.auth.test_session_reuse import wait_until_blocked_by
from tests.aviationmet.test_gmspro_tafs import _get
from tests.aviationmet.test_taf import TAFS, _body, _check, _issue
from tests.aviationmet.test_warning_routes import World, _world

pytestmark = pytest.mark.asyncio

#: Read by the TAF desk's own test too.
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
                forecast={},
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
    """An issued TAF whose validity began two hours ago."""
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    forecast = TafForecast.model_validate(_body()["forecast"])
    taf = Taf(
        organisation_id=world.org_id,
        message_type="TAF",
        aerodrome="TGPY",
        valid_from=now - timedelta(hours=2),
        valid_to=now + timedelta(hours=22),
        forecast=forecast.model_copy(update={"changes": []}).model_dump(mode="json"),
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
    reason = {"reason": "Runway closed"}
    cnl = await async_client.post(
        f"{TAFS}/{taf.id}/cancel", headers=forecaster, json=reason
    )
    assert cnl.status_code == 201, cnl.text

    async def in_force() -> list[str]:
        found = await taf_in_force.in_force(db_async, organisation_id=world.org_id)
        return [row.id for row in found]

    assert await in_force() == []
    made = await async_client.post(
        f"{TAFS}/{taf.id}/amend", headers=forecaster, json={"reason": "Runway open"}
    )
    assert made.status_code == 201, made.text
    draft = made.json()
    assert (draft["message_type"], draft["status"]) == ("AMD", "draft")
    assert draft["supersedes_id"] == cnl.json()["id"]
    assert draft["forecast"]["base"]["wind_speed_kt"] == 12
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
    # The cancellation is history now, and so is the TAF it cancelled.
    late = await async_client.post(
        f"{TAFS}/{taf.id}/amend", headers=forecaster, json=reason
    )
    assert late.status_code == 409, late.text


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
        )
        pid = await first.scalar(select(func.pg_backend_pid()))
        assert pid is not None
        second = asyncio.create_task(
            async_client.post(
                f"{TAFS}/{taf.id}/amend",
                headers=world.h(world.other_forecaster),
                json={"reason": "Runway open"},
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
