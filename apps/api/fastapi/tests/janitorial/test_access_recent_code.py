"""Changes to who sees janitorial records ask a superuser for a recent code (ADR-0070).

A building grant decides whose buildings a person sees and manages, and a contractor's
organisation whose members read its photos. A site's client and contractors are to do
the same for its records (#2926). All follow the rule of the other access writes: a superuser needs a
recent code on the console or GMS portal session. A janitorial manager who is not a
superuser is never asked (section 6), so daily work does not change.
"""

from datetime import UTC
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service
from src.auth.browser import csrf_token
from src.auth.config import auth_settings
from src.auth.step_up import StepUpRequiredError
from src.main import app
from src.utils.datetime import utc_now
from tests.auth.test_staff_actions_recent_code import STALE, _superuser_headers
from tests.auth.test_step_up import _needs_step_up, make_admin
from tests.auth.test_step_up import setup as setup
from tests.events.roles import user_with_role
from tests.factories import make_user
from tests.organisations.support import headers_for

pytestmark = pytest.mark.real_step_up

BASE = "/api/v1/janitorial"
Headers = dict[str, str]
Write = tuple[str, str, dict[str, Any] | None]

#: Each access write, and what it changes in ``Portal.state``.
WRITES: dict[str, dict[str, Any]] = {
    "give a building": {"buildings": [1, 2]},
    "take a building away": {"buildings": []},
    "link a contractor": {"organisations": {"CleanCo": "cleanco"}},
    "add a linked contractor": {
        "organisations": {"CleanCo": None, "Linked": "cleanco"}
    },
    "set a site's client": {"client": "cleanco"},
    "link a contractor to a site": {"serving": ["CleanCo"]},
}


class Portal:
    """The routes with real accounts and sessions: one grant, contractor and site."""

    def __init__(self, client: httpx.AsyncClient, manager: Headers, email: str) -> None:
        self.client = client
        self.manager = manager
        self.email = email
        self.writes: dict[str, Write] = {}

    async def _made(self, path: str, body: dict[str, Any]) -> Any:
        url = f"{BASE}/{path}"
        response = await self.client.post(url, json=body, headers=self.manager)
        assert response.status_code == 201, response.text
        return response.json()

    async def _read(self, path: str) -> Any:
        response = await self.client.get(f"{BASE}/{path}", headers=self.manager)
        assert response.status_code == 200, response.text
        return response.json()

    async def prepare(self) -> None:
        grant = (await self._made("grants", self._buildings(1)))[0]["id"]
        contractor = (await self._made("contractors", {"name": "CleanCo"}))["id"]
        site = await self._read("sites/1/links")
        link = {"organisationSlug": "cleanco"}
        self.writes = {
            "give a building": ("POST", "grants", self._buildings(1, 2)),
            "take a building away": ("POST", f"grants/{grant}/revoke", None),
            "link a contractor": (
                "PUT",
                f"contractors/{contractor}/organisation",
                {**link, "expectedRevision": 1},
            ),
            "add a linked contractor": (
                "POST",
                "contractors",
                {**link, "name": "Linked"},
            ),
            "set a site's client": (
                "PUT",
                "sites/1/client",
                {**link, "expectedRevision": site["revision"]},
            ),
            "link a contractor to a site": (
                "PUT",
                f"sites/1/contractors/{contractor}",
                {"startsOn": "2026-12-01"},
            ),
        }

    def _buildings(self, *ids: int) -> dict[str, Any]:
        return {"email": self.email, "buildingIds": list(ids)}

    async def write(self, name: str, headers: Headers) -> httpx.Response:
        method, path, body = self.writes[name]
        return await self.client.request(
            method, f"{BASE}/{path}", json=body, headers=headers
        )

    async def state(self) -> dict[str, Any]:
        people = await self._read("staff")
        links = await self._read("sites/1/links")
        return {
            "buildings": sorted(g["buildingId"] for g in await self._read("grants")),
            "organisations": {
                row["name"]: row["organisationSlug"] for row in people["contractors"]
            },
            "client": links["clientOrganisationSlug"],
            "serving": [row["contractorName"] for row in links["contractors"]],
        }


@pytest.fixture
async def portal(
    async_client: httpx.AsyncClient, db_async: AsyncSession, orgs: dict[str, str]
) -> Portal:
    assert orgs["cleanco"]  # migrates both databases and opens the main one
    manager = await user_with_role(db_async, "janitorial-manager")
    supervisor = await make_user(db_async)
    await db_async.commit()
    made = Portal(async_client, headers_for(manager), supervisor.email)
    await made.prepare()
    return made


@pytest.mark.parametrize("name", WRITES)
async def test_an_access_change_needs_a_recent_code_and_saves_nothing_without(
    portal: Portal, db_async: AsyncSession, name: str
) -> None:
    before = await portal.state()
    for kind in STALE:
        response = await portal.write(name, await _superuser_headers(db_async, kind))
        assert _needs_step_up(response), f"{kind}: {response.text}"
    assert await portal.state() == before


