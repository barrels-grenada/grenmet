"""Feature flags have one key per action: read, write, delete (#3424).

Holders of ``feature_flags.manage`` hold all three in every default role
(migration ``featureflagkeysplits20261220`` copies existing roles), so nobody gains
or loses access. Each route checks the key of its own action.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.permissions import (
    DEFAULT_ROLES,
    FEATURE_FLAG_SPLIT_KEYS,
    TWO_STEP_PERMISSION_KEYS,
)
from src.feature_flags import router as flag_router
from tests.factories import make_user
from tests.organisations.support import headers_for

URL = "/api/v1/feature-flags/admin"


def _recorder(seen: list[str]):
    def record(**kwargs: object) -> None:
        seen.append(str(kwargs["permission_key"]))

    return record


def test_every_default_role_holding_manage_holds_the_split_keys() -> None:
    holders = {
        n: b for n, (_d, b) in DEFAULT_ROLES.items() if "feature_flags.manage" in b
    }
    assert "console-developer" in holders
    for name, bundle in holders.items():
        assert set(FEATURE_FLAG_SPLIT_KEYS) <= set(bundle), name


def test_no_default_role_holds_a_split_key_without_manage() -> None:
    for name, (_d, bundle) in DEFAULT_ROLES.items():
        if set(bundle) & set(FEATURE_FLAG_SPLIT_KEYS):
            assert "feature_flags.manage" in bundle, name


def test_split_keys_keep_the_broad_keys_two_step_rule() -> None:
    broad = "feature_flags.manage" in TWO_STEP_PERMISSION_KEYS
    for key in FEATURE_FLAG_SPLIT_KEYS:
        assert (key in TWO_STEP_PERMISSION_KEYS) is broad


@pytest.mark.parametrize(
    ("method", "path", "key", "body"),
    [
        ("GET", "", "feature_flags.flags.read", None),
        ("GET", "/stale", "feature_flags.flags.read", None),
        ("POST", "", "feature_flags.flags.write", {"key": "action-key-probe"}),
    ],
)
async def test_each_route_checks_the_key_of_its_action(
    monkeypatch: pytest.MonkeyPatch,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    seen: list[str] = []
    monkeypatch.setattr(
        flag_router,
        "require_permission",
        _recorder(seen),
    )
    headers = headers_for(await make_user(db_async, superuser=True))
    resp = await async_client.request(method, URL + path, headers=headers, json=body)
    assert resp.status_code in (200, 201), resp.text
    assert seen == [key]


async def test_update_and_delete_check_write_and_delete(
    monkeypatch: pytest.MonkeyPatch,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    headers = headers_for(await make_user(db_async, superuser=True))
    created = await async_client.post(
        URL, headers=headers, json={"key": "action-key-two"}
    )
    flag_id = created.json()["id"]
    seen: list[str] = []
    monkeypatch.setattr(
        flag_router,
        "require_permission",
        _recorder(seen),
    )
    patch = await async_client.patch(
        f"{URL}/{flag_id}", headers=headers, json={"description": "x"}
    )
    got = await async_client.get(f"{URL}/{flag_id}", headers=headers)
    gone = await async_client.delete(f"{URL}/{flag_id}", headers=headers)
    assert (patch.status_code, got.status_code, gone.status_code) == (200, 200, 204)
    assert seen == [
        "feature_flags.flags.write",
        "feature_flags.flags.read",
        "feature_flags.flags.delete",
    ]
