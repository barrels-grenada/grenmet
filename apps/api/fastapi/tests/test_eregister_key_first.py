"""eRegister ``/org`` routes check their key before the register or the request (#4346).

The key used to be checked in the handler body, after the register session opened
and the request was validated, so a caller without the key saw 503 while the register
was down and 422 for a bad request. Now the key is a dependency declared first: a
caller without it is refused with 403 whatever the register or the request, and a
caller who holds it (the ``gms-lead`` role, a superuser) still reaches the register.
"""

from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.permissions import LATE_BUNDLE_KEYS
from src.auth.utils import create_access_token
from src.eregister import database
from tests.factories import make_role_with_permission, make_user

API = "/api/v1/eregister/org"
STATION = "78958"


@dataclass(frozen=True)
class Route:
    method: str
    path: str
    key: str
    params: dict[str, str] = field(default_factory=dict)
    body: dict[str, Any] | None = None
    #: A request FastAPI refuses with 422 before the handler runs.
    invalid: dict[str, Any] = field(default_factory=dict)


#: Every eRegister ``/org`` route.
ROUTES: tuple[Route, ...] = (
    Route(
        "GET",
        "/qms-metrics",
        "eregister.qms.read",
        invalid={"params": {"start": "not-a-day"}},
    ),
    Route(
        "GET",
        "/missing-hours",
        "eregister.missing_hours.read",
        params={"station_id": STATION, "start": "2026-12-01", "end": "2026-12-02"},
        invalid={"params": {}},
    ),
    Route(
        "POST",
        "/missing-hours/recover",
        "eregister.missing_hours.recover",
        body={"station_id": STATION, "hour": "2026-12-01T06:00:00Z"},
        invalid={"json": {}},
    ),
    Route(
        "GET",
        "/qc-limits",
        "eregister.qc_limits.read",
        invalid={"params": {"station_id": "bad id"}},
    ),
    Route(
        "PUT",
        "/qc-limits/air_temperature",
        "eregister.qc_limits.set",
        body=dict.fromkeys(
            (
                "range_min",
                "range_max",
                "max_step",
                "step_window_minutes",
                "stuck_count",
                "spike_window",
                "spike_sigma",
            )
        ),
        invalid={"json": {"range_min": "warm"}},
    ),
    Route(
        "GET",
        "/qc-flags",
        "eregister.qc_limits.read",
        invalid={"params": {"limit": "0"}},
    ),
)
IDS = [f"{route.method} {route.path}" for route in ROUTES]


@pytest.fixture
def register_down(monkeypatch: pytest.MonkeyPatch) -> None:
    """The separate register database is not configured (as in CI)."""
    monkeypatch.setattr(database, "create_session", lambda: None)


async def _headers(
    db: AsyncSession, *keys: str, superuser: bool = False
) -> dict[str, str]:
    user = await make_user(db, superuser=superuser)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


async def _call(
    client: httpx.AsyncClient,
    route: Route,
    headers: dict[str, str],
    request: dict[str, Any] | None = None,
) -> httpx.Response:
    sent: dict[str, Any] = request if request is not None else {"params": route.params}
    if request is None and route.body is not None:
        sent["json"] = route.body
    return await client.request(
        route.method,
        f"{API}{route.path}",
        headers=headers,
        params=sent.get("params"),
        json=sent.get("json"),
    )


def test_gms_lead_holds_every_key_these_routes_need() -> None:
    """The role that used these routes before keeps them: nobody loses access."""
    held = {key for role, key in LATE_BUNDLE_KEYS if role == "gms-lead"}
    assert {route.key for route in ROUTES} <= held


@pytest.mark.usefixtures("register_down")
@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_a_caller_without_the_key_is_refused_before_the_register_opens(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    route: Route,
) -> None:
    others = [other.key for other in ROUTES if other.key != route.key]
    for keys in ((), tuple(others)):
        headers = await _headers(db_async, *keys)
        response = await _call(async_client, route, headers)
        assert response.status_code == 403, response.text


@pytest.mark.usefixtures("register_down")
@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_a_caller_without_the_key_is_refused_before_validation(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    route: Route,
) -> None:
    headers = await _headers(db_async)
    response = await _call(async_client, route, headers, route.invalid)
    assert response.status_code == 403, response.text


@pytest.mark.usefixtures("register_down")
@pytest.mark.parametrize("route", ROUTES, ids=IDS)
@pytest.mark.parametrize("holder", ["role", "superuser"])
async def test_a_key_holder_still_reaches_the_register(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    route: Route,
    holder: str,
) -> None:
    """Past the key the route opens the register; it is down here, so 503."""
    if holder == "role":
        headers = await _headers(db_async, route.key)
    else:
        headers = await _headers(db_async, superuser=True)
    response = await _call(async_client, route, headers)
    assert response.status_code == 503, response.text


@pytest.mark.no_db_reset
@pytest.mark.usefixtures("register_down")
@pytest.mark.parametrize("route", ROUTES, ids=IDS)
async def test_signed_out_is_401(
    async_client: httpx.AsyncClient,
    route: Route,
) -> None:
    response = await _call(async_client, route, {})
    assert response.status_code == 401, response.text