@pytest.mark.parametrize(
    ("name", "kind"),
    [*((name, "gaa-admin") for name in WRITES), ("give a building", "barrels-admin")],
)
async def test_an_access_change_goes_through_after_the_code(
    portal: Portal, db_async: AsyncSession, name: str, kind: str
) -> None:
    before = await portal.state()
    admin = await make_admin(db_async, app_name=kind, stepped_up=True)
    response = await portal.write(name, admin.headers)
    assert response.is_success, response.text
    assert await portal.state() == {**before, **WRITES[name]}


async def test_a_janitorial_manager_is_not_asked(portal: Portal) -> None:
    # One contractor for each organisation, and CleanCo takes the first one.
    method, path, body = portal.writes["add a linked contractor"]
    second = {**(body or {}), "organisationSlug": "other-cleaners"}
    portal.writes["add a linked contractor"] = (method, path, second)
    for name in WRITES:
        response = await portal.write(name, portal.manager)
        assert response.is_success, f"{name}: {response.text}"
    assert await portal.state() == {
        "buildings": [2],
        "organisations": {"CleanCo": "cleanco", "Linked": "other-cleaners"},
        "client": "cleanco",
        "serving": ["CleanCo"],
    }


async def test_someone_without_the_permission_is_refused_not_asked(
    portal: Portal, db_async: AsyncSession
) -> None:
    before = await portal.state()
    supervisor = await user_with_role(db_async, "janitorial-supervisor")
    for name in WRITES:
        response = await portal.write(name, headers_for(supervisor))
        assert response.status_code == 403, f"{name}: {response.text}"
        assert not _needs_step_up(response), name
    assert await portal.state() == before


async def test_a_superuser_without_two_step_sign_in_is_told_what_to_do(
    portal: Portal, db_async: AsyncSession
) -> None:
    """Asking for a code would be a dead end: they have none, or have not used it."""
    before = await portal.state()
    not_used = await make_admin(db_async, app_name="gaa-admin", mfa=False)
    none_yet = await make_admin(db_async, app_name="gaa-admin", mfa=False)
    none_yet.user.totp_enabled = False
    none_yet.user.totp_secret = None
    await db_async.commit()
    for name in WRITES:
        for admin, first_words in (
            (none_yet, "Set up two-step verification"),
            (not_used, "Sign in again with your authenticator"),
        ):
            response = await portal.write(name, admin.headers)
            assert response.status_code == 403, f"{name}: {response.text}"
            assert not _needs_step_up(response), name
            assert response.json()["detail"].startswith(first_words), response.text
    assert await portal.state() == before


async def test_a_cookie_session_is_refused_not_let_past(
    portal: Portal, db_async: AsyncSession
) -> None:
    """No app sends one here, and it has no token to carry a code."""
    before = await portal.state()
    admin = await make_admin(db_async, app_name="gaa-admin")
    _, secret = await service.create_session(
        session=db_async,
        user=admin.user,
        client_type="web",
        app_name="gaa-admin",
        mfa_verified_at=utc_now(),
        step_up_verified_at=utc_now().replace(tzinfo=UTC),
    )
    headers = {
        "Cookie": f"{auth_settings.BROWSER_SESSION_COOKIE_NAME}={secret}",
        "X-CSRF-Token": csrf_token(secret),
    }
    for name in WRITES:
        response = await portal.write(name, headers)
        assert _needs_step_up(response), f"{name}: {response.text}"
    assert await portal.state() == before


async def test_a_contractor_with_no_organisation_needs_no_code(
    portal: Portal, db_async: AsyncSession
) -> None:
    """It gives nobody access until it is linked."""
    admin = await make_admin(db_async, app_name="gaa-admin")
    response = await portal.client.post(
        f"{BASE}/contractors", json={"name": "Plain"}, headers=admin.headers
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("post", f"{BASE}/contractors"),
        ("put", f"{BASE}/contractors/{{contractor_id}}/organisation"),
        ("post", f"{BASE}/grants"),
        ("post", f"{BASE}/grants/{{grant_id}}/revoke"),
        ("put", f"{BASE}/sites/{{site_id}}/client"),
        ("put", f"{BASE}/sites/{{site_id}}/contractors/{{contractor_id}}"),
        ("post", "/api/v1/models/access-requests/{request_id}/decision"),
    ],
)
def test_the_contract_names_the_code_of_the_refusal(method: str, path: str) -> None:
    """The generated check drops a field the contract does not name."""
    schema = app.openapi()
    answer = schema["paths"][path][method]["responses"]["403"]
    name = answer["content"]["application/json"]["schema"]["$ref"].split("/")[-1]
    assert set(StepUpRequiredError().extra) <= set(
        schema["components"]["schemas"][name]["properties"]
    )
