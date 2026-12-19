"""Nightly write-fuzz 5xx findings (#4156 to #4161): bad input answers 4xx, never 500.

Each payload is the one the fuzz run sent; the handler must refuse it at the schema
or service seam instead of letting PostgreSQL raise.
"""

import httpx
import pytest

from src.config import settings

API = settings.API_V1_STR
NUL = "\x00"


@pytest.mark.parametrize("field", ["email", "username", "first_name", "last_name"])
async def test_patch_users_me_null_is_ignored(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
    field: str,
) -> None:
    """#4156: an explicit null on a NOT NULL column left the account unchanged, not a 500."""
    response = await async_client.patch(
        f"{API}/auth/users/me",
        headers=normal_user_token_headers_async,
        json={field: None},
    )
    assert response.status_code == 200, response.text
    assert response.json()[field] is not None


@pytest.mark.parametrize("path", ["/auth/admin/roles", "/auth/roles"])
@pytest.mark.parametrize(
    "body",
    [
        {"name": "fuzz-role", "description": "x" * 501},
        {"name": "n" * 101},
        {"name": "fuzz" + NUL + "role"},
        {"name": "fuzz-role", "description": "a" + NUL},
        {"name": ""},
    ],
)
async def test_create_role_bad_input_is_422(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    path: str,
    body: dict[str, str],
) -> None:
    """#4157, #4160: over-long or NUL text on a role is a 422."""
    response = await async_client.post(
        f"{API}{path}", headers=superuser_token_headers_async, json=body
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"action": "a" * 51, "entity": "e", "access": "own"},
        {"action": "read", "entity": "e", "access": "own", "description": "d" * 501},
        {"action": "read", "entity": "e", "access": "own", "key": "k" * 121},
        {"action": "read", "entity": "e" + NUL, "access": "own"},
    ],
)
async def test_create_permission_bad_input_is_422(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    body: dict[str, str],
) -> None:
    """#4161: over-long or NUL text on a permission is a 422."""
    response = await async_client.post(
        f"{API}/auth/permissions", headers=superuser_token_headers_async, json=body
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("organisation_id", ["0", "no-such-organisation"])
async def test_put_organisation_rule_set_unknown_organisation_is_404(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    organisation_id: str,
) -> None:
    """#4158: a rule set for an organisation that does not exist is a 404."""
    response = await async_client.put(
        f"{API}/hr/rosters/organisations/{organisation_id}/rule-set",
        headers=superuser_token_headers_async,
        json={},
    )
    assert response.status_code == 404, response.text


async def test_patch_hr_profile_me_null_roster_preference_is_ignored(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """#4159: a null default shift pattern left the preference as it was, not a 500."""
    response = await async_client.patch(
        f"{API}/hr/profile/me",
        headers=superuser_token_headers_async,
        json={
            "roster_preferences": {
                "default_shift_pattern": None,
                "max_night_shifts_per_month": None,
            }
        },
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"name": "n" * 151, "holiday_date": "2031-01-01"},
        {"name": "ok", "holiday_date": "2031-01-01", "country_code": "GRND"},
        {"name": "ok", "holiday_date": "2031-01-01", "source": "s" * 201},
        {"name": "a" + NUL, "holiday_date": "2031-01-01"},
    ],
)
async def test_create_public_holiday_bad_input_is_422(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    body: dict[str, str],
) -> None:
    """#4161: over-long or NUL text on a public holiday is a 422."""
    response = await async_client.post(
        f"{API}/hr/rosters/public-holidays",
        headers=superuser_token_headers_async,
        json=body,
    )
    assert response.status_code == 422, response.text


async def test_put_organisation_rule_set_unknown_organisation_needs_permission(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    """A caller without roster.rules.manage gets 403, not a 404 that tells them
    whether the organisation exists."""
    response = await async_client.put(
        f"{API}/hr/rosters/organisations/0/rule-set",
        headers=normal_user_token_headers_async,
        json={},
    )
    assert response.status_code == 403, response.text


async def test_patch_role_null_is_ignored(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """RoleUpdate allows null in the schema; it leaves the field unchanged."""
    created = await async_client.post(
        f"{API}/auth/admin/roles",
        headers=superuser_token_headers_async,
        json={"name": "fuzz-null-role", "description": "kept"},
    )
    assert created.status_code == 201, created.text
    response = await async_client.patch(
        f"{API}/auth/admin/roles/{created.json()['id']}",
        headers=superuser_token_headers_async,
        json={"name": None, "description": None},
    )
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "fuzz-null-role"
    assert response.json()["description"] == "kept"


@pytest.mark.parametrize("field", ["preferred_shifts", "restricted_shifts"])
@pytest.mark.parametrize(
    "codes",
    [
        ["a" * 11],
        ["A" * 5000],
        ["\u00df" * 10],
        ["\ufb03" * 10],
        ["N" + NUL],
        [f"S{i}" for i in range(51)],
    ],
)
async def test_patch_hr_profile_me_bad_shift_codes_are_422(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    field: str,
    codes: list[str],
) -> None:
    """#4405: a shift code over the String(10) column, with NUL, or too many is a 422."""
    response = await async_client.patch(
        f"{API}/hr/profile/me",
        headers=superuser_token_headers_async,
        json={"roster_preferences": {field: codes}},
    )
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("name", ["first_name", "last_name"])
async def test_patch_hr_profile_me_null_name_is_ignored(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    name: str,
) -> None:
    """#4405: a null name left the NOT NULL account name as it was, not a 500."""
    before = await async_client.get(
        f"{API}/hr/profile/me", headers=superuser_token_headers_async
    )
    assert before.status_code == 200, before.text
    response = await async_client.patch(
        f"{API}/hr/profile/me",
        headers=superuser_token_headers_async,
        json={"profile": {name: None, "date_of_birth": "2000-01-01"}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["profile"][name] == before.json()["profile"][name]


@pytest.mark.parametrize(
    "body",
    [
        {"profile": {"nationality": "a" + NUL}},
        {"profile": {"phone": "1" + NUL}},
        {"address": {"line_1": NUL}},
        {"address": {"city": "a" + NUL}},
        {"emergency_contact": {"name": "a" + NUL}},
    ],
)
async def test_patch_hr_profile_me_nul_text_is_422(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    body: dict[str, dict[str, str]],
) -> None:
    """#4405: NUL in profile text cannot be stored, so it is a 422."""
    response = await async_client.patch(
        f"{API}/hr/profile/me", headers=superuser_token_headers_async, json=body
    )
    assert response.status_code == 422, response.text
