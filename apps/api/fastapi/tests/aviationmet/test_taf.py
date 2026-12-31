"""TAF lifecycle: draft, check, issue, AMD, CNL, two-person rule, archive (#4101)."""

import copy
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import service_taf, transitions
from src.aviationmet.models import Taf, TafStatus
from src.aviationmet.rendering_taf import render_taf
from src.aviationmet.schemas_taf import TafForecast, TafUpdate
from src.organisations.role_bundles import ROLE_BUNDLES
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import (
    API,
    World,
    _require_review,
    _world,
)

pytestmark = pytest.mark.asyncio

TAFS = f"{API}/tafs"


def _routine_start() -> datetime:
    """The next 00, 06, 12 or 18Z at least a minute ahead."""
    now = utc_now() + timedelta(minutes=1)
    start = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    return start if start >= now else start + timedelta(hours=6)


def _body(**changes: object) -> dict[str, Any]:
    start = _routine_start()
    end = start + timedelta(hours=24)
    body: dict[str, Any] = {
        "aerodrome": "tgpy",
        "valid_from": start.isoformat() + "Z",
        "valid_to": end.isoformat() + "Z",
        "forecast": {
            "base": {
                "wind_direction_deg": 90,
                "wind_speed_kt": 12,
                "gust_kt": 22,
                "visibility_m": 9999,
                "weather": ["-SHRA"],
                "clouds": [
                    {"amount": "FEW", "height_ft": 2000},
                    {"amount": "SCT", "height_ft": 2500, "cloud_type": "CB"},
                ],
            },
            "changes": [
                {
                    "indicator": "TEMPO",
                    "from_time": (start + timedelta(hours=2)).isoformat() + "Z",
                    "to_time": (start + timedelta(hours=5)).isoformat() + "Z",
                    "visibility_m": 4000,
                    "weather": ["TSRA"],
                }
            ],
        },
    }
    body.update(changes)
    return body


async def _draft(
    client: httpx.AsyncClient, world: World, **changes: object
) -> dict[str, Any]:
    made = await client.post(
        TAFS, headers=world.h(world.forecaster), json=_body(**changes)
    )
    assert made.status_code == 201, made.text
    shown: dict[str, Any] = made.json()
    return shown


async def _check(
    client: httpx.AsyncClient, world: World, taf_id: str, revision: int = 1
) -> httpx.Response:
    return await client.post(
        f"{TAFS}/{taf_id}/check",
        headers=world.h(world.checker),
        json={"revision": revision},
    )


async def _issue(
    client: httpx.AsyncClient, world: World, taf_id: str
) -> httpx.Response:
    return await client.post(
        f"{TAFS}/{taf_id}/issue", headers=world.h(world.forecaster)
    )


async def _issued(client: httpx.AsyncClient, world: World, **changes: object) -> str:
    taf_id = str((await _draft(client, world, **changes))["id"])
    assert (await _check(client, world, taf_id)).status_code == 200
    assert (await _issue(client, world, taf_id)).status_code == 200
    return taf_id


async def test_full_lifecycle_records_authorship_and_lead_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert draft["status"] == "draft"
    assert draft["message_type"] == "TAF"
    assert draft["aerodrome"] == "TGPY"
    assert draft["text"].startswith("TAF TGPY ")
    assert "-SHRA" in draft["text"]
    assert "SCT025CB" in draft["text"]
    assert "TEMPO" in draft["text"]
    assert draft["text"].endswith("=")

    checked = await _check(async_client, world, draft["id"])
    assert checked.status_code == 200, checked.text
    assert checked.json()["status"] == "checked"
    assert checked.json()["checked_by"] == str(world.checker.id)

    issued = await _issue(async_client, world, draft["id"])
    assert issued.status_code == 200, issued.text
    body = issued.json()
    assert body["status"] == "issued"
    assert body["issued_by"] == str(world.forecaster.id)
    assert body["issued_at"] is not None
    # Drafted for the next routine start, at most six hours away.
    assert 0 <= body["lead_time_minutes"] <= 360

    assert (
        body["text"]
        == (
            await async_client.get(
                f"{TAFS}/{draft['id']}", headers=world.h(world.forecaster)
            )
        ).json()["text"]
    )
    assert body["text"].startswith("TAF TGPY ")


