"""QC limits routes (#1310 slice 2): list, set, audit, flags and permissions."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.permissions import DOMAINS, LATE_BUNDLE_KEYS
from src.auth.utils import create_access_token
from src.eregister import store
from src.eregister.dependencies import get_session
from src.main import app
from tests import test_eregister_send as send_tests
from tests.factories import make_role_with_permission, make_user

send_client = send_tests.send_client

Client = tuple[httpx.AsyncClient, User]
LIST = "/api/v1/eregister/org/qc-limits"
FLAGS = "/api/v1/eregister/org/qc-flags"
READ = "eregister.qc_limits.read"
SET = "eregister.qc_limits.set"

GOOD: dict[str, Any] = {
    "range_min": -5,
    "range_max": 45,
    "max_step": 3,
    "step_window_minutes": 15,
    "stuck_count": 4,
    "spike_window": 6,
    "spike_sigma": 3,
}
OFF: dict[str, Any] = dict.fromkeys(GOOD)


def put_url(element: str = "air_temperature") -> str:
    return f"{LIST}/{element}"


async def _grant(db: AsyncSession, *keys: str) -> dict[str, str]:
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    user.roles = [role]
    await db.commit()
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


def test_keys_are_registered_and_only_gms_lead_gets_them() -> None:
    known = {p.key for domain in DOMAINS for p in domain.permissions}
    assert {READ, SET} <= known
    assert ("gms-lead", READ) in LATE_BUNDLE_KEYS
    assert ("gms-lead", SET) in LATE_BUNDLE_KEYS
    assert {r for r, k in LATE_BUNDLE_KEYS if k in (READ, SET)} == {"gms-lead"}


async def test_empty_list_then_set_then_list(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    assert (await client.get(LIST, headers=headers)).json() == {"limits": []}
    saved = await client.put(put_url(), json={**GOOD}, headers=headers)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["station_id"] is None
    assert body["element"] == "air_temperature"
    assert body["range_max"] == 45
    assert saved.headers["cache-control"] == "no-store"
    listed = (await client.get(LIST, headers=headers)).json()["limits"]
    assert [(r["station_id"], r["element"]) for r in listed] == [
        (None, "air_temperature")
    ]


async def test_setting_again_replaces_and_null_turns_a_check_off(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    await client.put(put_url(), json={**GOOD}, headers=headers)
    again = await client.put(
        put_url(), json={**OFF, "range_min": 0, "range_max": 40}, headers=headers
    )
    assert again.status_code == 200
    listed = (await client.get(LIST, headers=headers)).json()["limits"]
    assert len(listed) == 1
    assert listed[0]["range_min"] == 0
    assert listed[0]["max_step"] is None
    assert listed[0]["spike_sigma"] is None


async def test_station_override_is_separate_and_filterable(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    await client.put(put_url(), json={**GOOD}, headers=headers)
    over = await client.put(
        put_url(),
        json={**GOOD, "range_max": 40, "station_id": "78958"},
        headers=headers,
    )
    assert over.status_code == 200, over.text
    assert over.json()["station_id"] == "78958"
    everything = (await client.get(LIST, headers=headers)).json()["limits"]
    assert len(everything) == 2
    only = (
        await client.get(LIST, params={"station_id": "78958"}, headers=headers)
    ).json()
    # A station filter shows that station's rows and the defaults it falls back to.
    assert {r["station_id"] for r in only["limits"]} == {None, "78958"}
    default = next(r for r in everything if r["station_id"] is None)
    assert default["range_max"] == 45


async def test_unknown_station_is_404(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, SET)
    response = await client.put(
        put_url(), json={**GOOD, "station_id": "99999"}, headers=headers
    )
    assert response.status_code == 404


@pytest.mark.parametrize(
    "patch",
    [
        {"range_min": 50, "range_max": 10},
        {"range_min": float("1e9")},
        {"max_step": 0, "step_window_minutes": 10},
        {"max_step": -1, "step_window_minutes": 10},
        {"max_step": 3, "step_window_minutes": None},
        {"max_step": None, "step_window_minutes": 15},
        {"max_step": 3, "step_window_minutes": 0},
        {"max_step": 3, "step_window_minutes": 100000},
        {"stuck_count": 1},
        {"stuck_count": 5000},
        {"spike_window": 2},
        {"spike_window": 6, "spike_sigma": None},
        {"spike_window": None, "spike_sigma": 3},
        {"spike_sigma": 0},
        {"spike_sigma": -2},
        {"range_min": "abc"},
    ],
)
async def test_bad_limits_are_refused(
    send_client: Client, db_async: AsyncSession, patch: dict[str, Any]
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    response = await client.put(put_url(), json={**GOOD, **patch}, headers=headers)
    assert response.status_code == 422, response.text
    assert (await client.get(LIST, headers=headers)).json() == {"limits": []}


async def test_missing_keys_and_extra_keys_are_refused(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, SET)
    assert (await client.put(put_url(), json={}, headers=headers)).status_code == 422
    extra = await client.put(put_url(), json={**GOOD, "other": 1}, headers=headers)
    assert extra.status_code == 422


@pytest.mark.parametrize("element", ["bad element", "x" * 80, "a;b"])
async def test_bad_element_is_refused(
    send_client: Client, db_async: AsyncSession, element: str
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, SET)
    response = await client.put(put_url(element), json={**GOOD}, headers=headers)
    assert response.status_code in (404, 422)


async def test_each_action_needs_its_own_key(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    reader = await _grant(db_async, READ)
    setter = await _grant(db_async, SET)
    assert (await client.get(LIST, headers=reader)).status_code == 200
    assert (await client.put(put_url(), json=GOOD, headers=reader)).status_code == 403
    assert (await client.get(LIST, headers=setter)).status_code == 403
    assert (await client.get(FLAGS, headers=setter)).status_code == 403
    assert (await client.put(put_url(), json=GOOD, headers=setter)).status_code == 200
    other = await _grant(db_async, "eregister.stations.manage", "eregister.qc")
    assert (await client.get(LIST, headers=other)).status_code == 403
    assert (await client.put(put_url(), json=GOOD, headers=other)).status_code == 403


async def test_needs_sign_in(send_client: Client) -> None:
    client, _ = send_client
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert (await client.get(LIST)).status_code == 401
    assert (await client.put(put_url(), json=GOOD)).status_code == 401


async def test_every_write_is_audited(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, SET)
    await client.put(put_url(), json={**GOOD}, headers=headers)
    await client.put(put_url(), json={**GOOD, "range_max": 44}, headers=headers)
    await client.put(put_url(), json={**GOOD, "station_id": "78958"}, headers=headers)
    await client.put(
        put_url(), json={**GOOD, "range_min": 9, "range_max": 1}, headers=headers
    )
    db_async.expire_all()
    entries = (
        await db_async.execute(
            text(
                "SELECT entity_id, action FROM audit_entry"
                " WHERE entity_type = 'eregister_qc_limits' ORDER BY created_at"
            )
        )
    ).all()
    assert [(e[0], e[1]) for e in entries] == [
        ("*:air_temperature", "create"),
        ("*:air_temperature", "update"),
        ("78958:air_temperature", "create"),
    ]


async def test_flags_route_lists_only_flagged_values(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    await client.put(put_url(), json={**OFF, "range_max": 30}, headers=headers)
    base = datetime(2026, 12, 16, 12, 0, tzinfo=UTC)
    async with asynccontextmanager(app.dependency_overrides[get_session])() as register:
        for hour, value in enumerate((20.0, 55.0, 21.0)):
            await store.upsert_observation(
                register,
                station_id="78958",
                element="air_temperature",
                valid_time_utc=base + timedelta(hours=hour),
                source="test",
                value=value,
                unit="degC",
            )
    body = (await client.get(FLAGS, headers=headers)).json()
    assert [(o["value"], o["qc_flags"]) for o in body["observations"]] == [
        (55.0, ["out_of_range"])
    ]
    assert body["observations"][0]["station_id"] == "78958"
    other = await client.get(FLAGS, params={"element": "pressure"}, headers=headers)
    assert other.json() == {"observations": []}
    bad = await client.get(FLAGS, params={"limit": 0}, headers=headers)
    assert bad.status_code == 422


RANGE_ONLY: dict[str, Any] = {**OFF, "range_min": 0, "range_max": 360}
STEP_PAIR: dict[str, Any] = {"max_step": 90, "step_window_minutes": 15}
SPIKE_PAIR: dict[str, Any] = {"spike_window": 6, "spike_sigma": 3}


@pytest.mark.parametrize(
    ("element", "patch", "named"),
    [
        ("wind_direction", {"stuck_count": 6}, "stuck check does"),
        ("wind_direction", SPIKE_PAIR, "spike check does"),
        ("precipitation", STEP_PAIR, "step check does"),
        ("precipitation", {"stuck_count": 6, **SPIKE_PAIR}, "stuck and spike checks"),
        ("wind_speed", STEP_PAIR, "step check does"),
        ("air_temp", {"stuck_count": 6}, "stuck check does"),
        ("max_temperature", STEP_PAIR, "step check does"),
        ("min_temperature", {"stuck_count": 6, **SPIKE_PAIR}, "stuck and spike checks"),
    ],
)
async def test_a_check_that_does_not_suit_the_element_is_refused(
    send_client: Client,
    db_async: AsyncSession,
    element: str,
    patch: dict[str, Any],
    named: str,
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, READ, SET)
    response = await client.put(
        put_url(element), json={**RANGE_ONLY, **patch}, headers=headers
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert named in detail
    assert element in detail
    assert (await client.get(LIST, headers=headers)).json() == {"limits": []}


@pytest.mark.parametrize(
    ("element", "patch"),
    [
        ("wind_direction", STEP_PAIR),
        ("precipitation", {}),
        ("max_temperature", {}),
        ("wind_speed", {}),
        ("station_pressure", {**STEP_PAIR, "stuck_count": 6, **SPIKE_PAIR}),
    ],
)
async def test_suitable_checks_are_saved(
    send_client: Client,
    db_async: AsyncSession,
    element: str,
    patch: dict[str, Any],
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, SET)
    response = await client.put(
        put_url(element), json={**RANGE_ONLY, **patch}, headers=headers
    )
    assert response.status_code == 200, response.text