async def test_drafter_cannot_check_their_own_taf(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _require_review(db_async, world)
    draft = await _draft(async_client, world)
    # The owner holds every key, including check; as drafter they still cannot.
    owned = await async_client.post(TAFS, headers=world.h(world.owner), json=_body())
    own_id = owned.json()["id"]
    refused = await async_client.post(
        f"{TAFS}/{own_id}/check", headers=world.h(world.owner), json={"revision": 1}
    )
    assert refused.status_code == 403, refused.text
    assert "did not draft" in refused.json()["detail"]
    row = await db_async.scalar(select(Taf).where(Taf.id == draft["id"]))
    assert row is not None
    assert row.status == TafStatus.DRAFT.value


async def test_checker_cannot_issue_what_they_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _require_review(db_async, world)
    draft = await _draft(async_client, world)
    # The owner checks (not the drafter), then tries to issue it too.
    checked = await async_client.post(
        f"{TAFS}/{draft['id']}/check",
        headers=world.h(world.owner),
        json={"revision": 1},
    )
    assert checked.status_code == 200, checked.text
    refused = await async_client.post(
        f"{TAFS}/{draft['id']}/issue", headers=world.h(world.owner)
    )
    assert refused.status_code == 403, refused.text
    assert "did not check" in refused.json()["detail"]
    assert (await _issue(async_client, world, draft["id"])).status_code == 200


async def test_cannot_issue_an_unchecked_draft(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    refused = await _issue(async_client, world, draft["id"])
    assert refused.status_code == 409, refused.text


async def test_issue_key_is_separate_from_check_and_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    # The checker bundle has no issue key; the plain member no key at all.
    assert (
        await async_client.post(
            f"{TAFS}/{draft['id']}/issue", headers=world.h(world.checker)
        )
    ).status_code == 403
    assert (
        await async_client.post(
            f"{TAFS}/{draft['id']}/issue", headers=world.h(world.plain)
        )
    ).status_code == 403
    # The forecaster bundle has no check key.
    again = await _draft(async_client, world)
    refused = await async_client.post(
        f"{TAFS}/{again['id']}/check",
        headers=world.h(world.other_forecaster),
        json={"revision": 1},
    )
    assert refused.status_code == 403, refused.text


async def test_only_the_drafter_edits_and_a_stale_revision_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{TAFS}/{draft['id']}"
    other = await async_client.put(
        url, headers=world.h(world.other_forecaster), json=_body()
    )
    assert other.status_code == 403, other.text
    edited = await async_client.put(
        url, headers=world.h(world.forecaster), json=_body()
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["revision"] == 2
    stale = await _check(async_client, world, draft["id"], revision=1)
    assert stale.status_code == 409, stale.text
    assert (
        await _check(async_client, world, draft["id"], revision=2)
    ).status_code == 200
    # Once checked, a draft edit is a 409.
    late = await async_client.put(url, headers=world.h(world.forecaster), json=_body())
    assert late.status_code == 409, late.text


async def test_a_field_that_was_not_stored_yet_is_no_change() -> None:
    body = _body()
    now = {"valid_from": utc_now(), "valid_to": utc_now()}
    forecast = TafForecast.model_validate(body["forecast"]).model_dump(mode="json")
    older = copy.deepcopy(forecast)
    del older["base"]["vertical_visibility_ft"]
    old, new = Taf(forecast=older, **now), Taf(forecast=forecast, **now)
    assert service_taf.delta_against(old, new) == {"changed": []}
    new.forecast = copy.deepcopy(forecast) | {"changes": []}
    assert service_taf.delta_against(old, new) == {"changed": ["changes"]}
    # One that the form refuses today is still compared.
    old.forecast = {"base": {}, "changes": []}
    assert service_taf.delta_against(old, new) == {"changed": ["base"]}


async def test_amd_supersedes_the_issued_taf_and_records_the_delta(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    refused = await async_client.post(
        f"{TAFS}/{original}/amend", headers=world.h(world.checker), json={"reason": "x"}
    )
    assert refused.status_code == 403, refused.text

    made = await async_client.post(
        f"{TAFS}/{original}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "Thunderstorm now forecast"},
    )
    assert made.status_code == 201, made.text
    amd = made.json()
    assert amd["message_type"] == "AMD"
    assert amd["status"] == "draft"
    assert amd["supersedes_id"] == original
    assert amd["reason"] == "Thunderstorm now forecast"
    assert amd["text"].startswith("TAF AMD TGPY ")

    # One open amendment per TAF.
    second = await async_client.post(
        f"{TAFS}/{original}/amend",
        headers=world.h(world.forecaster),
        json={"reason": "again"},
    )
    assert second.status_code == 409, second.text

    changed = _body()
    changed["valid_from"] = amd["valid_from"]
    changed["valid_to"] = amd["valid_to"]
    changed["forecast"]["base"]["visibility_m"] = 3000
    edit = await async_client.put(
        f"{TAFS}/{amd['id']}", headers=world.h(world.forecaster), json=changed
    )
    assert edit.status_code == 200, edit.text
    # The AMD goes through the same two-person rule.
    assert (await _check(async_client, world, amd["id"], revision=2)).status_code == 200
    issued = await _issue(async_client, world, amd["id"])
    assert issued.status_code == 200, issued.text
    assert issued.json()["delta"] == {"changed": ["base"]}

    old = await async_client.get(
        f"{TAFS}/{original}", headers=world.h(world.forecaster)
    )
    assert old.json()["status"] == "superseded"
    # Cancelling or amending a superseded TAF is refused.
    again = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "late"},
    )
    assert again.status_code == 409, again.text


async def test_discarding_an_amendment_draft_frees_the_taf_for_another(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    url = f"{TAFS}/{original}/amend"
    amd = (
        await async_client.post(
            url, headers=world.h(world.forecaster), json={"reason": "first"}
        )
    ).json()
    other = await async_client.post(
        f"{TAFS}/{amd['id']}/discard", headers=world.h(world.other_forecaster)
    )
    assert other.status_code == 403, other.text
    gone = await async_client.post(
        f"{TAFS}/{amd['id']}/discard", headers=world.h(world.forecaster)
    )
    assert gone.status_code == 200
    assert gone.json()["status"] == "discarded"
    again = await async_client.post(
        url, headers=world.h(world.forecaster), json={"reason": "second"}
    )
    assert again.status_code == 201, again.text


async def test_cnl_cancels_an_issued_taf_and_is_archived(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    refused = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.checker),
        json={"reason": "No longer needed"},
    )
    assert refused.status_code == 403, refused.text
    cancelled = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "Aerodrome closed"},
    )
    assert cancelled.status_code == 201, cancelled.text
    cnl = cancelled.json()
    assert cnl["message_type"] == "CNL"
    assert cnl["status"] == "issued"
    assert cnl["supersedes_id"] == original
    assert cnl["reason"] == "Aerodrome closed"
    assert cnl["issued_by"] == str(world.forecaster.id)
    assert " CNL=" in cnl["text"]
    assert cnl["text"].startswith("TAF AMD TGPY ")

    old = await async_client.get(
        f"{TAFS}/{original}", headers=world.h(world.forecaster)
    )
    assert old.json()["status"] == "cancelled"
    # Both messages stay in the archive.
    listed = await async_client.get(
        TAFS, headers=world.h(world.forecaster), params={"aerodrome": "TGPY"}
    )
    kinds = sorted(row["message_type"] for row in listed.json()["data"])
    assert kinds == ["CNL", "TAF"]
    only_cnl = await async_client.get(
        TAFS, headers=world.h(world.forecaster), params={"message_type": "CNL"}
    )
    assert only_cnl.json()["count"] == 1
    again = await async_client.post(
        f"{TAFS}/{original}/cancel",
        headers=world.h(world.forecaster),
        json={"reason": "x"},
    )
    assert again.status_code == 409, again.text


async def test_a_draft_cannot_be_cancelled_or_amended(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    for step in ("cancel", "amend"):
        refused = await async_client.post(
            f"{TAFS}/{draft['id']}/{step}",
            headers=world.h(world.forecaster),
            json={"reason": "x"},
        )
        assert refused.status_code == 409, refused.text


async def test_validation_refuses_bad_forecasts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    h = world.h(world.forecaster)
    start = _routine_start()

    def times(hours: int) -> dict[str, str]:
        return {
            "valid_from": start.isoformat() + "Z",
            "valid_to": (start + timedelta(hours=hours)).isoformat() + "Z",
        }

    for changes in (
        times(3),  # under 6 hours
        times(31),  # over 30 hours
        {
            "valid_from": start.replace(tzinfo=None).isoformat(),
            "valid_to": "2030-01-01T00:00:00",
        },
        {"aerodrome": "TG1Y"},
        {"forecast": {"base": {"wind_speed_kt": 10}, "changes": []}},  # no visibility
        {"forecast": {"base": {"visibility_m": 9999}, "changes": []}},  # no wind
        {
            "forecast": {
                "base": {"wind_speed_kt": 10, "cavok": True, "visibility_m": 5000}
            }
        },
        {
            "forecast": {
                "base": {
                    "wind_speed_kt": 10,
                    "visibility_m": 9999,
                    "weather": ["rain, heavy"],
                }
            }
        },
        {
            "forecast": {
                "base": {
                    "wind_speed_kt": 10,
                    "visibility_m": 9999,
                    "clouds": [{"amount": "FEW", "height_ft": 2050}],
                }
            }
        },
    ):
        response = await async_client.post(TAFS, headers=h, json=_body(**changes))
        assert response.status_code == 422, (changes, response.text)

    # The page refuses the same ones (taf.test.ts in gaa-admin).
    bad = "CNL NIL RAIN TEMPO VC SH -SH VCFZ MI -NSW - TSRAGRSNGS"
    for code in bad.split():
        odd = _body()
        odd["forecast"]["base"]["weather"] = [code]
        refused = await async_client.post(TAFS, headers=h, json=odd)
        assert refused.status_code == 422, (code, refused.text)
        assert "Present weather is a coded group" in refused.text

    outside = _body()
    outside["forecast"]["changes"][0]["to_time"] = (
        start + timedelta(hours=40)
    ).isoformat() + "Z"
    assert (await async_client.post(TAFS, headers=h, json=outside)).status_code == 422
    ended = _body(
        valid_from=(utc_now() - timedelta(hours=40)).isoformat() + "Z",
        valid_to=(utc_now() - timedelta(hours=10)).isoformat() + "Z",
    )
    ended["forecast"]["changes"] = []
    assert (await async_client.post(TAFS, headers=h, json=ended)).status_code == 422


async def test_the_weather_groups_a_forecaster_writes_are_accepted() -> None:
    """The page accepts the same ones (taf.test.ts in gaa-admin)."""
    codes = "-RA SHRA +TSRA -TSRAGR TS VCSH VCTS BR HZ FG BCFG MIFG DZ RADZ SQ FC"
    begins = datetime(2026, 12, 18, 12, tzinfo=UTC)
    for code in [*codes.split(), "NSW", "NSC"]:
        base = {"wind_speed_kt": 10, "visibility_m": 4000, "weather": [code]}
        taf = TafUpdate.model_validate(
            {
                "aerodrome": "TGPY",
                "valid_from": begins,
                "valid_to": begins + timedelta(hours=24),
                "forecast": {"base": base, "changes": []},
            }
        )
        assert taf.forecast.base.weather == [code]


async def test_another_organisation_cannot_see_a_taf(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    draft = await _draft(async_client, world)
    response = await async_client.get(
        f"{TAFS}/{draft['id']}", headers=other.h(other.forecaster)
    )
    assert response.status_code == 404, response.text
    listed = await async_client.get(TAFS, headers=other.h(other.forecaster))
    assert listed.json()["count"] == 0


async def test_access_is_refused_without_a_key_or_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    assert (
        await async_client.get(TAFS, headers=world.h(world.plain))
    ).status_code == 403
    assert (await async_client.get(TAFS)).status_code in {401, 403}


async def test_database_refuses_unsigned_drafts_and_unchecked_issues(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    checker_id = world.checker.id
    row = await db_async.scalar(select(Taf).where(Taf.id == draft["id"]))
    assert row is not None
    row.checked_by = checker_id
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()
    row = await db_async.scalar(select(Taf).where(Taf.id == draft["id"]))
    assert row is not None
    row.status = TafStatus.ISSUED.value
    row.issued_by = checker_id
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


def test_transition_table_has_no_way_back() -> None:
    table = transitions.TAF_TRANSITIONS
    assert table["draft"] == {"checked", "discarded"}
    assert table["checked"] == {"issued", "discarded"}
    assert table["issued"] == {"cancelled", "superseded"}
    for terminal in ("cancelled", "superseded", "discarded"):
        assert table[terminal] == frozenset()
    assert set(table) == {s.value for s in TafStatus}


def test_every_bundle_that_can_issue_a_taf_can_cancel_and_amend() -> None:
    for key, bundle in ROLE_BUNDLES.items():
        if "aviationmet.tafs.issue" in bundle:
            assert "aviationmet.tafs.cancel" in bundle, key
            assert "aviationmet.tafs.amend" in bundle, key
        if "aviationmet.tafs.check" in bundle:
            assert "aviationmet.tafs.issue" not in bundle, key


async def test_a_cnl_can_be_neither_amended_nor_cancelled_and_has_no_lead_time(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    cnl = (
        await async_client.post(
            f"{TAFS}/{original}/cancel",
            headers=world.h(world.forecaster),
            json={"reason": "Withdrawn"},
        )
    ).json()
    assert cnl["lead_time_minutes"] is None
    for step in ("amend", "cancel"):
        refused = await async_client.post(
            f"{TAFS}/{cnl['id']}/{step}",
            headers=world.h(world.forecaster),
            json={"reason": "x"},
        )
        assert refused.status_code == 409, refused.text


async def test_an_amendment_cannot_extend_past_the_original(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    amd = (
        await async_client.post(
            f"{TAFS}/{original}/amend",
            headers=world.h(world.forecaster),
            json={"reason": "Extend"},
        )
    ).json()
    longer = _body()
    longer["valid_from"] = amd["valid_from"]
    longer["valid_to"] = (
        datetime.fromisoformat(amd["valid_to"]) + timedelta(hours=1)
    ).isoformat()
    refused = await async_client.put(
        f"{TAFS}/{amd['id']}", headers=world.h(world.forecaster), json=longer
    )
    assert refused.status_code == 422, refused.text


async def test_database_refuses_a_checked_taf_without_a_checker(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    row = await db_async.scalar(select(Taf).where(Taf.id == draft["id"]))
    assert row is not None
    row.status = TafStatus.ISSUED.value
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()


def _window(start: datetime, hours: int = 24) -> dict[str, Any]:
    return {
        "forecast": {**_body()["forecast"], "changes": []},
        "valid_from": start.isoformat() + "Z",
        "valid_to": (start + timedelta(hours=hours)).isoformat() + "Z",
    }


async def test_check_refuses_a_start_hour_off_the_routine_schedule(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    # Valid as a draft (24 h, in the future) but 03Z is not a TAF start.
    start = _routine_start() + timedelta(hours=3)
    draft = await _draft(async_client, world, **_window(start))
    refused = await _check(async_client, world, draft["id"])
    assert refused.status_code == 422, refused.text
    assert "00, 06, 12 or 18Z" in refused.text
    # Minutes past the hour are refused too.
    odd = await _draft(
        async_client, world, **_window(_routine_start() + timedelta(minutes=30))
    )
    assert (await _check(async_client, world, odd["id"])).status_code == 422


async def test_check_refuses_a_period_that_is_not_24_hours(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for hours in (6, 12, 30):
        body = _body(**_window(_routine_start(), hours))
        made = await async_client.post(
            TAFS, headers=world.h(world.forecaster), json=body
        )
        assert made.status_code == 201, made.text
        refused = await _check(async_client, world, made.json()["id"])
        assert refused.status_code == 422, refused.text
        assert "24 hours" in refused.text


async def test_an_amd_keeps_the_original_validity_end(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    amd = (
        await async_client.post(
            f"{TAFS}/{original}/amend",
            headers=world.h(world.forecaster),
            json={"reason": "Wind change"},
        )
    ).json()
    # The AMD starts mid-period (not on a routine hour) and is still accepted.
    assert (await _check(async_client, world, amd["id"])).status_code == 200


async def test_an_amd_with_a_moved_validity_end_is_refused_at_check(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    amd = (
        await async_client.post(
            f"{TAFS}/{original}/amend",
            headers=world.h(world.forecaster),
            json={"reason": "Wind change"},
        )
    ).json()
    shorter = _body()
    shorter["valid_from"] = amd["valid_from"]
    shorter["valid_to"] = (
        datetime.fromisoformat(amd["valid_to"]) - timedelta(hours=2)
    ).isoformat()
    shorter["forecast"]["changes"] = []
    edit = await async_client.put(
        f"{TAFS}/{amd['id']}", headers=world.h(world.forecaster), json=shorter
    )
    assert edit.status_code == 200, edit.text
    refused = await _check(async_client, world, amd["id"], revision=2)
    assert refused.status_code == 422, refused.text
    assert "validity end" in refused.text


async def test_next_window_names_the_next_issue_and_validity(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    response = await async_client.get(
        f"{TAFS}/next-window", headers=world.h(world.checker)
    )
    assert response.status_code == 200, response.text
    window = response.json()
    start = datetime.fromisoformat(window["valid_from"])
    issue = datetime.fromisoformat(window["issue_at"])
    assert start.hour in (0, 6, 12, 18)
    # Nothing chosen: accepted from two hours before (the fixture opens it), due by one.
    assert start - issue == timedelta(hours=1)
    assert datetime.fromisoformat(window["issue_from"]) < issue
    assert datetime.fromisoformat(window["valid_to"]) - start == timedelta(hours=24)
    assert issue.replace(tzinfo=None) >= utc_now() - timedelta(minutes=1)


@pytest.mark.parametrize(
    ("now", "issue_at", "valid_from"),
    [
        ("2026-12-16T09:59:00", "2026-12-16T10:00:00", "2026-12-16T12:00:00"),
        ("2026-12-16T10:00:00", "2026-12-16T10:00:00", "2026-12-16T12:00:00"),
        ("2026-12-16T10:01:00", "2026-12-16T16:00:00", "2026-12-16T18:00:00"),
        ("2026-12-16T21:00:00", "2026-12-16T22:00:00", "2026-12-17T00:00:00"),
        ("2026-12-16T23:00:00", "2026-12-17T04:00:00", "2026-12-17T06:00:00"),
    ],
)
def test_next_window_arithmetic(now: str, issue_at: str, valid_from: str) -> None:
    from datetime import UTC

    from src.aviationmet.taf_schedule import TafIssueTime, next_window

    window = next_window(
        datetime.fromisoformat(now).replace(tzinfo=UTC), TafIssueTime.TWO_HOURS
    )
    assert window["issue_from"] == window["issue_at"]
    assert window["issue_at"].replace(tzinfo=None).isoformat() == issue_at
    assert window["valid_from"].replace(tzinfo=None).isoformat() == valid_from


def test_next_window_reads_a_time_without_a_zone_as_utc(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The routes give a naive UTC time, and the computer can stand in Grenada."""
    import time

    from src.aviationmet.taf_schedule import TafIssueTime, next_window

    try:
        monkeypatch.setenv("TZ", "America/Grenada")
        time.tzset()
        window = next_window(
            datetime.fromisoformat("2026-12-23T01:16:00"), TafIssueTime.TWO_HOURS
        )
    finally:
        monkeypatch.undo()
        time.tzset()
    assert window["issue_at"].isoformat() == "2026-12-23T04:00:00+00:00"
    assert window["valid_from"].isoformat() == "2026-12-23T06:00:00+00:00"


# --- coding findings (#4102) ----------------------------------------------------------


async def test_a_sound_draft_has_no_findings_and_a_weak_group_is_named(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    sound = await _draft(async_client, world)
    assert sound["findings"] == []
    body = _body()
    tempo = body["forecast"]["changes"][0]
    tempo.update({"visibility_m": None, "weather": []})
    # The main forecast has CB already: this group adds nothing significant.
    tempo["clouds"] = [{"amount": "SCT", "height_ft": 1800, "cloud_type": "CB"}]
    body["forecast"]["base"]["wind_direction_deg"] = 95
    weak = await _draft(async_client, world, forecast=body["forecast"])
    found = {(f["severity"], f["code"], f["group"]) for f in weak["findings"]}
    start = datetime.fromisoformat(body["valid_from"]) + timedelta(hours=2)
    period = f"{start:%d%H}/{start + timedelta(hours=3):%d%H}"
    wind = next(group for group in weak["text"].split() if group.startswith("095"))
    assert found == {
        ("error", "wind_direction", wind),
        ("warning", "taf_change_criteria", f"TEMPO {period}"),
    }


async def test_a_group_may_begin_in_the_hour_an_amendment_begins() -> None:
    """An amendment begins now, 1437 UTC; its text says hour 14, and so may a TEMPO."""
    begins = datetime(2026, 12, 18, 14, 37, tzinfo=UTC)

    def amended(indicator: str, start: datetime) -> TafUpdate:
        ends = None if indicator == "FM" else datetime(2026, 12, 18, 16, tzinfo=UTC)
        change = {"indicator": indicator, "from_time": start, "to_time": ends}
        return TafUpdate.model_validate(
            {
                "aerodrome": "TGPY",
                "valid_from": begins,
                "valid_to": datetime(2026, 12, 19, 6, tzinfo=UTC),
                "forecast": {
                    "base": {"wind_speed_kt": 10, "visibility_m": 9999},
                    "changes": [{**change, "weather": ["NSW"]}],
                },
            }
        )

    assert amended("TEMPO", begins.replace(minute=0)).forecast.changes
    assert amended("FM", begins).forecast.changes
    for indicator, start, reason in (
        ("TEMPO", begins.replace(hour=13, minute=0), "inside the TAF's validity"),
        ("TEMPO", begins, "whole hours"),
        ("FM", begins.replace(minute=0), "inside the TAF's validity"),
        # It would change nothing, and no reader accepts it.
        ("FM", datetime(2026, 12, 19, 6, tzinfo=UTC), "inside the TAF's validity"),
    ):
        with pytest.raises(ValidationError, match=reason):
            amended(indicator, start)


async def test_whole_hours_are_whole_hours_utc() -> None:
    """The text gives UTC hours: a zone half an hour out would move the group."""

    def tempo(offset: timedelta) -> TafUpdate:
        zone = timezone(offset)
        return TafUpdate.model_validate(
            {
                "aerodrome": "TGPY",
                "valid_from": datetime(2026, 12, 18, 6, tzinfo=UTC),
                "valid_to": datetime(2026, 12, 19, 6, tzinfo=UTC),
                "forecast": {
                    "base": {"wind_speed_kt": 10, "visibility_m": 9999},
                    "changes": [
                        {
                            "indicator": "TEMPO",
                            "from_time": datetime(2026, 12, 18, 15, tzinfo=zone),
                            "to_time": datetime(2026, 12, 18, 17, tzinfo=zone),
                            "weather": ["NSW"],
                        }
                    ],
                },
            }
        )

    assert tempo(timedelta(hours=-4)).forecast.changes
    with pytest.raises(ValidationError, match="whole hours"):
        tempo(timedelta(hours=5, minutes=30))


async def test_a_fault_in_the_rules_is_a_finding_not_a_failed_request(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken(_kind: object, _aerodrome: object, text: str, **_: object) -> None:
        raise RuntimeError(text)

    monkeypatch.setattr("src.aviationmet.service_taf.validate_aviation", broken)
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert [f["code"] for f in draft["findings"]] == ["check_failed"]
    logged = [m for m in caplog.messages if "coding check failed" in m]
    assert f"TAF {draft['id']} coding check failed at test_taf.py:" in logged[0]
    assert draft["text"].split("Z ")[1] not in caplog.text
    path, headers = f"{TAFS}/{draft['id']}", world.h(world.forecaster)
    listed = await async_client.get(TAFS, headers=headers)
    assert listed.status_code == 200, listed.text
    assert [f["code"] for f in listed.json()["data"][0]["findings"]] == ["check_failed"]
    checked = await _check(async_client, world, draft["id"])
    assert checked.status_code == 200, checked.text
    assert [f["code"] for f in checked.json()["findings"]] == ["check_failed"]
    assert (await _issue(async_client, world, draft["id"])).status_code == 200
    amended = await async_client.post(
        f"{path}/amend", headers=headers, json={"reason": "Rain"}
    )
    assert amended.status_code == 201, amended.text
    cancelled = await async_client.post(
        f"{path}/cancel", headers=headers, json={"reason": "Aerodrome closed"}
    )
    assert cancelled.status_code == 201, cancelled.text


@pytest.mark.parametrize(
    ("valid_from", "text"),
    [
        ("2026-12-18T00:00", "1800/1824"),
        ("2026-12-18T06:00", "1806/1906"),
        ("2026-12-31T00:00", "3100/3124"),
    ],
)
async def test_a_period_that_ends_at_midnight_is_written_with_hour_24(
    valid_from: str, text: str
) -> None:
    start = datetime.fromisoformat(valid_from)
    forecast = _body()["forecast"]
    midnight = (start + timedelta(days=1)).replace(hour=0)
    forecast["changes"][0].update(
        {
            "from_time": (midnight - timedelta(hours=3)).isoformat() + "Z",
            "to_time": midnight.isoformat() + "Z",
        }
    )
    taf = Taf(
        message_type="TAF",
        aerodrome="TGPY",
        valid_from=start,
        valid_to=start + timedelta(hours=24),
        forecast=forecast,
    )
    written = render_taf(taf, now=start - timedelta(hours=2))
    assert f"Z {text} " in written
    assert f"TEMPO {start:%d}21/{start:%d}24 " in written
